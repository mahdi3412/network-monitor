import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {all,initDb,run} from "../lib/db";
import {hashAdminPassword} from "../lib/admin-users";
import {consumeRecoveryCode,createRecoveryCodes,decryptMfaSecret,encryptMfaSecret,generateMfaSecret,verifyTotpCode} from "../lib/admin-mfa";
import {POST as login} from "../app/api/auth/login/route";
import {POST as verifyMfa} from "../app/api/auth/mfa/verify/route";
import {GET as getMfa,POST as setupMfa,PATCH as updateMfa} from "../app/api/auth/mfa/route";

function base32Decode(value:string){const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";let bits=0,buffer=0;const out:number[]=[];for(const ch of value){buffer=(buffer<<5)|alphabet.indexOf(ch);bits+=5;if(bits>=8){out.push((buffer>>>(bits-8))&255);bits-=8;}}return Buffer.from(out);}
function totp(secret:string,time=Date.now()){
 const counter=BigInt(Math.floor(time/30000)),message=Buffer.alloc(8);message.writeBigUInt64BE(counter);
 const digest=createHmac("sha1",base32Decode(secret)).update(message).digest(),offset=digest[digest.length-1]&15;
 const value=((digest[offset]&127)<<24)|(digest[offset+1]<<16)|(digest[offset+2]<<8)|digest[offset+3];
 return String(value%1000000).padStart(6,"0");
}
function cookie(response:Response,name:string){return String(response.headers.get("set-cookie")||"").match(new RegExp(name+"=([^;]+)"))?.[1]||"";}

test("TOTP follows RFC 6238, encrypts secrets and consumes recovery codes once",()=>{
 process.env.ADMIN_MFA_ENCRYPTION_KEY="a".repeat(64);
 const secret="GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
 assert.equal(verifyTotpCode(secret,"287082",59000),true);
 assert.equal(verifyTotpCode(secret,"000000",59000),false);
 const generated=generateMfaSecret();assert.equal(generated.length,32);
 assert.equal(decryptMfaSecret(encryptMfaSecret(generated)),generated);
 const recovery=createRecoveryCodes();assert.equal(recovery.codes.length,10);
 const remaining=consumeRecoveryCode(JSON.stringify(recovery.hashes),recovery.codes[0]);
 assert.ok(remaining);assert.equal(JSON.parse(remaining).length,9);
 assert.equal(consumeRecoveryCode(remaining,recovery.codes[0]),null);
 delete process.env.ADMIN_MFA_ENCRYPTION_KEY;
});

test("database account can enroll TOTP, complete MFA login and use a one-time recovery code",async()=>{
 await initDb();
 const migrations=await all<any>("SELECT version,COUNT(*) AS count FROM schema_migrations WHERE version IN ('20261230_001_admin_audit_log','20261230_002_canonical_asset_registry','20261230_003_asset_merge_lifecycle','20261230_004_database_admin_users','20261230_005_admin_totp_mfa','20261230_006_legacy_compatibility_columns') GROUP BY version");
 assert.deepEqual(migrations.map(x=>x.version).sort(),["20261230_001_admin_audit_log","20261230_002_canonical_asset_registry","20261230_003_asset_merge_lifecycle","20261230_004_database_admin_users","20261230_005_admin_totp_mfa","20261230_006_legacy_compatibility_columns"].sort());
 const username="mfa-ci-"+Date.now(),password="mfa-ci-strong-password-2026";
 process.env.ADMIN_SESSION_SECRET="ci-mfa-session-secret-at-least-32-characters";
 process.env.ADMIN_MFA_ENCRYPTION_KEY="b".repeat(64);
 process.env.TRUST_PROXY_HEADERS="true";
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const originalFetch=globalThis.fetch;let sessionVersion=0;const challengeKeys=new Set<string>();
 globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  const command=JSON.parse(String(init?.body||"[]"));
  if(command[0]==="GET")return new Response(JSON.stringify({result:sessionVersion}),{status:200});
  if(command[0]==="INCR")return new Response(JSON.stringify({result:++sessionVersion}),{status:200});
  if(command[0]==="SET"){challengeKeys.add(String(command[1]));return new Response(JSON.stringify({result:"OK"}),{status:200});}
  if(command[0]==="EVAL"&&command.length===4){const key=String(command[3]);const used=challengeKeys.has(key);challengeKeys.delete(key);return new Response(JSON.stringify({result:used?"1":null}),{status:200});}
  if(command[0]==="EVAL")return new Response(JSON.stringify({result:[1,60]}),{status:200});
  return new Response(JSON.stringify({result:"OK"}),{status:200});
 }) as typeof fetch;
 let userId=0;
 try{
  await run("INSERT INTO admin_users(username,display_name,password_hash,role,is_active,must_change_password,created_at,updated_at) VALUES(?,?,?,?,1,0,?,?)",[username,"MFA CI",hashAdminPassword(password),"viewer",new Date().toISOString(),new Date().toISOString()]);
  const user=await all<any>("SELECT id FROM admin_users WHERE username=?",[username]);userId=Number(user[0].id);
  const status=await getMfa(new Request("http://localhost/api/auth/mfa",{headers:{"x-network-monitor-user":username}}));
  assert.equal((await status.json()).enabled,false);
  const setup=await setupMfa(new Request("http://localhost/api/auth/mfa",{method:"POST",headers:{"Content-Type":"application/json","x-network-monitor-user":username},body:JSON.stringify({password})}));
  assert.equal(setup.status,200);const setupData=await setup.json() as any;
  assert.ok(setupData.otpauthUri.startsWith("otpauth://totp/"));
  const enable=await updateMfa(new Request("http://localhost/api/auth/mfa",{method:"PATCH",headers:{"Content-Type":"application/json","x-network-monitor-user":username},body:JSON.stringify({action:"enable",code:totp(setupData.secret)})}));
  assert.equal(enable.status,200);const recovery=(await enable.json() as any).recoveryCodes as string[];
  assert.equal(recovery.length,10);assert.equal(sessionVersion,1);
  const firstLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})}));
  assert.equal(firstLogin.status,200);assert.equal((await firstLogin.json() as any).mfaRequired,true);
  const challenge=cookie(firstLogin,"nm_mfa_challenge");assert.ok(challenge);
  const verified=await verifyMfa(new Request("http://localhost/api/auth/mfa/verify",{method:"POST",headers:{"Content-Type":"application/json",cookie:"nm_mfa_challenge="+challenge,"x-forwarded-for":"203.0.113.77"},body:JSON.stringify({code:totp(setupData.secret)})}));
  assert.equal(verified.status,200);assert.ok(cookie(verified,"nm_session"));
  const successAudit=await all<any>("SELECT source_ip FROM admin_audit_log WHERE actor=? AND action=? ORDER BY id DESC LIMIT 1",[username,"admin_login_success"]);
  assert.equal(successAudit[0]?.source_ip,"203.0.113.77");
  const challengeReplay=await verifyMfa(new Request("http://localhost/api/auth/mfa/verify",{method:"POST",headers:{"Content-Type":"application/json",cookie:"nm_mfa_challenge="+challenge},body:JSON.stringify({code:totp(setupData.secret)})}));
  assert.equal(challengeReplay.status,401,"MFA challenge tokens must be one-time");
  const secondLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})}));
  const secondChallenge=cookie(secondLogin,"nm_mfa_challenge");assert.ok(secondChallenge);
  const recoveryLogin=await verifyMfa(new Request("http://localhost/api/auth/mfa/verify",{method:"POST",headers:{"Content-Type":"application/json",cookie:"nm_mfa_challenge="+secondChallenge},body:JSON.stringify({code:recovery[0]})}));
  assert.equal(recoveryLogin.status,200);
  const thirdLogin=await login(new Request("http://localhost/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password})}));
  const thirdChallenge=cookie(thirdLogin,"nm_mfa_challenge");
  const replay=await verifyMfa(new Request("http://localhost/api/auth/mfa/verify",{method:"POST",headers:{"Content-Type":"application/json",cookie:"nm_mfa_challenge="+thirdChallenge},body:JSON.stringify({code:recovery[0]})}));
  assert.equal(replay.status,401,"recovery codes must not be reusable");
  const disabled=await updateMfa(new Request("http://localhost/api/auth/mfa",{method:"PATCH",headers:{"Content-Type":"application/json","x-network-monitor-user":username},body:JSON.stringify({action:"disable",password,code:totp(setupData.secret)})}));
  assert.equal(disabled.status,200);assert.equal(sessionVersion,2);
  const finalStatus=await getMfa(new Request("http://localhost/api/auth/mfa",{headers:{"x-network-monitor-user":username}}));
  assert.equal((await finalStatus.json()).enabled,false);
 }finally{
  if(userId){await run("DELETE FROM admin_audit_log WHERE actor=? OR resource_id=?",[username,String(userId)]);await run("DELETE FROM admin_users WHERE id=?",[userId]);}
  globalThis.fetch=originalFetch;delete process.env.ADMIN_SESSION_SECRET;delete process.env.ADMIN_MFA_ENCRYPTION_KEY;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;delete process.env.TRUST_PROXY_HEADERS;
 }
});
