import test from "node:test";
import assert from "node:assert/strict";
import { buildCanonicalAssetIndex,normalizeAssetMac,resolveCanonicalAssetId } from "../lib/asset-identity";

test("canonical topology identity prefers Agent links and only resolves unique unicast MACs",()=>{
  assert.equal(normalizeAssetMac("AA:BB:CC:DD:EE:FF"),"aabbccddeeff");
  assert.equal(normalizeAssetMac("01:00:5E:00:00:01"),"");
  assert.equal(normalizeAssetMac("00:00:00:00:00:00"),"");
  const index=buildCanonicalAssetIndex([
    {asset_id:"asset-a",normalized_value:"aabbccddeeff"},
    {asset_id:"asset-a",normalized_value:"112233445566"},
    {asset_id:"asset-b",normalized_value:"112233445566"}
  ],[
    {asset_id:"asset-agent",agent_id:"agent-1"}
  ]);
  assert.equal(resolveCanonicalAssetId(index,{mac:"AA-BB-CC-DD-EE-FF"}),"asset-a");
  assert.equal(resolveCanonicalAssetId(index,{mac:"11:22:33:44:55:66"}),undefined,"ambiguous MAC must not map to an arbitrary asset");
  assert.equal(resolveCanonicalAssetId(index,{agentId:"agent-1",mac:"11:22:33:44:55:66"}),"asset-agent","authenticated Agent identity takes precedence");
  assert.equal(resolveCanonicalAssetId(index,{agentId:"unknown",mac:"AA:BB:CC:DD:EE:FF"}),"asset-a");
});
