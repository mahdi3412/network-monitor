import { all, initDb, run, runWithId } from "./db";
import { randomUUID } from "node:crypto";
import { isOutdatedVersion } from "./software-version";

async function auditSystemTransition(eventId:number,newStatus:string,action:string,nowIso:string) {
  const rows=await all<any>("SELECT status FROM network_events WHERE id=? LIMIT 1",[eventId]);
  if(!rows.length)return;
  const previous=String(rows[0].status||"New");
  if(previous===newStatus)return;
  await run("UPDATE network_events SET status=?,resolved_at=?,suppressed_until=CASE WHEN ? IN ('New','Resolved') THEN NULL ELSE suppressed_until END,updated_at=? WHERE id=?",
    [newStatus,newStatus==="Resolved"?nowIso:null,newStatus,nowIso,eventId]);
  await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",
    [eventId,action,previous,newStatus,"system",nowIso]);
}

export async function resetAlertRuleStates(ruleId:number, action="rule_changed", now=new Date()) {
  await initDb();
  const states=await all<any>("SELECT agent_id,event_id FROM alert_rule_states WHERE rule_id=?",[ruleId]);
  const nowIso=now.toISOString();
  for(const state of states) {
    if(state.event_id) await auditSystemTransition(Number(state.event_id),"Resolved",action,nowIso);
  }
  await run("DELETE FROM alert_rule_states WHERE rule_id=?",[ruleId]);
  return states.length;
}

export type AlertScope = { agentIds:string[]; subnets:string[] };
function ipv4Number(value:string):number|null {
  const parts=String(value||"").split(".");
  if(parts.length!==4)return null;
  let result=0;
  for(const part of parts){if(!/^\d{1,3}$/.test(part))return null;const n=Number(part);if(n<0||n>255)return null;result=((result<<8)|n)>>>0;}
  return result>>>0;
}
export function normalizeAlertScope(value:unknown):AlertScope|null {
  if(value==null)return {agentIds:[],subnets:[]};
  if(typeof value!=="object"||Array.isArray(value))return null;
  const raw=value as Record<string,unknown>;
  if(Object.keys(raw).some(key=>key!=="agentIds"&&key!=="subnets"))return null;
  if(raw.agentIds!==undefined&&!Array.isArray(raw.agentIds))return null;
  if(raw.subnets!==undefined&&!Array.isArray(raw.subnets))return null;
  if((raw.agentIds as unknown[]|undefined)?.some(v=>typeof v!=="string")||(raw.subnets as unknown[]|undefined)?.some(v=>typeof v!=="string"))return null;
  const agentIds=Array.isArray(raw.agentIds)?raw.agentIds.map(v=>String(v).trim()).filter(Boolean):[];
  const subnets=Array.isArray(raw.subnets)?raw.subnets.map(v=>String(v).trim()).filter(Boolean):[];
  if(agentIds.length>100||subnets.length>100||agentIds.some(v=>v.length>128||/[\u0000-\u001f]/.test(v)))return null;
  for(const subnet of subnets){
    const [address,prefixText,...extra]=subnet.split("/");
    const prefix=prefixText===undefined?32:Number(prefixText);
    if(extra.length||!Number.isInteger(prefix)||prefix<0||prefix>32||ipv4Number(address)===null)return null;
  }
  return {agentIds:[...new Set(agentIds)],subnets:[...new Set(subnets)]};
}
export function matchesAlertScope(scopeValue:unknown,agentId:string,ip:string|null):boolean {
  const scope=typeof scopeValue==="string"?(()=>{try{return normalizeAlertScope(JSON.parse(scopeValue));}catch{return null;}})():normalizeAlertScope(scopeValue);
  if(!scope)return false;
  if(scope.agentIds.length&&!scope.agentIds.includes(String(agentId)))return false;
  if(scope.subnets.length){
    const target=ip?ipv4Number(ip):null;
    if(target===null)return false;
    const matched=scope.subnets.some(cidr=>{
      const [address,prefixText]=cidr.split("/");
      const prefix=prefixText===undefined?32:Number(prefixText);
      const network=ipv4Number(address);
      if(network===null)return false;
      const mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0;
      return ((target&mask)>>>0)===((network&mask)>>>0);
    });
    if(!matched)return false;
  }
  return true;
}

type MetricSnapshot = {
  cpuPercent?: number | null;
  memoryTotalBytes?: number | null;
  memoryUsedBytes?: number | null;
  diskTotalBytes?: number | null;
  diskFreeBytes?: number | null;
  latencyMs?: number | null;
  packetLossPercent?: number | null;
};
type Rule = { id:number; rule_key:string; name:string; metric:string; operator:string; threshold:number; duration_seconds:number; cooldown_seconds:number; severity:string; scope_json?:string };

