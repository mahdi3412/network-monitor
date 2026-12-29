import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAgentMetrics, isCooldownActive, matchesAlertScope, matchesRule, metricValue, normalizeAlertScope, resetAlertRuleStates, scheduledMetricValue } from "../lib/alert-engine";
import { all, initDb, run, runWithId } from "../lib/db";

test("alert metrics: calculate RAM and disk percentages only from complete samples", () => {
  assert.equal(metricValue({metric:"cpu_percent"},{cpuPercent:91.2}),91.2);
  assert.equal(metricValue({metric:"memory_percent"},{memoryTotalBytes:1600,memoryUsedBytes:1200}),75);
  assert.equal(metricValue({metric:"disk_free_percent"},{diskTotalBytes:1000,diskFreeBytes:90}),9);
  assert.equal(metricValue({metric:"latency_ms"},{latencyMs:280}),280);
  assert.equal(metricValue({metric:"packet_loss_percent"},{packetLossPercent:6.5}),6.5);
  assert.equal(metricValue({metric:"packet_loss_percent"},{packetLossPercent:120}),100);
  assert.equal(metricValue({metric:"latency_ms"},{latencyMs:null}),null);
  assert.equal(metricValue({metric:"memory_percent"},{memoryTotalBytes:0,memoryUsedBytes:10}),null);
  assert.equal(metricValue({metric:"disk_free_percent"},{diskTotalBytes:1000}),null);
  assert.equal(metricValue({metric:"cpu_percent"},{cpuPercent:null}),null);
});

test("alert operators: boundaries are deterministic and unsupported operators fail closed", () => {
  assert.equal(matchesRule(91,">",90),true);
  assert.equal(matchesRule(90,">",90),false);
  assert.equal(matchesRule(90,">=",90),true);
  assert.equal(matchesRule(9,"<",10),true);
  assert.equal(matchesRule(10,"<",10),false);
  assert.equal(matchesRule(10,"=",10),true);
  assert.equal(matchesRule(10,"DROP TABLE",10),false);
});


test("changing an alert rule resolves and audits its active event state", async () => {
  await initDb();
  const ruleColumns=await all<{name:string}>("PRAGMA table_info(alert_rules)");
  assert.ok(ruleColumns.some(column=>column.name==="cooldown_seconds"));
  const now=new Date().toISOString();
  const ruleId=await runWithId(
    "INSERT INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["test-reset-"+Date.now(),"test reset","cpu_percent",">",90,0,"warning",1,"{}",now,now]
  );
  const eventId=await runWithId(
    "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
    ["test_rule","warning","test active rule","test","__test_reset__","192.0.2.11",now,"New",now]
  );
  try {
    await run("INSERT INTO alert_rule_states(rule_id,agent_id,triggered_since,event_id,updated_at) VALUES(?,?,?,?,?)",
      [ruleId,"__test_reset__",now,eventId,now]);
    assert.equal(await resetAlertRuleStates(ruleId,"rule_changed"),1);
    const state=await all("SELECT rule_id FROM alert_rule_states WHERE rule_id=?",[ruleId]);
    const event=await all<any>("SELECT status,resolved_at FROM network_events WHERE id=?",[eventId]);
    const audit=await all<any>("SELECT action,previous_status,new_status FROM network_event_audit WHERE event_id=? ORDER BY id DESC LIMIT 1",[eventId]);
    assert.equal(state.length,0);
    assert.equal(event[0].status,"Resolved");
    assert.ok(event[0].resolved_at);
    assert.equal(audit[0].action,"rule_changed");
    assert.equal(audit[0].previous_status,"New");
    assert.equal(audit[0].new_status,"Resolved");
  } finally {
    await run("DELETE FROM alert_rule_states WHERE rule_id=?",[ruleId]);
    await run("DELETE FROM network_event_audit WHERE event_id=?",[eventId]);
    await run("DELETE FROM network_events WHERE id=?",[eventId]);
    await run("DELETE FROM alert_rules WHERE id=?",[ruleId]);
  }
});


