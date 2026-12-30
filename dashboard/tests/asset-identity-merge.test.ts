import test from "node:test";
import assert from "node:assert/strict";
import { all,initDb,run } from "../lib/db";
import { POST } from "../app/api/assets/identity/route";

async function post(body:Record<string,unknown>){
  return POST(new Request("http://localhost/api/assets/identity",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":"asset-test-admin"},body:JSON.stringify(body)}));
}

test("canonical asset merge is audited and fully reversible",async()=>{
  await initDb();
  const source="test-merge-source",target="test-merge-target",agent="test-merge-agent";
  const now=new Date().toISOString();
  for(const [id,name] of [[source,"Merge source"],[target,"Merge target"]]){
    await run("INSERT OR REPLACE INTO assets(asset_id,display_name,device_type,lifecycle_status,confidence,first_seen_at,last_seen_at,created_at,updated_at,merged_into_asset_id) VALUES(?,?,?,?,?,?,?,?,?,NULL)",[id,name,"endpoint","active",0.8,now,now,now,now]);
  }
  await run("INSERT OR REPLACE INTO asset_agent_links(asset_id,agent_id,link_reason,confidence,linked_at,last_confirmed_at) VALUES(?,?,?,?,?,?)",[source,agent,"test",1,now,now]);
  await run("INSERT INTO asset_identifiers(asset_id,identifier_type,identifier_value,normalized_value,source,confidence,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)",[source,"serial","SN-TEST-900","sn-test-900","test",0.99,now,now]);
  await run("INSERT INTO asset_observations(asset_id,source_type,source_ref,observed_at,evidence_json,confidence,resolution_status) VALUES(?,?,?,?,?,?,?)",[source,"test","merge-source-observation",now,JSON.stringify({fixture:true}),0.9,"resolved"]);
  let historyId=0;
  try{
    const merged=await post({action:"merge",sourceAssetId:source,targetAssetId:target,reason:"Serial and hardware evidence match"});
    assert.equal(merged.status,200);
    const mergeBody=await merged.json();historyId=Number(mergeBody.historyId);
    assert.ok(historyId>0);
    const sourceState=await all<any>("SELECT lifecycle_status,merged_into_asset_id FROM assets WHERE asset_id=?",[source]);
    assert.equal(sourceState[0].lifecycle_status,"merged");
    assert.equal(sourceState[0].merged_into_asset_id,target);
    const linked=await all<any>("SELECT asset_id FROM asset_agent_links WHERE agent_id=?",[agent]);
    assert.equal(linked[0].asset_id,target);
    const moved=await all<any>("SELECT asset_id FROM asset_identifiers WHERE normalized_value='sn-test-900'");
    assert.equal(moved[0].asset_id,target);

    const unmerged=await post({action:"unmerge",historyId,reason:"Identity evidence was reassessed"});
    assert.equal(unmerged.status,200);
    const unmergeBody=await unmerged.json();
    assert.ok(unmergeBody.ok);
    const restored=await all<any>("SELECT lifecycle_status,merged_into_asset_id FROM assets WHERE asset_id=?",[source]);
    assert.equal(restored[0].lifecycle_status,"active");
    assert.equal(restored[0].merged_into_asset_id,null);
    const restoredAgent=await all<any>("SELECT asset_id FROM asset_agent_links WHERE agent_id=?",[agent]);
    assert.equal(restoredAgent[0].asset_id,source);
    const restoredIdentifier=await all<any>("SELECT asset_id FROM asset_identifiers WHERE normalized_value='sn-test-900'");
    assert.equal(restoredIdentifier[0].asset_id,source);
    const audit=await all<any>("SELECT action FROM admin_audit_log WHERE resource_type='asset' AND resource_id=? ORDER BY id",[target]);
    assert.ok(audit.some(x=>x.action==="asset_merge"));
  }finally{
    await run("DELETE FROM asset_merge_history WHERE source_asset_id IN (?,?) OR target_asset_id IN (?,?)",[source,target,source,target]);
    await run("DELETE FROM admin_audit_log WHERE resource_type='asset' AND (resource_id=? OR resource_id=?)",[source,target]);
    await run("DELETE FROM asset_identifiers WHERE asset_id IN (?,?)",[source,target]);
    await run("DELETE FROM asset_observations WHERE asset_id IN (?,?)",[source,target]);
    await run("DELETE FROM asset_agent_links WHERE agent_id=?",[agent]);
    await run("DELETE FROM assets WHERE asset_id IN (?,?)",[source,target]);
  }
});

test("canonical asset merge rejects self-merge and missing reason",async()=>{
  await initDb();
  const self=await post({action:"merge",sourceAssetId:"same",targetAssetId:"same",reason:"not applicable"});
  assert.equal(self.status,400);
  const reason=await post({action:"merge",sourceAssetId:"a",targetAssetId:"b",reason:"short"});
  assert.equal(reason.status,400);
});
