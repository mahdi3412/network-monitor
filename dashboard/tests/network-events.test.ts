import test from "node:test";
import assert from "node:assert/strict";
import { all, initDb, run, runWithId } from "../lib/db";

test("network event storage persists discovery events and acknowledgement timestamps", async () => {
  await initDb();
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

    const acknowledgedAt = new Date().toISOString();
    await run("UPDATE network_events SET acknowledged_at=? WHERE id=?", [acknowledgedAt, id]);
    const acknowledged = await all<any>(
      "SELECT acknowledged_at FROM network_events WHERE id=?",
      [id]
    );
    assert.equal(acknowledged[0].acknowledged_at, acknowledgedAt);
  } finally {
    await run("DELETE FROM network_events WHERE id=?", [id]);
  }
});
