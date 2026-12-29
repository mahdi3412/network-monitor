import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { classifyPublisher, normalizePublisherKey, normalizePublisherName, softwareSortSql } from "../lib/software-publishers";
import { all, initDb, run, runWithId } from "../lib/db";

test("publisher trust distinguishes missing, verified and unverified names",()=>{
 const keys=new Set([normalizePublisherKey("Contoso Corporation")]);
 assert.equal(classifyPublisher(null,keys),"unknown");
 assert.equal(classifyPublisher("   ",keys),"unknown");
 assert.equal(classifyPublisher(" contoso   corporation ",keys),"verified");
 assert.equal(classifyPublisher("Unknown Vendor",keys),"unverified");
 assert.equal(normalizePublisherName("  Contoso   Corporation  "),"Contoso Corporation");
 assert.equal(normalizePublisherName(""),null);
 assert.equal(normalizePublisherName("x".repeat(121)),null);
});

test("software sorting accepts only fixed SQL expressions and directions",()=>{
 assert.equal(softwareSortSql("publisher","desc").startsWith("lower(COALESCE(s.publisher,'')) DESC"),true);
 assert.equal(softwareSortSql("name; DROP TABLE software_inventory","desc").startsWith("lower(s.name) DESC"),true);
 assert.equal(softwareSortSql("collected_at","sideways").startsWith("s.collected_at ASC"),true);
});


test("verified publisher catalog migration persists and can be disabled",async()=>{
 await initDb();
 const columns=await all<{name:string}>("PRAGMA table_info(software_publisher_catalog)");
 assert.ok(columns.some(column=>column.name==="publisher_key"));
 const name="__test publisher__";
 const key=normalizePublisherKey(name);
 const now=new Date().toISOString();
 try{
  await run("INSERT INTO software_publisher_catalog(publisher_name,publisher_key,enabled,created_at,updated_at) VALUES(?,?,1,?,?)",[name,key,now,now]);
  const rows=await all<any>("SELECT publisher_name,enabled FROM software_publisher_catalog WHERE publisher_key=?",[key]);
  assert.equal(rows.length,1);
  assert.equal(classifyPublisher(rows[0].publisher_name,new Set([key])),"verified");
  await run("UPDATE software_publisher_catalog SET enabled=0 WHERE publisher_key=?",[key]);
  const disabled=await all<any>("SELECT enabled FROM software_publisher_catalog WHERE publisher_key=?",[key]);
  assert.equal(Number(disabled[0].enabled),0);
 }finally{
  await run("DELETE FROM software_publisher_catalog WHERE publisher_key=?",[key]);
 }
});


test("software publisher SQL filter separates unknown, verified and unverified publishers",()=>{
 const db=new DatabaseSync(":memory:");
 db.exec(`CREATE TABLE clients(agent_id TEXT PRIMARY KEY,hostname TEXT);
 CREATE TABLE software_inventory(agent_id TEXT,name TEXT,version TEXT,publisher TEXT,architecture TEXT,install_date TEXT,collected_at TEXT);
 CREATE TABLE software_publisher_catalog(publisher_key TEXT,enabled INTEGER);`);
 db.prepare("INSERT INTO clients(agent_id,hostname) VALUES(?,?)").run("a1","PC-ONE");
 const add=db.prepare("INSERT INTO software_inventory(agent_id,name,publisher,architecture,collected_at) VALUES(?,?,?,?,?)");
 add.run("a1","Trusted App","Contoso Corporation","x64","2026-12-29T10:00:00.000Z");
 add.run("a1","Unknown App","Mystery Vendor","x64","2026-12-29T10:00:00.000Z");
 add.run("a1","No Publisher App",null,"x86","2026-12-29T10:00:00.000Z");
 db.prepare("INSERT INTO software_publisher_catalog(publisher_key,enabled) VALUES(?,1)").run(normalizePublisherKey("Contoso Corporation"));
 const keyExpr="lower(trim(replace(replace(replace(replace(replace(replace(replace(COALESCE(s.publisher,''),'  ',' '),'  ',' '),'  ',' '),'  ',' '),'  ',' '),'  ',' '),'  ',' ')))";
 const verified="EXISTS (SELECT 1 FROM software_publisher_catalog sp WHERE sp.publisher_key="+keyExpr+" AND sp.enabled=1)";
 const cases=[
  ["unknown","COALESCE(trim(s.publisher),'')=''","No Publisher App"],
  ["verified","COALESCE(trim(s.publisher),'')<>'' AND "+verified,"Trusted App"],
  ["unverified","COALESCE(trim(s.publisher),'')<>'' AND NOT "+verified,"Unknown App"]
 ] as const;
 for(const [,where,expected] of cases){
  const rows=db.prepare("SELECT s.name FROM software_inventory s JOIN clients c ON c.agent_id=s.agent_id WHERE "+where).all() as any[];
  assert.deepEqual(rows.map(row=>row.name),[expected]);
 }
 const sorted=db.prepare("SELECT s.publisher FROM software_inventory s JOIN clients c ON c.agent_id=s.agent_id ORDER BY "+softwareSortSql("publisher","desc")).all() as any[];
 assert.equal(sorted[0].publisher,"Mystery Vendor");
 db.close();
});