test("alert scopes match explicit Agent IDs and IPv4 CIDR ranges and fail closed on invalid input",()=>{
  assert.equal(normalizeAlertScope({agentIds:["agent-a"],subnets:["192.168.10.0/24"]})!==null,true);
  assert.equal(matchesAlertScope({agentIds:["agent-a"],subnets:["192.168.10.0/24"]},"agent-a","192.168.10.44"),true);
  assert.equal(matchesAlertScope({agentIds:["agent-a"],subnets:["192.168.10.0/24"]},"agent-b","192.168.10.44"),false);
  assert.equal(matchesAlertScope({agentIds:[],subnets:["192.168.10.0/24"]},"agent-a","192.168.11.44"),false);
  assert.equal(matchesAlertScope({agentIds:[],subnets:["192.168.10.0/24"]},"agent-a",null),false);
  assert.equal(normalizeAlertScope({subnets:["192.168.10.0/99"]}),null);
  assert.equal(matchesAlertScope("{bad json","agent-a","192.168.10.44"),false);
  assert.equal(matchesAlertScope({},"agent-a","192.168.10.44"),true);
});


test("alert cooldown suppresses repeats until the configured boundary and handles future timestamps safely",()=>{
 const now=100000;
 assert.equal(isCooldownActive("1970-01-01T00:01:10.001Z",now,30),true);
 assert.equal(isCooldownActive("1970-01-01T00:01:10.000Z",now,30),false);
 assert.equal(isCooldownActive("1970-01-01T00:01:40.001Z",now,30),true);
 assert.equal(isCooldownActive("1970-01-01T00:01:39.999Z",now,0),false);
 assert.equal(isCooldownActive(null,now,30),false);
});


test("default alert rules include offline, inventory, CPU, memory, disk and outdated Agent thresholds",async()=>{
 await initDb();
 const rows=await all<any>("SELECT rule_key,metric,operator,threshold,duration_seconds,enabled FROM alert_rules WHERE rule_key IN ('agent-offline-5m','inventory-stale-48h','cpu-high','memory-high','disk-low','agent-version-outdated','latency-high','packet-loss-high')");
 const byKey=new Map(rows.map(row=>[row.rule_key,row]));
 assert.equal(byKey.get("agent-offline-5m")?.threshold,300);
 assert.equal(byKey.get("inventory-stale-48h")?.threshold,48);
 assert.equal(byKey.get("cpu-high")?.threshold,90);
 assert.equal(byKey.get("memory-high")?.threshold,90);
 assert.equal(byKey.get("disk-low")?.threshold,10);
 assert.equal(byKey.get("agent-version-outdated")?.metric,"agent_version_outdated");
 assert.equal(byKey.get("agent-version-outdated")?.threshold,1);
 assert.equal(byKey.get("latency-high")?.metric,"latency_ms");
 assert.equal(byKey.get("latency-high")?.threshold,250);
 assert.equal(byKey.get("packet-loss-high")?.metric,"packet_loss_percent");
 assert.equal(byKey.get("packet-loss-high")?.threshold,5);
 assert.equal(rows.length,8);
 assert.ok(rows.every(row=>Number(row.enabled)===1));
});


test("concurrent telemetry for one Agent creates only one active rule event",async()=>{
 await initDb();
 const suffix=String(Date.now());
 const agentId="__concurrent_alert_"+suffix;
 const ruleKey="__concurrent_rule_"+suffix;
 const dedupeKey="rule:"+ruleKey+":"+agentId;
 const now=new Date();
 const nowIso=now.toISOString();
 const earlier=new Date(now.getTime()-120000).toISOString();
 const ruleId=await runWithId(
  "INSERT INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
  [ruleKey,"concurrency test","cpu_percent",">",90,0,0,"warning",1,"{}",nowIso,nowIso]
 );
 try{
  await run("INSERT INTO alert_rule_states(rule_id,agent_id,triggered_since,event_id,updated_at) VALUES(?,?,?,NULL,?)",[ruleId,agentId,earlier,nowIso]);
  await Promise.all([
   evaluateAgentMetrics(agentId,"192.0.2.77",{cpuPercent:99},now),
   evaluateAgentMetrics(agentId,"192.0.2.77",{cpuPercent:99},now)
  ]);
  const events=await all<any>("SELECT id,status FROM network_events WHERE dedupe_key=? AND status<>'Resolved'",[dedupeKey]);
  const states=await all<any>("SELECT event_id FROM alert_rule_states WHERE rule_id=? AND agent_id=?",[ruleId,agentId]);
  assert.equal(events.length,1);
  assert.equal(Number(states[0]?.event_id),Number(events[0]?.id));
 }finally{
  const events=await all<any>("SELECT id FROM network_events WHERE dedupe_key=?",[dedupeKey]);
  for(const event of events){
   await run("DELETE FROM network_event_audit WHERE event_id=?",[event.id]);
   await run("DELETE FROM network_events WHERE id=?",[event.id]);
  }
  await run("DELETE FROM alert_rule_states WHERE rule_id=? AND agent_id=?",[ruleId,agentId]);
  await run("DELETE FROM alert_rules WHERE id=?",[ruleId]);
 }
});


