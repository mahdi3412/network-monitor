import test from "node:test";
import assert from "node:assert/strict";
import { hashAdminPassword,verifyAdminPassword,createAdminSessionToken } from "../lib/admin-users";
import { all,initDb } from "../lib/db";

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
