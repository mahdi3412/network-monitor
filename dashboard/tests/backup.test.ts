import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import sqlite3 from "sqlite3";

function openDatabase(file: string) {
  return new Promise<sqlite3.Database>((resolve, reject) => {
    const db = new sqlite3.Database(file, (error) => error ? reject(error) : resolve(db));
  });
}

function run(db: sqlite3.Database, sql: string, params: unknown[] = []) {
  return new Promise<void>((resolve, reject) => {
    db.run(sql, params, (error) => error ? reject(error) : resolve());
  });
}

function get<T>(db: sqlite3.Database, sql: string, params: unknown[] = []) {
  return new Promise<T>((resolve, reject) => {
    db.get(sql, params, (error, row) => error ? reject(error) : resolve(row as T));
  });
}

function close(db: sqlite3.Database) {
  return new Promise<void>((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
}

test("SQLite backup is restorable and preserves table data", { timeout: 15000 }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "network-monitor-backup-"));
  const dataDir = path.join(temp, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const source = path.join(dataDir, "network-monitor.db");
  const db = await openDatabase(source);
  await run(db, "CREATE TABLE backup_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
  await run(db, "INSERT INTO backup_probe(id,value) VALUES(?,?)", [1, "backup-restored"]);
  await close(db);

  try {
    const result = spawnSync(process.execPath, [path.resolve("dashboard/scripts/backup.mjs")], {
      cwd: temp,
      encoding: "utf8",
      env: { ...process.env, BACKUP_DIR: path.join(temp, "backups"), BACKUP_KEEP: "2" }
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const files = fs.readdirSync(path.join(temp, "backups")).filter((name) => name.endsWith(".sqlite"));
    assert.equal(files.length, 1);
    const restored = await openDatabase(path.join(temp, "backups", files[0]));
    try {
      const row = await get<{ value: string }>(restored, "SELECT value FROM backup_probe WHERE id=1");
      assert.equal(row.value, "backup-restored");
      const integrity = await get<{ integrity_check: string }>(restored, "PRAGMA integrity_check");
      assert.equal(integrity.integrity_check, "ok");
    } finally {
      await close(restored);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