export function metricValue(rule: Pick<Rule,"metric">, snapshot: MetricSnapshot): number | null {
  if (rule.metric === "cpu_percent") return finite(snapshot.cpuPercent);
  if (rule.metric === "memory_percent") {
    const total=finite(snapshot.memoryTotalBytes), used=finite(snapshot.memoryUsedBytes);
    return total == null || used == null || total <= 0 ? null : Math.max(0,Math.min(100,used/total*100));
  }
  if (rule.metric === "disk_free_percent") {
    const total=finite(snapshot.diskTotalBytes), free=finite(snapshot.diskFreeBytes);
    return total == null || free == null || total <= 0 ? null : Math.max(0,Math.min(100,free/total*100));
  }
  if (rule.metric === "latency_ms") return finite(snapshot.latencyMs);
  if (rule.metric === "packet_loss_percent") {
    const loss=finite(snapshot.packetLossPercent);
    return loss == null ? null : Math.max(0,Math.min(100,loss));
  }
  return null;
}
function finite(value: unknown): number | null {
  const n=Number(value);
  return value == null || value === "" || !Number.isFinite(n) ? null : n;
}
export function scheduledMetricValue(metric:string,client:{last_seen?:string|null;created_at?:string|null;agent_version?:string|null},inventoryTime:string|null|undefined,nowMs:number,minimumAgentVersion:string):number|null {
  if(metric==="agent_offline_seconds"){
    const seenMs=client.last_seen?new Date(client.last_seen).getTime():NaN;
    return Number.isFinite(seenMs)?Math.max(0,(nowMs-seenMs)/1000):null;
  }
  if(metric==="inventory_stale_hours"){
    const collected=inventoryTime||client.created_at||"";
    const collectedMs=collected?new Date(collected).getTime():NaN;
    return Number.isFinite(collectedMs)?Math.max(0,(nowMs-collectedMs)/3600000):null;
  }
  if(metric==="agent_version_outdated"){
    const outdated=isOutdatedVersion(client.agent_version,minimumAgentVersion);
    return outdated===null?null:outdated?1:0;
  }
  return null;
}

export function isCooldownActive(lastEventAt:string|null|undefined,nowMs:number,cooldownSeconds:number):boolean {
  const cooldown=Math.max(0,Number(cooldownSeconds)||0)*1000;
  if(cooldown<=0||!lastEventAt)return false;
  const eventMs=new Date(lastEventAt).getTime();
  return Number.isFinite(eventMs)&&(nowMs-eventMs<cooldown);
}
export function matchesRule(value:number,operator:string,threshold:number) {
  switch(operator) {
    case ">": return value > threshold;
    case ">=": return value >= threshold;
    case "<": return value < threshold;
    case "<=": return value <= threshold;
    case "=": return value === threshold;
    default: return false;
  }
}

const metricEvaluationQueues = new Map<string,Promise<void>>();

export async function withDistributedAlertLock<T>(key:string,ttlMs:number,work:()=>Promise<T>):Promise<{acquired:boolean;value?:T}>{
 const rawUrl=process.env.UPSTASH_REDIS_REST_URL||"",url=rawUrl.endsWith("/")?rawUrl.slice(0,-1):rawUrl,token=process.env.UPSTASH_REDIS_REST_TOKEN||"";
 if(!url&&!token)return {acquired:true,value:await work()};
 if(!url.startsWith("https://")||!token)throw new Error("Shared alert lock requires complete Upstash Redis REST configuration.");
 const lockToken=randomUUID();
 const command=async(args:string[])=>{
  const response=await fetch(url,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(args),cache:"no-store"});
  if(!response.ok)throw new Error("Shared alert lock service unavailable.");
  const data=await response.json() as {result?:unknown};
  if(!Object.prototype.hasOwnProperty.call(data,"result"))throw new Error("Invalid shared alert lock response.");
  return data.result;
 };
 const acquired=await command(["SET",key,lockToken,"NX","PX",String(Math.max(1000,Math.floor(ttlMs)))]);
 if(acquired!=="OK")return {acquired:false};
 try{return {acquired:true,value:await work()};}
 finally{
  const script="if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end";
  await command(["EVAL",script,"1",key,lockToken]).catch(error=>console.error("alert distributed lock release failed",error));
 }
}