test("scheduled offline and inventory metrics use deterministic timestamps and version thresholds",()=>{
 const now=Date.parse("2026-12-29T12:00:00.000Z");
 assert.equal(scheduledMetricValue("agent_offline_seconds",{last_seen:"2026-12-29T11:55:00.000Z"},null,now,"2.2.5"),300);
 assert.equal(scheduledMetricValue("agent_offline_seconds",{last_seen:"2026-12-29T12:05:00.000Z"},null,now,"2.2.5"),0);
 assert.equal(scheduledMetricValue("inventory_stale_hours",{created_at:"2026-12-29T00:00:00.000Z"},"2026-12-27T12:00:00.000Z",now,"2.2.5"),48);
 assert.equal(scheduledMetricValue("inventory_stale_hours",{created_at:"2026-12-29T00:00:00.000Z"},null,now,"2.2.5"),12);
 assert.equal(scheduledMetricValue("agent_version_outdated",{agent_version:"2.2.4"},null,now,"2.2.5"),1);
 assert.equal(scheduledMetricValue("agent_version_outdated",{agent_version:"2.2.5"},null,now,"2.2.5"),0);
 assert.equal(scheduledMetricValue("agent_version_outdated",{agent_version:null},null,now,"2.2.5"),null);
 assert.equal(scheduledMetricValue("agent_offline_seconds",{last_seen:null},null,now,"2.2.5"),null);
});


test("per-Agent alert queue processes the later recovery snapshot instead of dropping it",async()=>{
 await initDb();
 const suffix=String(Date.now());
 const agentId="__serial_alert_"+suffix;
 const ruleKey="__serial_rule_"+suffix;
 const dedupeKey="rule:"+ruleKey+":"+agentId;
 const now=new Date();
 const nowIso=now.toISOString();
 const earlier=new Date(now.getTime()-120000).toISOString();
 const ruleId=await runWithId(
  "INSERT INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
  [ruleKey,"serial queue test","cpu_percent",">",90,0,0,"warning",1,"{}",nowIso,nowIso]
 );
 try{
  await run("INSERT INTO alert_rule_states(rule_id,agent_id,triggered_since,event_id,updated_at) VALUES(?,?,?,NULL,?)",[ruleId,agentId,earlier,nowIso]);
  await Promise.all([
   evaluateAgentMetrics(agentId,"192.0.2.78",{cpuPercent:99},now),
   evaluateAgentMetrics(agentId,"192.0.2.78",{cpuPercent:50},new Date(now.getTime()+1000))
  ]);
  const events=await all<any>("SELECT id,status FROM network_events WHERE dedupe_key=?",[dedupeKey]);
  assert.equal(events.length,1);
  assert.equal(events[0].status,"Resolved");
  const states=await all<any>("SELECT event_id FROM alert_rule_states WHERE rule_id=? AND agent_id=?",[ruleId,agentId]);
  assert.equal(states.length,0);
  const audit=await all<any>("SELECT action,previous_status,new_status FROM network_event_audit WHERE event_id=? ORDER BY id",[events[0].id]);
  assert.deepEqual(audit.map(row=>[row.action,row.previous_status,row.new_status]),[["created",null,"New"],["auto_resolve","New","Resolved"]]);
 }finally{
  await run("DELETE FROM alert_rule_states WHERE rule_id=?",[ruleId]);
  await run("DELETE FROM network_event_audit WHERE event_id IN (SELECT id FROM network_events WHERE dedupe_key=?)",[dedupeKey]);
  await run("DELETE FROM network_events WHERE dedupe_key=?",[dedupeKey]);
  await run("DELETE FROM alert_rules WHERE id=?",[ruleId]);
 }
});
