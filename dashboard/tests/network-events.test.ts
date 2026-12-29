import test from "node:test";
import assert from "node:assert/strict";
import { all, initDb, run, runWithId } from "../lib/db";
import { transitionNetworkEvent } from "../lib/network-event-actions";

test("network event storage persists discovery events and acknowledgement timestamps", async () => {
  await initDb();
  const hostColumns = await all<{ name: string }>("PRAGMA table_info(network_hosts)");
  assert.ok(hostColumns.some((column) => column.name === "missed_scans"), "offline detection migration must be present");
  const auditColumns = await all<{ name: string }>("PRAGMA table_info(network_event_audit)");
  assert.ok(auditColumns.some((column) => column.name === "previous_status"), "alert audit migration must be present");
  const createdAt = new Date().toISOString();
  const id = await runWithId(
    "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
    ["test_discovery", "info", "test event", "test details", "__test__", "192.0.2.10", createdAt]
  );

  try {
    const inserted = await all<any>(
      "SELECT event_type,severity,title,ip,acknowledged_at FROM network_events WHERE id=?",
      [id]
    );
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].event_type, "test_discovery");
    assert.equal(inserted[0].acknowledged_at, null);
    const searched = await all<any>(
      "SELECT id FROM network_events WHERE (instr(lower(COALESCE(title,'')),lower(?))>0 OR instr(lower(COALESCE(description,'')),lower(?))>0 OR instr(lower(COALESCE(agent_id,'')),lower(?))>0 OR instr(lower(COALESCE(ip,'')),lower(?))>0 OR instr(lower(COALESCE(event_type,'')),lower(?))>0)",
      ["192.0.2.10","192.0.2.10","192.0.2.10","192.0.2.10","192.0.2.10"]
    );
    assert.equal(searched.length,1);
    assert.equal(Number(searched[0].id),id);
    await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[id,"test","New","Acknowledged","test",createdAt]);
    const audit = await all<any>("SELECT previous_status,new_status,actor FROM network_event_audit WHERE event_id=?",[id]);
    assert.equal(audit.length,1);
    assert.equal(audit[0].previous_status,"New");
    assert.equal(audit[0].new_status,"Acknowledged");

    const acknowledgedAt = new Date().toISOString();
    await run("UPDATE network_events SET acknowledged_at=? WHERE id=?", [acknowledgedAt, id]);
    const acknowledged = await all<any>(
      "SELECT acknowledged_at FROM network_events WHERE id=?",
      [id]
    );
    assert.equal(acknowledged[0].acknowledged_at, acknowledgedAt);
  } finally {
    await run("DELETE FROM network_event_audit WHERE event_id=?", [id]);
    await run("DELETE FROM network_events WHERE id=?", [id]);
  }
});


test("alert lifecycle actions audit acknowledge, suppress, reopen and resolve transitions",async()=>{
 await initDb();
 const now=new Date("2026-12-29T12:00:00.000Z");
 const id=await runWithId("INSERT INTO network_events(event_type,severity,title,description,created_at,status,updated_at) VALUES(?,?,?,?,?,'New',?)",
  ["test_lifecycle","warning","lifecycle test","test evidence",now.toISOString(),now.toISOString()]);
 try{
  const acknowledged=await transitionNetworkEvent({id,action:"acknowledge",actor:"test-admin",now});
  assert.equal(acknowledged.ok,true);
  let rows=await all<any>("SELECT status,acknowledged_at FROM network_events WHERE id=?",[id]);
  assert.equal(rows[0].status,"Acknowledged");
  assert.ok(rows[0].acknowledged_at);

  const suppressed=await transitionNetworkEvent({id,action:"suppress",actor:"test-admin",minutes:2,now:new Date(now.getTime()+1000)});
  assert.equal(suppressed.ok,true);
  rows=await all<any>("SELECT status,suppressed_until FROM network_events WHERE id=?",[id]);
  assert.equal(rows[0].status,"Suppressed");
  assert.equal(rows[0].suppressed_until,new Date(now.getTime()+121000).toISOString());

  const invalid=await transitionNetworkEvent({id,action:"suppress",actor:"test-admin",minutes:0,now});
  assert.equal(invalid.ok,false);
  assert.equal(invalid.status,400);

  const reopened=await transitionNetworkEvent({id,action:"reopen",actor:"test-admin",now:new Date(now.getTime()+2000)});
  assert.equal(reopened.ok,true);
  rows=await all<any>("SELECT status,acknowledged_at,resolved_at,suppressed_until FROM network_events WHERE id=?",[id]);
  assert.equal(rows[0].status,"New");
  assert.equal(rows[0].acknowledged_at,null);
  assert.equal(rows[0].resolved_at,null);
  assert.equal(rows[0].suppressed_until,null);

  const resolved=await transitionNetworkEvent({id,action:"resolve",actor:"test-admin",now:new Date(now.getTime()+3000)});
  assert.equal(resolved.ok,true);
  rows=await all<any>("SELECT status,resolved_at FROM network_events WHERE id=?",[id]);
  assert.equal(rows[0].status,"Resolved");
  assert.ok(rows[0].resolved_at);
  const audit=await all<any>("SELECT action,previous_status,new_status,actor FROM network_event_audit WHERE event_id=? ORDER BY id",[id]);
  assert.deepEqual(audit.map(row=>[row.action,row.previous_status,row.new_status]),[
   ["acknowledge","New","Acknowledged"],
   ["suppress","Acknowledged","Suppressed"],
   ["reopen","Suppressed","New"],
   ["resolve","New","Resolved"]
  ]);
  assert.ok(audit.every(row=>row.actor==="test-admin"));
 }finally{
  await run("DELETE FROM network_event_audit WHERE event_id=?",[id]);
  await run("DELETE FROM network_events WHERE id=?",[id]);
 }
});
