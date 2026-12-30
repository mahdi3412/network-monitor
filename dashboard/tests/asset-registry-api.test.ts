import test from "node:test";
import assert from "node:assert/strict";
import { all,initDb,run } from "../lib/db";
import { GET as listAssets } from "../app/api/assets/route";
import { GET as getAsset } from "../app/api/assets/[assetId]/route";

test("canonical asset list and detail APIs return server-filtered identifiers and evidence",async()=>{
  await initDb();
  const id="test-assets-api";
  const now=new Date().toISOString();
  await run("INSERT OR REPLACE INTO assets(asset_id,display_name,device_type,lifecycle_status,confidence,first_seen_at,last_seen_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",[id,"Printer API Fixture","printer","active",0.85,now,now,now,now]);
  await run("INSERT OR REPLACE INTO asset_identifiers(asset_id,identifier_type,identifier_value,normalized_value,source,confidence,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)",[id,"mac","AA:BB:CC:DD:EE:01","aabbccddeeff01","test","0.9",now,now]);
  await run("INSERT INTO asset_observations(asset_id,source_type,source_ref,observed_at,evidence_json,confidence,resolution_status) VALUES(?,?,?,?,?,?,?)",[id,"test","api-fixture",now,JSON.stringify({port:9100}),0.85,"resolved"]);
  await run("INSERT OR REPLACE INTO asset_agent_links(asset_id,agent_id,link_reason,confidence,linked_at,last_confirmed_at) VALUES(?,?,?,?,?,?)",[id,"test-assets-agent","test",1,now,now]);

  try{
    const listResponse=await listAssets(new Request("http://localhost/api/assets?q=Printer%20API&type=printer&agent=yes"));
    assert.equal(listResponse.status,200);
    const listBody=await listResponse.json();
    assert.ok(listBody.items.some((row:any)=>row.asset_id===id));
    const detailResponse=await getAsset(new Request("http://localhost/api/assets/"+encodeURIComponent(id)),{params:Promise.resolve({assetId:id})});
    assert.equal(detailResponse.status,200);
    const detail=await detailResponse.json();
    assert.equal(detail.asset.asset_id,id);
    assert.equal(detail.identifiers[0].identifier_type,"mac");
    assert.equal(detail.agents[0].agent_id,"test-assets-agent");
    assert.equal(detail.observations[0].source_ref,"api-fixture");
    const missing=await getAsset(new Request("http://localhost/api/assets/missing"),{params:Promise.resolve({assetId:"missing"})});
    assert.equal(missing.status,404);
  }finally{
    await run("DELETE FROM assets WHERE asset_id=?",[id]);
    await run("DELETE FROM asset_agent_links WHERE agent_id=? ",["test-assets-agent"]);
    const orphan=await all<any>("SELECT id FROM asset_observations WHERE source_ref='api-fixture'");
    for(const row of orphan)await run("DELETE FROM asset_observations WHERE id=?",[row.id]);
  }
});
