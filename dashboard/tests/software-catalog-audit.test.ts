import test from "node:test";
import assert from "node:assert/strict";
import {all,initDb,run} from "../lib/db";
import {POST as upsertVersion,DELETE as deleteVersion} from "../app/api/software/catalog/route";
import {POST as upsertPublisher,DELETE as disablePublisher} from "../app/api/software/publishers/route";

test("software catalog and publisher mutations create admin audit records",async()=>{
 await initDb();
 const suffix=String(Date.now());
 const name="__audit_catalog_"+suffix;
 const publisher="__Audit Publisher "+suffix;
 const actor="audit-catalog-test-admin";
 let versionId=0,publisherId=0;
 try{
  const versionResponse=await upsertVersion(new Request("http://localhost/api/software/catalog",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":actor},body:JSON.stringify({name,publisher,latestVersion:"9.8.7",notes:"audit integration test"})}));
  assert.equal(versionResponse.status,200);
  const versionRows=await all<any>("SELECT id FROM software_version_catalog WHERE name=? AND publisher=?",[name,publisher]);
  versionId=Number(versionRows[0]?.id||0);assert.ok(versionId>0);
  const versionAudit=await all<any>("SELECT action,actor,resource_id FROM admin_audit_log WHERE action='software_version_catalog_upsert' AND resource_id=? ORDER BY id DESC LIMIT 1",[String(versionId)]);
  assert.equal(versionAudit[0]?.actor,actor);

  const publisherResponse=await upsertPublisher(new Request("http://localhost/api/software/publishers",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":actor},body:JSON.stringify({publisherName:publisher,source:"manual",notes:"audit integration test"})}));
  assert.equal(publisherResponse.status,200);
  const publisherRows=await all<any>("SELECT id FROM software_publisher_catalog WHERE publisher_name=?",[publisher]);
  publisherId=Number(publisherRows[0]?.id||0);assert.ok(publisherId>0);
  const publisherAudit=await all<any>("SELECT action,actor FROM admin_audit_log WHERE action='software_publisher_upsert' AND resource_id=? ORDER BY id DESC LIMIT 1",[String(publisherId)]);
  assert.equal(publisherAudit[0]?.actor,actor);

  const disableResponse=await disablePublisher(new Request("http://localhost/api/software/publishers?id="+publisherId,{method:"DELETE",headers:{"x-network-monitor-user":actor}}));
  assert.equal(disableResponse.status,200);
  const disabledAudit=await all<any>("SELECT action FROM admin_audit_log WHERE action='software_publisher_disable' AND resource_id=? ORDER BY id DESC LIMIT 1",[String(publisherId)]);
  assert.equal(disabledAudit[0]?.action,"software_publisher_disable");

  const deleteResponse=await deleteVersion(new Request("http://localhost/api/software/catalog?id="+versionId,{method:"DELETE",headers:{"x-network-monitor-user":actor}}));
  assert.equal(deleteResponse.status,200);
  const deletedAudit=await all<any>("SELECT action FROM admin_audit_log WHERE action='software_version_catalog_delete' AND resource_id=? ORDER BY id DESC LIMIT 1",[String(versionId)]);
  assert.equal(deletedAudit[0]?.action,"software_version_catalog_delete");
 }finally{
  if(versionId)await run("DELETE FROM software_version_catalog WHERE id=?",[versionId]);
  if(publisherId)await run("DELETE FROM software_publisher_catalog WHERE id=?",[publisherId]);
  await run("DELETE FROM admin_audit_log WHERE actor=?",[actor]);
 }
});
