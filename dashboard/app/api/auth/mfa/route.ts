import {NextResponse} from "next/server.js";
import {all,initDb,run} from "../../../../../lib/db";
import {verifyAdminPassword,revokeAdminSessions} from "../../../../../lib/admin-users";
import {createRecoveryCodes,decryptMfaSecret,encryptMfaSecret,generateMfaSecret,verifyTotpCode,consumeRecoveryCode} from "../../../../../lib/admin-mfa";
import {recordAdminAudit} from "../../../../../lib/admin-audit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
function actor(request:Request){return request.headers.get("x-network-monitor-user")||"";}
export async function GET(request:Request){
 try{await initDb();const username=actor(request);if(!username)return json({error:"نشست معتبر نیست."},401);
  const rows=await all<any>("SELECT mfa_enabled FROM admin_users WHERE username=? COLLATE NOCASE AND is_active=1",[username]);
  if(!rows[0])return json({error:"کاربر پیدا نشد."},404);
  return json({enabled:Boolean(rows[0].mfa_enabled)});
 }catch(error){console.error("MFA status failed",error);return json({error:"وضعیت MFA قابل دریافت نیست."},500);}
}
export async function POST(request:Request){
 try{await initDb();const username=actor(request);if(!username)return json({error:"نشست معتبر نیست."},401);
  const body=await request.json();const password=String(body?.password||"");
  const rows=await all<any>("SELECT id,password_hash,mfa_enabled FROM admin_users WHERE username=? COLLATE NOCASE AND is_active=1",[username]);
  const user=rows[0];if(!user||!verifyAdminPassword(password,String(user.password_hash||"")))return json({error:"رمز عبور صحیح نیست."},401);
  if(user.mfa_enabled)return json({error:"احراز هویت دومرحله‌ای از قبل فعال است."},409);
  const secret=generateMfaSecret();
  await run("UPDATE admin_users SET mfa_pending_secret_encrypted=?,updated_at=? WHERE id=?",[encryptMfaSecret(secret),new Date().toISOString(),user.id]);
  const label=encodeURIComponent("Network Monitor:"+username);
  const uri="otpauth://totp/"+label+"?secret="+secret+"&issuer=Network%20Monitor&algorithm=SHA1&digits=6&period=30";
  return json({secret,otpauthUri:uri});
 }catch(error){console.error("MFA setup failed",error);return json({error:"آماده‌سازی MFA ناموفق بود؛ کلید رمزنگاری را بررسی کنید."},503);}
}
export async function PATCH(request:Request){
 try{await initDb();const username=actor(request);if(!username)return json({error:"نشست معتبر نیست."},401);
  const body=await request.json();const action=String(body?.action||"");const code=String(body?.code||"").trim();const password=String(body?.password||"");
  const rows=await all<any>("SELECT id,password_hash,mfa_enabled,mfa_secret_encrypted,mfa_pending_secret_encrypted,mfa_recovery_codes_hash FROM admin_users WHERE username=? COLLATE NOCASE AND is_active=1",[username]);
  const user=rows[0];if(!user)return json({error:"کاربر پیدا نشد."},404);
  if(action==="enable"){
   if(user.mfa_enabled)return json({error:"MFA از قبل فعال است."},409);
   if(!user.mfa_pending_secret_encrypted)return json({error:"ابتدا راه‌اندازی MFA را انجام دهید."},409);
   const secret=decryptMfaSecret(user.mfa_pending_secret_encrypted);
   if(!verifyTotpCode(secret,code))return json({error:"کد برنامه احراز هویت معتبر نیست."},400);
   const recovery=createRecoveryCodes();
   try{await revokeAdminSessions(username);}catch(error){console.error("MFA session revocation unavailable",error);return json({error:"سرویس ابطال نشست در دسترس نیست؛ MFA فعال نشد."},503);}
   await run("UPDATE admin_users SET mfa_enabled=1,mfa_secret_encrypted=mfa_pending_secret_encrypted,mfa_pending_secret_encrypted=NULL,mfa_recovery_codes_hash=?,updated_at=? WHERE id=?",[JSON.stringify(recovery.hashes),new Date().toISOString(),user.id]);
   await recordAdminAudit({actor:username,action:"admin_mfa_enabled",resourceType:"admin_user",resourceId:String(user.id),details:{recoveryCodesIssued:recovery.codes.length}});
   return json({ok:true,recoveryCodes:recovery.codes});
  }
  if(action==="disable"){
   if(!user.mfa_enabled||!user.mfa_secret_encrypted)return json({error:"MFA فعال نیست."},409);
   if(!verifyAdminPassword(password,String(user.password_hash||"")))return json({error:"رمز عبور صحیح نیست."},401);
   const secret=decryptMfaSecret(user.mfa_secret_encrypted);
   let recoveryHashes=String(user.mfa_recovery_codes_hash||"[]");
   if(!verifyTotpCode(secret,code)){
    const consumed=consumeRecoveryCode(recoveryHashes,code);if(!consumed)return json({error:"کد احراز هویت یا بازیابی معتبر نیست."},401);recoveryHashes=consumed;
   }
   try{await revokeAdminSessions(username);}catch(error){console.error("MFA session revocation unavailable",error);return json({error:"سرویس ابطال نشست در دسترس نیست؛ MFA غیرفعال نشد."},503);}
   await run("UPDATE admin_users SET mfa_enabled=0,mfa_secret_encrypted=NULL,mfa_pending_secret_encrypted=NULL,mfa_recovery_codes_hash=NULL,updated_at=? WHERE id=?",[new Date().toISOString(),user.id]);
   await recordAdminAudit({actor:username,action:"admin_mfa_disabled",resourceType:"admin_user",resourceId:String(user.id),details:{usedRecoveryCode:!verifyTotpCode(secret,code)}});
   return json({ok:true});
  }
  return json({error:"عملیات MFA پشتیبانی نمی‌شود."},400);
 }catch(error){console.error("MFA update failed",error);return json({error:"تغییر وضعیت MFA ناموفق بود."},500);}
}
