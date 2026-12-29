import test from "node:test";
import assert from "node:assert/strict";
import { all, initDb, run, runWithId } from "../lib/db";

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
