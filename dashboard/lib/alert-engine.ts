import { all, initDb, run, runWithId } from "./db";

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

type MetricSnapshot = {
  cpuPercent?: number | null;
  memoryTotalBytes?: number | null;
  memoryUsedBytes?: number | null;
  diskTotalBytes?: number | null;
  diskFreeBytes?: number | null;
};
type Rule = { id:number; rule_key:string; name:string; metric:string; operator:string; threshold:number; duration_seconds:number; severity:string };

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
  return null;
}
function finite(value: unknown): number | null {
  const n=Number(value);
  return value == null || value === "" || !Number.isFinite(n) ? null : n;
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

export async function evaluateAgentMetrics(agentId:string, ip:string|null, snapshot:MetricSnapshot, now=new Date()) {
  const rules=await all<Rule>("SELECT id,rule_key,name,metric,operator,threshold,duration_seconds,severity FROM alert_rules WHERE enabled=1");
  const nowIso=now.toISOString(), nowMs=now.getTime();
  for(const rule of rules) {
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

let offlineEvaluationRunning = false;
export async function evaluateScheduledRules(now = new Date()) {
  if (offlineEvaluationRunning) return;
  offlineEvaluationRunning = true;
  try {
    await initDb();
    const rules = await all<Rule>("SELECT id,rule_key,name,metric,operator,threshold,duration_seconds,severity FROM alert_rules WHERE enabled=1 AND metric IN ('agent_offline_seconds','inventory_stale_hours')");
    if (!rules.length) return;
    const clients = await all<any>("SELECT agent_id,ip,last_seen,created_at FROM clients");
    const inventoryRows = await all<any>("SELECT agent_id,MIN(collected_at) AS collected_at FROM endpoint_inventory_syncs GROUP BY agent_id");
    const inventoryTimes = new Map<string,string>(inventoryRows.map((row:any)=>[String(row.agent_id),String(row.collected_at)]));
    const nowIso=now.toISOString(), nowMs=now.getTime();
    for (const rule of rules) {
      for (const client of clients) {
        const lastSeenMs = new Date(client.last_seen).getTime();
        const inventoryTime = inventoryTimes.get(String(client.agent_id)) || String(client.created_at || "");
        const inventoryMs = new Date(inventoryTime).getTime();
        const value = rule.metric === "agent_offline_seconds"
          ? (Number.isFinite(lastSeenMs) ? Math.max(0,(nowMs-lastSeenMs)/1000) : null)
          : (Number.isFinite(inventoryMs) ? Math.max(0,(nowMs-inventoryMs)/3600000) : null);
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
        if(!eventId) eventId=await runWithId(
          "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at,status,dedupe_key,occurrence_count,updated_at) VALUES(?,?,?,?,?,?,?,'New',?,1,?)",
          ["rule:"+rule.rule_key,rule.severity,rule.name,rule.metric === "agent_offline_seconds" ? "مدت عدم دریافت Heartbeat از آستانه " + rule.threshold + " ثانیه عبور کرده است. آخرین مشاهده: " + client.last_seen : "زمان به‌روزرسانی Inventory از آستانه " + rule.threshold + " ساعت عبور کرده است. آخرین جمع‌آوری: " + (inventoryTime || "ثبت نشده"),client.agent_id,client.ip,nowIso,dedupeKey,nowIso]
        );
        await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[eventId,"created",null,"New","system",nowIso]);
        await run("UPDATE alert_rule_states SET event_id=?,updated_at=? WHERE rule_id=? AND agent_id=?",[eventId,nowIso,rule.id,client.agent_id]);
      }
    }
  } finally { offlineEvaluationRunning = false; }
}

export const evaluateOfflineAgents = evaluateScheduledRules;
