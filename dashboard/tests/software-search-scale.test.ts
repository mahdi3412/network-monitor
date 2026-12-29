import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";

test("FTS5 trigram substring search remains indexed with a 25k software catalog",()=>{
 const db=new DatabaseSync(":memory:");
 try{
  db.exec("CREATE TABLE software_inventory(id INTEGER PRIMARY KEY,name TEXT,version TEXT,publisher TEXT)");
  db.exec("CREATE VIRTUAL TABLE software_inventory_fts USING fts5(name,version,publisher,content='software_inventory',content_rowid='id',tokenize='trigram')");
  db.exec("CREATE TRIGGER software_fts_ai AFTER INSERT ON software_inventory BEGIN INSERT INTO software_inventory_fts(rowid,name,version,publisher) VALUES(new.id,new.name,new.version,new.publisher); END");
  const insert=db.prepare("INSERT INTO software_inventory(name,version,publisher) VALUES(?,?,?)");
  db.exec("BEGIN");
  for(let i=0;i<25000;i++){
   const name=i===24999?"Enterprise Application NeedleXYZ Unique":"Enterprise Application "+i+" Standard";
   insert.run(name,"1."+i,"Contoso Systems");
  }
  db.exec("COMMIT");
  const started=performance.now();
  const hits=db.prepare("SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?").all('"NeedleXYZ"') as any[];
  const elapsed=performance.now()-started;
  assert.equal(hits.length,1);
  const plan=db.prepare("EXPLAIN QUERY PLAN SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?").all('"NeedleXYZ"') as any[];
  assert.ok(plan.some(row=>String(row.detail).includes("VIRTUAL TABLE INDEX")));
  assert.ok(elapsed<5000,"indexed substring lookup should complete within a generous CI ceiling");
 }finally{db.close();}
});
