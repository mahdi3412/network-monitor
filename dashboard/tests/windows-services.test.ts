import test from "node:test";
import assert from "node:assert/strict";
import { isAutomaticServiceProblem, normalizeWindowsServiceStatuses, shouldResolveServiceProblem } from "../lib/windows-services";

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
