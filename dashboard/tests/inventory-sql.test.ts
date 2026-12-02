import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { buildInventoryQuery, duplicateCountQuery, summaryQuery } from "../lib/inventory-query";
import { buildUnmanagedQuery } from "../lib/unmanaged-query";

const now = Date.now();
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

function clientsDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE clients (id INTEGER PRIMARY KEY, agent_id TEXT UNIQUE, ip TEXT, mac TEXT, hostname TEXT, username TEXT,
    first_name TEXT, last_name TEXT, personnel_id TEXT, os TEXT, os_version TEXT, cpu TEXT, ram_mb INTEGER, agent_version TEXT,
    last_seen TEXT, created_at TEXT, manufacturer TEXT, model TEXT, serial_number TEXT, bios_version TEXT, last_boot TEXT,
    disk_total_gb REAL, disk_free_gb REAL, domain TEXT, domain_joined INTEGER)`);
  const insert = db.prepare(
    "INSERT INTO clients(agent_id,ip,mac,hostname,username,first_name,last_name,personnel_id,os_version,last_seen,created_at,manufacturer,model,serial_number) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  );
  const rows: unknown[][] = [
    ["a1", "10.0.0.2", "AA:BB:CC:00:00:01", "PC-ACC-01", "ali.r", "علی", "رضایی", "1001", "Windows 11 Pro 23H2", ago(30), ago(9999), "Dell Inc.", "OptiPlex 7090", "SN-ABC-123"],
    ["a2", "10.0.0.10", "AA:BB:CC:00:00:02", "PC-ACC-02", "sara.m", "سارا", "محمدی", "1002", "Windows 10 Pro 22H2", ago(400), ago(9999), "HP", "EliteDesk 800", "SN-XYZ-999"],
    ["a3", "10.0.0.9", "AA:BB:CC:00:00:03", "PC-HR-01", "reza.k", "رضا", "کریمی", "1003", "Windows 10 Pro 22H2", ago(5000), ago(9999), null, null, null],
    ["a4", "10.0.0.2", "AA:BB:CC:00:00:04", "PC-HR-02", "", "", "", "", "Windows 11 Pro 23H2", ago(60), ago(9999), null, null, null],
    ["a5", "10.0.0.50", "AA:BB:CC:00:00:05", "PC-ACC-01", "", "", "", "", "Windows 11 Pro 23H2", ago(90), ago(9999), null, null, null],
    ["a6", "10.0.0.9", "AA:BB:CC:00:00:06", "OLD-PC", "x", "", "", "", "Windows 7", ago(99999), ago(99999), null, null, null]
  ];
  for (const row of rows) insert.run(...(row as any[]));
  return db;
}

function inventory(db: DatabaseSync, qs: string) {
  const q = buildInventoryQuery(new URLSearchParams(qs), now);
  const items = db.prepare(q.listSql).all(...(q.listArgs as any[])) as any[];
  const total = (db.prepare(q.countSql).get(...(q.countArgs as any[])) as any).n as number;
  return { ids: items.map((r) => r.agent_id as string), total, items };
}

test("inventory: IPs sort numerically, not alphabetically", () => {
  const db = clientsDb();
  assert.deepEqual(inventory(db, "sort=ip&dir=asc").ids, ["a1", "a4", "a3", "a6", "a2", "a5"]);
});

test("inventory: search covers IP, MAC (dashes), Persian names, personnel id, hardware; terms are ANDed", () => {
  const db = clientsDb();
  assert.deepEqual(inventory(db, "q=10.0.0.2").ids.sort(), ["a1", "a4"]);
  assert.deepEqual(inventory(db, "q=" + encodeURIComponent("علی رضایی")).ids, ["a1"]);
  assert.deepEqual(inventory(db, "q=aa-bb-cc-00-00-03").ids, ["a3"]);
  assert.deepEqual(inventory(db, "q=1002").ids, ["a2"]);
  assert.deepEqual(inventory(db, "q=SN-ABC").ids, ["a1"]);
  assert.deepEqual(inventory(db, "q=elitedesk").ids, ["a2"]);
  assert.deepEqual(inventory(db, "q=dell+optiplex").ids, ["a1"]);
  assert.deepEqual(inventory(db, "q=hp+sara").ids, ["a2"]);
  assert.deepEqual(inventory(db, "q=nomatch").ids, []);
});

test("inventory: status filters follow the heartbeat interval; duplicates ignore stale records", () => {
  const db = clientsDb();
  assert.deepEqual(inventory(db, "status=online").ids.sort(), ["a1", "a4", "a5"]);
  assert.deepEqual(inventory(db, "status=recent").ids, ["a2"]);
  assert.deepEqual(inventory(db, "status=offline").ids.sort(), ["a3", "a6"]);

  const dup = inventory(db, "dup=1");
  assert.deepEqual(dup.ids.sort(), ["a1", "a4", "a5"], "a1/a4 share an IP, a1/a5 share a hostname; stale a3/a6 do not count");
  assert.equal(inventory(db, "").items.find((r) => r.agent_id === "a3").dup_ip, 0);

  const summary = summaryQuery(now);
  assert.deepEqual({ ...(db.prepare(summary.sql).get(...(summary.args as any[])) as any) }, { total: 6, online: 3, recent: 1 });
  const duplicates = duplicateCountQuery(now);
  assert.equal((db.prepare(duplicates.sql).get(...(duplicates.args as any[])) as any).n, 3);
});

test("inventory: LIKE wildcards and SQL injection attempts are treated as plain text", () => {
  const db = clientsDb();
  assert.deepEqual(inventory(db, "q=%25").ids, []);
  assert.deepEqual(inventory(db, "q=" + encodeURIComponent("' OR 1=1 --") + "&sort=ip;drop").ids, []);
  assert.equal(inventory(db, "page=2&pageSize=10").ids.length, 0);
  assert.equal(buildInventoryQuery(new URLSearchParams("format=csv"), now).listSql.includes("LIMIT 20000"), true);
});

function unmanagedDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE clients (id INTEGER PRIMARY KEY, agent_id TEXT UNIQUE, ip TEXT, mac TEXT, hostname TEXT, last_seen TEXT NOT NULL);
    CREATE TABLE network_hosts (id INTEGER PRIMARY KEY, agent_id TEXT, ip TEXT, hostname TEXT, username TEXT, mac TEXT, subnet TEXT,
      device_type TEXT, services TEXT, latency_ms INTEGER, reachable INTEGER, first_seen TEXT, last_seen TEXT);`);
  const client = db.prepare("INSERT INTO clients(agent_id,ip,mac,hostname,last_seen) VALUES(?,?,?,?,?)");
  client.run("c1", "10.0.0.5", "AA:BB:CC:00:00:05", "PC-ONE", ago(30));
  client.run("c2", "10.0.0.99", "AA:BB:CC:00:00:77", "PC-TWO", ago(30));
  client.run("c3", "10.0.0.98", "AA:BB:CC:00:00:88", "PC-THREE", ago(30));
  client.run("c4", "10.0.0.20", "AA:BB:CC:00:00:20", "STALE-PC", ago(999999));
  const host = db.prepare("INSERT INTO network_hosts(agent_id,ip,hostname,username,mac,subnet,device_type,services,reachable,first_seen,last_seen) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  host.run("__server__", "10.0.0.5", "pc-one.corp.local", "", "aa:bb:cc:00:00:05", "10.0.0.0/24", "windows", '["SMB"]', 1, ago(9999), ago(100));
  host.run("__server__", "10.0.0.6", "", "", "aa:bb:cc:00:00:77", "10.0.0.0/24", "windows", '["SMB"]', 1, ago(9999), ago(100));
  host.run("__server__", "10.0.0.7", "PC-THREE.corp.local", "", "", "10.0.0.0/24", "windows", '["RDP"]', 1, ago(9999), ago(100));
  host.run("__server__", "10.0.0.20", "", "", "aa:bb:cc:00:00:99", "10.0.0.0/24", "printer", '["Printer","HTTP"]', 1, ago(9999), ago(100));
  host.run("__server__", "10.0.0.30", "SW-CORE", "", "aa:bb:cc:00:00:30", "10.0.0.0/24", "linux-or-network", '["SSH"]', 1, ago(9999), ago(200));
  host.run("__server__", "10.0.0.31", "LAPTOP-GUEST", "guest", "aa:bb:cc:00:00:31", "10.0.0.0/24", "windows", '["SMB"]', 1, ago(9999), ago(300));
  host.run("__server__", "10.0.0.40", "OLD-DEV", "", "aa:bb:cc:00:00:40", "10.0.0.0/24", "unknown", "[]", 1, ago(9999999), ago(9999999));
  host.run("__server__", "10.0.0.41", "", "", "", "10.0.0.0/24", "unknown", "[]", 0, ago(9999), ago(100));
  host.run("legacy-agent", "10.0.0.50", "X", "", "", "10.0.0.0/24", "unknown", "[]", 1, ago(9999), ago(100));
  return db;
}

