export type CanonicalAssetIdentifierRow={asset_id:string;normalized_value:string};
export type CanonicalAssetAgentLinkRow={asset_id:string;agent_id:string};

export function normalizeAssetMac(value:unknown):string{
  const mac=String(value||"").toLowerCase().replace(/[^0-9a-f]/g,"");
  if(mac.length!==12||/^0+$/.test(mac)||/^f+$/.test(mac))return "";
  const first=parseInt(mac.slice(0,2),16);
  if(first&1)return "";
  return mac;
}

export function buildCanonicalAssetIndex(
  identifiers:CanonicalAssetIdentifierRow[],
  links:CanonicalAssetAgentLinkRow[]
){
  const candidates=new Map<string,Set<string>>();
  for(const row of identifiers){
    const mac=normalizeAssetMac(row.normalized_value);
    if(!mac||!row.asset_id)continue;
    const set=candidates.get(mac)||new Set<string>();
    set.add(String(row.asset_id));candidates.set(mac,set);
  }
  const byMac=new Map<string,string>();
  for(const [mac,ids] of candidates)if(ids.size===1)byMac.set(mac,Array.from(ids)[0]);
  const byAgent=new Map<string,string>();
  for(const row of links)if(row.agent_id&&row.asset_id)byAgent.set(String(row.agent_id),String(row.asset_id));
  return {byMac,byAgent};
}

export function resolveCanonicalAssetId(index:ReturnType<typeof buildCanonicalAssetIndex>,input:{agentId?:unknown;mac?:unknown}):string|undefined{
  const agentId=String(input.agentId||"").trim();
  if(agentId&&index.byAgent.has(agentId))return index.byAgent.get(agentId);
  const mac=normalizeAssetMac(input.mac);
  return mac?index.byMac.get(mac):undefined;
}
