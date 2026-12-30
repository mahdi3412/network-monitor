import test from "node:test";
import assert from "node:assert/strict";
import { all,initDb,run } from "../lib/db";
import { POST as createUser } from "../app/api/admin-users/route";
import { POST as login } from "../app/api/auth/login/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { POST as changePassword } from "../app/api/auth/change-password/route";
import { PATCH as updateUser } from "../app/api/admin-users/[id]/route";
import { POST as resetPassword } from "../app/api/admin-users/[id]/reset-password/route";
import { middleware } from "../middleware";
import { NextRequest } from "next/server.js";

test("database user can be created, sign in, receive a role session and change password",async()=>{
  await initDb();
  process.env.ADMIN_SESSION_SECRET="ci-admin-session-secret-with-at-least-32-characters";
  process.env.ADMIN_USERNAME="bootstrap-ci-admin";process.env.ADMIN_PASSWORD="bootstrap-ci-password-that-is-long-enough";
  process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
  const originalFetch=globalThis.fetch;let sessionVersion=0;
  globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
    const command=JSON.parse(String(init?.body||"[]"));
    if(command[0]==="GET")return new Response(JSON.stringify({result:sessionVersion}),{status:200});
    if(command[0]==="EVAL")return new Response(JSON.stringify({result:[1,60]}),{status:200});
    if(command[0]==="INCR")return new Response(JSON.stringify({result:++sessionVersion}),{status:200});
    return new Response(JSON.stringify({result:"OK"}),{status:200});
  }) as typeof fetch;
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
    const staleBeforeChange=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+cookie}}));
    assert.equal(staleBeforeChange.status,401,"password change must revoke previous sessions");
    const refreshedCookie=String(changed.headers.get("set-cookie")||"").match(/nm_session=([^;]+)/)?.[1];
    assert.ok(refreshedCookie);
    const session=await middleware(new NextRequest("http://localhost:3000/api/network-scan",{method:"POST",headers:{cookie:"nm_session="+refreshedCookie}}));
    assert.equal(session.headers.get("x-middleware-next"),"1");
    assert.equal(sessionVersion,1,"self-service password change must advance session version");
    const roleChanged=await updateUser(new Request("http://localhost/api/admin-users/"+userId,{method:"PATCH",headers:{"Content-Type":"application/json","x-network-monitor-user":"bootstrap-admin"},body:JSON.stringify({role:"viewer"})}),{params:Promise.resolve({id:String(userId)})});
    assert.equal(roleChanged.status,200);
    const revoked=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+refreshedCookie}}));
    assert.equal(revoked.status,401,"role changes must revoke existing sessions");
    const afterRoleLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:nextPassword})}));
    assert.equal(afterRoleLogin.status,200);
    const roleCookie=String(afterRoleLogin.headers.get("set-cookie")||"").match(/nm_session=([^;]+)/)?.[1];
    assert.ok(roleCookie);
    const reset=await resetPassword(new Request("http://localhost/api/admin-users/"+userId+"/reset-password",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":"bootstrap-admin"},body:JSON.stringify({password:"reset-password-ci-2026-is-long-enough"})}),{params:Promise.resolve({id:String(userId)})});
    assert.equal(reset.status,200);
    const resetRevoked=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+roleCookie}}));
    assert.equal(resetRevoked.status,401,"password reset must revoke all existing sessions");
    assert.equal(session.headers.get("x-middleware-request-x-network-monitor-role"),"operator");
    const oldLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:initialPassword})}));
    assert.equal(oldLogin.status,401);
    const failedAudit=await all<any>("SELECT action,details_json FROM admin_audit_log WHERE action='admin_login_failed' AND resource_id=? ORDER BY id DESC LIMIT 1",[username]);
    assert.equal(failedAudit[0]?.action,"admin_login_failed");
    assert.match(String(failedAudit[0]?.details_json||""),/invalid_password/);
    const newLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:"reset-password-ci-2026-is-long-enough"})}));
    assert.equal(newLogin.status,200);
    const newLoginCookie=String(newLogin.headers.get("set-cookie")||"").match(/nm_session=([^;]+)/)?.[1];
    assert.ok(newLoginCookie);
    const loggedOut=await logout(new Request("http://localhost/api/auth/logout",{method:"POST",headers:{"x-network-monitor-user":username}}));
    assert.equal(loggedOut.status,200);
    const logoutRevoked=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+newLoginCookie}}));
    assert.equal(logoutRevoked.status,401,"logout must revoke all sessions for the account");
    const logoutAudit=await all<any>("SELECT action FROM admin_audit_log WHERE action='admin_logout' AND actor=? ORDER BY id DESC LIMIT 1",[username]);
    assert.equal(logoutAudit[0]?.action,"admin_logout");
  }finally{
    if(userId){
      await run("DELETE FROM admin_audit_log WHERE (resource_type='admin_user' AND resource_id=?) OR (resource_type='admin_session' AND resource_id IN (?,?)) OR (action='admin_logout' AND actor=?)",[String(userId),String(userId),username,username]);
      await run("DELETE FROM admin_users WHERE id=?",[userId]);
    }
    delete process.env.ADMIN_SESSION_SECRET;delete process.env.ADMIN_USERNAME;delete process.env.ADMIN_PASSWORD;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;globalThis.fetch=originalFetch;
  }
});