test("software inventory date filters have matching expression indexes",async()=>{
 await initDb();
 const indexes=await all<any>("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('idx_software_install_date_normalized','idx_software_collected_date')");
 assert.deepEqual(indexes.map(row=>row.name).sort(),["idx_software_collected_date","idx_software_install_date_normalized"]);
 const installPlan=await all<any>("EXPLAIN QUERY PLAN SELECT agent_id FROM software_inventory WHERE (CASE WHEN length(install_date)=8 THEN substr(install_date,1,4)||'-'||substr(install_date,5,2)||'-'||substr(install_date,7,2) ELSE substr(COALESCE(install_date,''),1,10) END)>=?",["2026-01-01"]);
 const collectedPlan=await all<any>("EXPLAIN QUERY PLAN SELECT agent_id FROM software_inventory WHERE substr(collected_at,1,10)>=?",["2026-01-01"]);
 assert.ok(installPlan.some(row=>String(row.detail).includes("idx_software_install_date_normalized")));
 assert.ok(collectedPlan.some(row=>String(row.detail).includes("idx_software_collected_date")));
});


test("software FTS trigram index tracks inventory inserts, updates and deletes",async()=>{
 await initDb();
 const tables=await all<any>("SELECT name FROM sqlite_master WHERE type='table' AND name='software_inventory_fts'");
 assert.equal(tables.length,1,"SQLite build must provide FTS5 trigram support");
 const agentId="__fts_test_agent__";
 const now=new Date().toISOString();
 let id=0;
 try{
  await run("INSERT OR REPLACE INTO clients(agent_id,hostname,created_at,last_seen) VALUES(?,?,?,?)",[agentId,"FTS-TEST",now,now]);
  id=await runWithId("INSERT INTO software_inventory(agent_id,software_key,name,version,publisher,collected_at,updated_at) VALUES(?,?,?,?,?,?,?)",
   [agentId,"fts-test-key","Contoso Endpoint Toolkit","1.0","Contoso Corporation",now,now]);
  let hits=await all<any>("SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?",['"point Tool"']);
  assert.ok(hits.some(row=>Number(row.rowid)===id));
  await run("UPDATE software_inventory SET name=? WHERE id=?",["Contoso Desktop Agent",id]);
  hits=await all<any>("SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?",['"point Tool"']);
  assert.ok(!hits.some(row=>Number(row.rowid)===id));
  hits=await all<any>("SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?",['"Desktop Age"']);
  assert.ok(hits.some(row=>Number(row.rowid)===id));
  await run("DELETE FROM software_inventory WHERE id=?",[id]);
  hits=await all<any>("SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?",['"Desktop Age"']);
  assert.ok(!hits.some(row=>Number(row.rowid)===id));
 }finally{
  if(id)await run("DELETE FROM software_inventory WHERE id=?",[id]);
  await run("DELETE FROM clients WHERE agent_id=?",[agentId]);
 }
});