async function evaluateAgentMetricsCore(agentId:string, ip:string|null, snapshot:MetricSnapshot, now=new Date()) {
  const rules=await all<Rule>("SELECT id,rule_key,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,scope_json FROM alert_rules WHERE enabled=1");
  const nowIso=now.toISOString(), nowMs=now.getTime();
  for(const rule of rules) {
    if(!matchesAlertScope(rule.scope_json,agentId,ip))continue;
    const value=metricValue(rule,snapshot);
    if(value==null) continue; // Missing/unsupported metrics never trigger or auto-resolve.
    const matches=matchesRule(value,rule.operator,Number(rule.threshold));
    const states=await all<any>("SELECT triggered_since,event_id FROM alert_rule_states WHERE rule_id=? AND agent_id=? LIMIT 1",[rule.id,agentId]);
    const state=states[0];
    if(!matches) {
      if(state) {
        if(state.event_id) await auditSystemTransition(Number(state.event_id),"Resolved","auto_resolve",nowIso);
        await run("DELETE FROM alert_rule_states WHERE rule_id=? AND agent_id=?",[rule.id,agentId]);
      }
      continue;
    }
    if(!state) {
      await run("INSERT OR IGNORE INTO alert_rule_states(rule_id,agent_id,triggered_since,event_id,updated_at) VALUES(?,?,?,NULL,?)",[rule.id,agentId,nowIso,nowIso]);
      continue;
    }
    const triggeredMs=new Date(state.triggered_since).getTime();
    if(!Number.isFinite(triggeredMs) || nowMs-triggeredMs < Math.max(0,Number(rule.duration_seconds)||0)*1000) continue;
    if(state.event_id) {
      const current=await all<any>("SELECT status,suppressed_until,updated_at FROM network_events WHERE id=? LIMIT 1",[state.event_id]);
      if(current.length && current[0].status==="Suppressed" && current[0].suppressed_until && new Date(current[0].suppressed_until).getTime()<=nowMs) {
        await auditSystemTransition(Number(state.event_id),"New","suppression_expired",nowIso);
      }
      continue;
    }
    const dedupeKey="rule:"+rule.rule_key+":"+agentId;
    const existing=await all<any>("SELECT id FROM network_events WHERE dedupe_key=? AND status<>'Resolved' ORDER BY id DESC LIMIT 1",[dedupeKey]);
    let eventId=existing[0]?.id ? Number(existing[0].id) : 0;
    if(!eventId){
      const history=await all<any>("SELECT created_at FROM network_events WHERE dedupe_key=? ORDER BY id DESC LIMIT 1",[dedupeKey]);
      if(history.length&&isCooldownActive(String(history[0].created_at||""),nowMs,rule.cooldown_seconds))continue;
    }
    if(!eventId) {
      eventId=await runWithId(
        "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at,status,dedupe_key,occurrence_count,updated_at) VALUES(?,?,?,?,?,?,?,'New',?,1,?)",
        ["rule:"+rule.rule_key,rule.severity,rule.name,`شرط ${rule.metric} ${rule.operator} ${rule.threshold} برقرار مانده است. مقدار فعلی: ${value.toFixed(1)}`,agentId,ip,nowIso,dedupeKey,nowIso]
      );
      await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[eventId,"created",null,"New","system",nowIso]);
    }
    await run("UPDATE alert_rule_states SET event_id=?,updated_at=? WHERE rule_id=? AND agent_id=?",[eventId,nowIso,rule.id,agentId]);
  }
}

export async function evaluateAgentMetrics(agentId:string,ip:string|null,snapshot:MetricSnapshot,now=new Date()) {
  const key=String(agentId);
  const previous=metricEvaluationQueues.get(key)||Promise.resolve();
  let release!:()=>void;
  const current=new Promise<void>(resolve=>{release=resolve;});
  metricEvaluationQueues.set(key,current);
  await previous.catch(()=>undefined);
  try {
    await withDistributedAlertLock("network-monitor:alert-agent:"+encodeURIComponent(key),30000,()=>evaluateAgentMetricsCore(agentId,ip,snapshot,now));
  } finally {
    release();
    if(metricEvaluationQueues.get(key)===current)metricEvaluationQueues.delete(key);
  }
}

