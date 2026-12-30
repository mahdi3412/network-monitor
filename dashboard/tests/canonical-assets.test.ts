import test from "node:test";
import assert from "node:assert/strict";
import { all, initDb, run } from "../lib/db";

test("canonical asset registry migration creates independent asset, agent-link, identifier and observation stores", async () => {
  await initDb();
  const migration = await all<{version:string}>("SELECT version FROM schema_migrations WHERE version=?",["20261230_002_canonical_asset_registry"]);
  assert.equal(migration.length,1);

  const tables = await all<{name:string}>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('assets','asset_agent_links','asset_identifiers','asset_observations','asset_merge_history') ORDER BY name");
  assert.deepEqual(tables.map(row=>row.name),["asset_agent_links","asset_identifiers","asset_merge_history","asset_observations","assets"]);

  const agentColumns=await all<{name:string;pk:number}>("PRAGMA table_info(asset_agent_links)");
  assert.ok(agentColumns.some(column=>column.name==="asset_id"&&column.pk===1));
  assert.ok(agentColumns.some(column=>column.name==="agent_id"));
  const indexes=await all<{name:string;unique:number}>("PRAGMA index_list(asset_agent_links)");
  assert.ok(indexes.some(index=>index.unique===1),"an Agent must not be linked to two canonical assets");

  const id="test-canonical-asset-registry";
  const now=new Date().toISOString();
  await run("INSERT OR REPLACE INTO assets(asset_id,display_name,device_type,lifecycle_status,confidence,first_seen_at,last_seen_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",[id,"Registry test device","endpoint","active",1,now,now,now,now]);
  await run("INSERT OR REPLACE INTO asset_agent_links(asset_id,agent_id,link_reason,confidence,linked_at,last_confirmed_at) VALUES(?,?,?,?,?,?)",[id,"test-agent-canonical","agent_identity",1,now,now]);
  await run("INSERT OR REPLACE INTO asset_identifiers(asset_id,identifier_type,identifier_value,normalized_value,source,confidence,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)",[id,"mac","AA:BB:CC:DD:EE:FF","aabbccddeeff","test",0.9,now,now]);
  await run("INSERT INTO asset_observations(asset_id,source_type,source_ref,observed_at,evidence_json,confidence,resolution_status) VALUES(?,?,?,?,?,?,?)",[id,"test","test-observation",now,JSON.stringify({method:"fixture"}),0.9,"resolved"]);

  const rows=await all<any>("SELECT a.asset_id,a.display_name,al.agent_id,ai.normalized_value,ao.resolution_status FROM assets a JOIN asset_agent_links al ON al.asset_id=a.asset_id JOIN asset_identifiers ai ON ai.asset_id=a.asset_id JOIN asset_observations ao ON ao.asset_id=a.asset_id WHERE a.asset_id=?",[id]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].agent_id,"test-agent-canonical");
  assert.equal(rows[0].normalized_value,"aabbccddeeff");
  assert.equal(rows[0].resolution_status,"resolved");

  await run("DELETE FROM assets WHERE asset_id=?",[id]);
});
