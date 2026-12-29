import test from "node:test";
import assert from "node:assert/strict";
import { isAutomaticServiceProblem, normalizeWindowsServiceStatuses, shouldResolveServiceProblem, syncWindowsServiceAlerts } from "../lib/windows-services";
import { all, initDb, run } from "../lib/db";

test("Windows service telemetry is normalized, bounded and rejects malformed rows",()=>{
 const rows=normalizeWindowsServiceStatuses([
  {name:"Dnscache",displayName:"DNS Client",state:"Stopped",startMode:"Auto"},
  {name:"LanmanWorkstation",state:"Running",startMode:"Auto"},
  {name:"bad name",state:"Stopped",startMode:"Auto"},
  {name:"Winmgmt",state:"Stopped",startMode:"Unknown"},
  {name:"EventLog",state:"Mystery",startMode:"Auto"}
 ]);
 assert.deepEqual(rows,[
  {name:"Dnscache",displayName:"DNS Client",state:"Stopped",startMode:"Auto"},
  {name:"LanmanWorkstation",displayName:"LanmanWorkstation",state:"Running",startMode:"Auto"}
 ]);
 assert.equal(normalizeWindowsServiceStatuses(null),null);
 assert.equal(normalizeWindowsServiceStatuses(Array.from({length:25},(_,i)=>({name:"S"+i,state:"Running",startMode:"Auto"})))?.length,20);
});

test("only stopped or paused automatic Windows services trigger alerts",()=>{
 assert.equal(isAutomaticServiceProblem({name:"Dnscache",displayName:"DNS Client",state:"Stopped",startMode:"Auto"}),true);
 assert.equal(isAutomaticServiceProblem({name:"Dnscache",displayName:"DNS Client",state:"Paused",startMode:"Auto"}),true);
 assert.equal(isAutomaticServiceProblem({name:"Spooler",displayName:"Print Spooler",state:"Stopped",startMode:"Manual"}),false);
 assert.equal(shouldResolveServiceProblem({name:"Dnscache",displayName:"DNS Client",state:"Running",startMode:"Auto"}),true);
 assert.equal(shouldResolveServiceProblem({name:"Spooler",displayName:"Print Spooler",state:"Stopped",startMode:"Manual"}),true);
 assert.equal(shouldResolveServiceProblem({name:"Dnscache",displayName:"DNS Client",state:"Stopped",startMode:"Auto"}),false);
});


test("Windows service alert lifecycle deduplicates repeats and resolves on recovery",async()=>{
 await initDb();
 const agentId="__windows_service_test__"+Date.now();
 const now=new Date("2026-12-29T10:00:00.000Z");
 const columns=await all<{name:string}>("PRAGMA table_info(telemetry_samples)");
 assert.ok(columns.some(column=>column.name==="service_status_json"));
 await run("INSERT INTO telemetry_samples(agent_id,collected_at,service_status_json) VALUES(?,?,?)",[agentId,now.toISOString(),JSON.stringify([{name:"Dnscache",state:"Stopped",startMode:"Auto"}])]);
 const sample=await all<any>("SELECT service_status_json FROM telemetry_samples WHERE agent_id=?",[agentId]);
 assert.equal(JSON.parse(sample[0].service_status_json)[0].name,"Dnscache");
 const stopped={name:"Dnscache",displayName:"DNS Client",state:"Stopped",startMode:"Auto"};
 const running={...stopped,state:"Running"};
 const key="windows-service:"+agentId+":Dnscache";
 try{
  assert.deepEqual(await syncWindowsServiceAlerts(agentId,"TEST-PC","192.0.2.20",[stopped],now),{created:1,updated:0,resolved:0});
  assert.deepEqual(await syncWindowsServiceAlerts(agentId,"TEST-PC","192.0.2.20",[stopped],new Date(now.getTime()+60000)),{created:0,updated:1,resolved:0});
  const active=await all<any>("SELECT id,status,occurrence_count FROM network_events WHERE dedupe_key=?",[key]);
  assert.equal(active.length,1);
  assert.equal(active[0].status,"New");
  assert.equal(active[0].occurrence_count,2);
  assert.deepEqual(await syncWindowsServiceAlerts(agentId,"TEST-PC","192.0.2.20",[running],new Date(now.getTime()+120000)),{created:0,updated:0,resolved:1});
  const resolved=await all<any>("SELECT status,resolved_at FROM network_events WHERE dedupe_key=?",[key]);
  assert.equal(resolved[0].status,"Resolved");
  assert.ok(resolved[0].resolved_at);
  const audit=await all<any>("SELECT action,previous_status,new_status FROM network_event_audit WHERE event_id=(SELECT id FROM network_events WHERE dedupe_key=?) ORDER BY id",[key]);
  assert.deepEqual(audit.map(row=>[row.action,row.previous_status,row.new_status]),[["created",null,"New"],["auto_resolve","New","Resolved"]]);
 }finally{
  await run("DELETE FROM telemetry_samples WHERE agent_id=?",[agentId]);
  await run("DELETE FROM network_event_audit WHERE event_id IN (SELECT id FROM network_events WHERE dedupe_key=?)",[key]);
  await run("DELETE FROM network_events WHERE dedupe_key=?",[key]);
 }
});
