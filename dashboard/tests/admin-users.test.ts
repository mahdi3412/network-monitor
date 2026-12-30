import test from "node:test";
import assert from "node:assert/strict";
import { hashAdminPassword,verifyAdminPassword,createAdminSessionToken } from "../lib/admin-users";
import { all,initDb } from "../lib/db";
import { GET as listAdminUsers } from "../app/api/admin-users/route";

test("database admin password hashes are salted and verifiable",()=>{
  const password="long-strong-password-for-admin-2026";
  const first=hashAdminPassword(password),second=hashAdminPassword(password);
  assert.notEqual(first,second);
  assert.equal(verifyAdminPassword(password,first),true);
  assert.equal(verifyAdminPassword("wrong-password",first),false);
  assert.equal(verifyAdminPassword(password,"invalid"),false);
});

test("database admin user schema is versioned and does not expose password hash in list projections",async()=>{
  await initDb();
  const migration=await all<any>("SELECT version FROM schema_migrations WHERE version=?",["20261230_004_database_admin_users"]);
  assert.equal(migration.length,1);
  const columns=await all<any>("PRAGMA table_info(admin_users)");
  assert.ok(columns.some(x=>x.name==="password_hash"));
  assert.ok(columns.some(x=>x.name==="role"));
  assert.ok(columns.some(x=>x.name==="is_active"));
  const token=createAdminSessionToken({username:"test-user",role:"viewer",secret:"this-is-a-test-session-secret-with-over-32-characters",expiresInSeconds:120});
  assert.equal(token.split(".").length,2);
});


test("admin user list access is recorded without exposing password hashes",async()=>{
  await initDb();
  const actor="audit-list-test-admin";
  const response=await listAdminUsers(new Request("http://localhost/api/admin-users",{headers:{"x-network-monitor-user":actor,"x-real-ip":"192.0.2.10"}}));
  assert.equal(response.status,200);
  const payload=await response.json() as {users:Array<Record<string,unknown>>};
  assert.ok(Array.isArray(payload.users));
  assert.ok(payload.users.every(user=>!("password_hash" in user)));
  const entries=await all<any>("SELECT actor,action,resource_type,details_json,source_ip FROM admin_audit_log WHERE actor=? AND action=? ORDER BY id DESC LIMIT 1",[actor,"admin_user_list_viewed"]);
  assert.equal(entries.length,1);
  assert.equal(entries[0].resource_type,"admin_user_collection");
  assert.equal(entries[0].source_ip,"192.0.2.10");
  assert.equal(JSON.parse(entries[0].details_json).resultCount,payload.users.length);
});
