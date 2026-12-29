import test from "node:test";
import assert from "node:assert/strict";
import { classifyPublisher, normalizePublisherKey, normalizePublisherName, softwareSortSql } from "../lib/software-publishers";
import { all, initDb, run } from "../lib/db";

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
