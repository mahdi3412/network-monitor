import test from "node:test";
import assert from "node:assert/strict";
import { all, initDb, run, transaction } from "../lib/db";

test("database initialization is single-flight, resolves without queue deadlock, and transactions cannot interleave", { timeout: 10000 }, async () => {
  await Promise.all(Array.from({ length: 12 }, () => initDb()));

  const table = "db_queue_test";
  await run(`CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)`);
  await run(`DELETE FROM ${table}`);

  const firstTransaction = transaction([
    { sql: `INSERT INTO ${table}(value) VALUES(?)`, params: ["tx-1"] },
    { sql: `INSERT INTO ${table}(value) VALUES(?)`, params: ["tx-2"] }
  ]);
  const concurrentWrite = run(`INSERT INTO ${table}(value) VALUES(?)`, ["outside"]);

  await Promise.all([firstTransaction, concurrentWrite]);
  const rows = await all<{ value: string }>(`SELECT value FROM ${table} ORDER BY id`);
  assert.deepEqual(rows.map((row) => row.value), ["tx-1", "tx-2", "outside"]);

  await run(`DROP TABLE ${table}`);
});