let offlineEvaluationRunning = false;
export async function evaluateScheduledRules(now = new Date()) {
  if (offlineEvaluationRunning) return;
  offlineEvaluationRunning = true;
  try {
    await withDistributedAlertLock("network-monitor:alert-scheduled-rules",900000,async()=>{
    await initDb();
    const rules = await all<Rule>("SELECT id,rule_key,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,scope_json FROM alert_rules WHERE enabled=1 AND metric IN ('agent_offline_seconds','inventory_stale_hours','agent_version_outdated')");
    if (!rules.length) return;
    const clients = await all<any>("SELECT agent_id,ip,last_seen,created_at,agent_version FROM clients");
    const inventoryRows = await all<any>("SELECT agent_id,MAX(collected_at) AS collected_at FROM endpoint_inventory_syncs GROUP BY agent_id");
    const inventoryTimes = new Map<string,string>(inventoryRows.map((row:any)=>[String(row.agent_id),String(row.collected_at)]));
    const nowIso=now.toISOString(), nowMs=now.getTime();
    for (const rule of rules) {
      for (const client of clients) {
        if(!matchesAlertScope(rule.scope_json,String(client.agent_id),client.ip==null?null:String(client.ip)))continue;
        const inventoryTime = inventoryTimes.get(String(client.agent_id)) || String(client.created_at || "");
        const minimumAgentVersion=String(process.env.MIN_SUPPORTED_AGENT_VERSION||"2.2.5");
        const value=scheduledMetricValue(rule.metric,client,inventoryTime,nowMs,minimumAgentVersion);
        if (value == null) continue;
        const matches=matchesRule(value,rule.operator,Number(rule.threshold));
        const states=await all<any>("SELECT triggered_since,event_id FROM alert_rule_states WHERE rule_id=? AND agent_id=? LIMIT 1",[rule.id,client.agent_id]);
        const state=states[0];
        if(!matches) {
          if(state) {
            if(state.event_id) await auditSystemTransition(Number(state.event_id),"Resolved","auto_resolve",nowIso);
            await run("DELETE FROM alert_rule_states WHERE rule_id=? AND agent_id=?",[rule.id,client.agent_id]);
          }
          continue;
        }
        if(!state) {
          await run("INSERT OR IGNORE INTO alert_rule_states(rule_id,agent_id,triggered_since,event_id,updated_at) VALUES(?,?,?,NULL,?)",[rule.id,client.agent_id,nowIso,nowIso]);
          continue;
        }
        const triggeredMs=new Date(state.triggered_since).getTime();
        if(!Number.isFinite(triggeredMs)||nowMs-triggeredMs<Math.max(0,Number(rule.duration_seconds)||0)*1000) continue;
        if(state.event_id) {
          const current=await all<any>("SELECT status,suppressed_until FROM network_events WHERE id=? LIMIT 1",[state.event_id]);
          if(current.length&&current[0].status==="Suppressed"&&current[0].suppressed_until&&new Date(current[0].suppressed_until).getTime()<=nowMs)
            await auditSystemTransition(Number(state.event_id),"New","suppression_expired",nowIso);
          continue;
        }
        const dedupeKey="rule:"+rule.rule_key+":"+client.agent_id;
        const existing=await all<any>("SELECT id FROM network_events WHERE dedupe_key=? AND status<>'Resolved' ORDER BY id DESC LIMIT 1",[dedupeKey]);
        let eventId=existing[0]?.id?Number(existing[0].id):0;
        if(!eventId){
          const history=await all<any>("SELECT created_at FROM network_events WHERE dedupe_key=? ORDER BY id DESC LIMIT 1",[dedupeKey]);
          if(history.length&&isCooldownActive(String(history[0].created_at||""),nowMs,rule.cooldown_seconds))continue;
        }
        if(!eventId) eventId=await runWithId(
          "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at,status,dedupe_key,occurrence_count,updated_at) VALUES(?,?,?,?,?,?,?,'New',?,1,?)",
          ["rule:"+rule.rule_key,rule.severity,rule.name,rule.metric === "agent_offline_seconds" ? "مدت عدم دریافت Heartbeat از آستانه " + rule.threshold + " ثانیه عبور کرده است. آخرین مشاهده: " + client.last_seen : "زمان به‌روزرسانی Inventory از آستانه " + rule.threshold + " ساعت عبور کرده است. آخرین جمع‌آوری: " + (inventoryTime || "ثبت نشده"),client.agent_id,client.ip,nowIso,dedupeKey,nowIso]
        );
        await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[eventId,"created",null,"New","system",nowIso]);
        await run("UPDATE alert_rule_states SET event_id=?,updated_at=? WHERE rule_id=? AND agent_id=?",[eventId,nowIso,rule.id,client.agent_id]);
      }
    }
    });
  } finally { offlineEvaluationRunning = false; }
}

export const evaluateOfflineAgents = evaluateScheduledRules;
