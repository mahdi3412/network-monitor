import test from "node:test";
import assert from "node:assert/strict";
import { all,initDb,run } from "../lib/db";
import { POST as createUser } from "../app/api/admin-users/route";
import { POST as login } from "../app/api/auth/login/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { POST as changePassword } from "../app/api/auth/change-password/route";
import { middleware } from "../middleware";
import { NextRequest } from "next/server.js";

test("database user can be created, sign in, receive a role session and change password",async()=>{
  await initDb();
  process.env.ADMIN_SESSION_SECRET="ci-admin-session-secret-with-at-least-32-characters";
  const username="dbuser-ci-"+Date.now();
  const initialPassword="initial-strong-password-ci-2026";
  const nextPassword="replacement-strong-password-ci-2026";
  let userId=0;
  try{
    const created=await createUser(new Request("http://localhost/api/admin-users",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":"bootstrap-admin"},body:JSON.stringify({username,displayName:"CI Database User",password:initialPassword,role:"operator"})}));
    assert.equal(created.status,201);
    const createdBody=await created.json();userId=Number(createdBody.id);
    assert.ok(userId>0);

    const signedIn=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:initialPassword})}));
    assert.equal(signedIn.status,200);
    const loginAudit=await all<any>("SELECT action,actor,resource_type FROM admin_audit_log WHERE action='admin_login_success' AND resource_id=? ORDER BY id DESC LIMIT 1",[String(userId)]);
    assert.equal(loginAudit[0]?.actor,username);
    assert.equal(loginAudit[0]?.resource_type,"admin_session");
    const cookie=String(signedIn.headers.get("set-cookie")||"").match(/nm_session=([^;]+)/)?.[1];
    assert.ok(cookie);
    const firstLogin=await middleware(new NextRequest("http://localhost:3000/api/network-scan",{method:"POST",headers:{cookie:"nm_session="+cookie}}));
    assert.equal(firstLogin.status,403,"first-login password change must be enforced");

    const changed=await changePassword(new Request("http://localhost/api/auth/change-password",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":username},body:JSON.stringify({currentPassword:initialPassword,newPassword:nextPassword})}));
    assert.equal(changed.status,200);
    const refreshedCookie=String(changed.headers.get("set-cookie")||"").match(/nm_session=([^;]+)/)?.[1];
    assert.ok(refreshedCookie);
    const session=await middleware(new NextRequest("http://localhost:3000/api/network-scan",{method:"POST",headers:{cookie:"nm_session="+refreshedCookie}}));
    assert.equal(session.headers.get("x-middleware-next"),"1");
    assert.equal(session.headers.get("x-middleware-request-x-network-monitor-role"),"operator");
    const oldLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:initialPassword})}));
    assert.equal(oldLogin.status,401);
    const failedAudit=await all<any>("SELECT action,details_json FROM admin_audit_log WHERE action='admin_login_failed' AND resource_id=? ORDER BY id DESC LIMIT 1",[username]);
    assert.equal(failedAudit[0]?.action,"admin_login_failed");
    assert.match(String(failedAudit[0]?.details_json||""),/invalid_password/);
    const newLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:nextPassword})}));
    assert.equal(newLogin.status,200);
    const loggedOut=await logout(new Request("http://localhost/api/auth/logout",{method:"POST",headers:{"x-network-monitor-user":username}}));
    assert.equal(loggedOut.status,200);
    const logoutAudit=await all<any>("SELECT action FROM admin_audit_log WHERE action='admin_logout' AND actor=? ORDER BY id DESC LIMIT 1",[username]);
    assert.equal(logoutAudit[0]?.action,"admin_logout");
  }finally{
    if(userId){
      await run("DELETE FROM admin_audit_log WHERE (resource_type='admin_user' AND resource_id=?) OR (resource_type='admin_session' AND resource_id IN (?,?)) OR (action='admin_logout' AND actor=?)",[String(userId),String(userId),username,username]);
      await run("DELETE FROM admin_users WHERE id=?",[userId]);
    }
    delete process.env.ADMIN_SESSION_SECRET;
  }
});