function unmanaged(db: DatabaseSync, qs: string) {
  const q = buildUnmanagedQuery(new URLSearchParams(qs), now);
  const rows = db.prepare(q.listSql).all(...(q.listArgs as any[])) as any[];
  const total = (db.prepare(q.countSql).get(...(q.countArgs as any[])) as any).n as number;
  return { ips: rows.map((r) => r.ip as string), total, q };
}

test("unmanaged: hosts matching a recent agent by IP, MAC or short hostname are excluded", () => {
  const db = unmanagedDb();
  const result = unmanaged(db, "");
  assert.deepEqual(result.ips, ["10.0.0.20", "10.0.0.30", "10.0.0.31"], "managed, stale, unreachable and legacy rows are all excluded");
  assert.equal(result.total, 3);
});

test("unmanaged: search, type, window, sorting and injection safety", () => {
  const db = unmanagedDb();
  assert.deepEqual(unmanaged(db, "q=printer").ips, ["10.0.0.20"]);
  assert.deepEqual(unmanaged(db, "q=10.0.0&type=windows").ips, ["10.0.0.31"]);
  assert.deepEqual(unmanaged(db, "sort=ip&dir=asc").ips, ["10.0.0.20", "10.0.0.30", "10.0.0.31"]);
  assert.deepEqual(unmanaged(db, "q=" + encodeURIComponent("' OR 1=1 --") + "&sort=x;drop").ips, []);
  const q = unmanaged(db, "").q;
  assert.deepEqual(
    db.prepare(q.typesSql).all(...(q.typesArgs as any[])).map((r: any) => `${r.type}:${r.n}`).sort(),
    ["linux-or-network:1", "printer:1", "windows:1"]
  );
});
