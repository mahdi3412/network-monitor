import {NextResponse} from "next/server.js";
import {all,initDb,run,withTransaction} from "../../../../../lib/db";
import {createAdminSessionToken,getAdminSessionVersion,type AdminRole} from "../../../../../lib/admin-users";
import {consumeMfaChallenge,consumeRecoveryCode,decryptMfaSecret,verifyMfaChallengeToken,verifyTotpCode} from "../../../../../lib/admin-mfa";
import {recordAdminAudit} from "../../../../../lib/admin-audit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
function cookie(request:Request,name:string){for(const part of (request.headers.get("cookie")||"").split(";")){const index=part.indexOf("=");if(index>=0&&part.slice(0,index).trim()===name)return part.slice(index+1).trim();}return "";}
function sourceIp(request:Request){return process.env.TRUST_PROXY_HEADERS==="true"?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,80)||null:null;}
export async function POST(request:Request){
 try{
  await initDb();const secret=process.env.ADMIN_SESSION_SECRET||"";if(secret.length<32)return NextResponse.json({error:"سرویس نشست پیکربندی نشده است."},{status:503});
  const challengeToken=cookie(request,"nm_mfa_challenge");
  const challenge=verifyMfaChallengeToken(challengeToken,secret);if(!challenge)return NextResponse.json({error:"درخواست MFA منقضی یا نامعتبر است؛ دوباره وارد شوید."},{status:401,headers:{"Cache-Control":"no-store"}});
  let challengeConsumed=false;try{challengeConsumed=await consumeMfaChallenge(challengeToken);}catch{return NextResponse.json({error:"سرویس تأیید دومرحله‌ای در دسترس نیست."},{status:503,headers:{"Cache-Control":"no-store"}});}
  if(!challengeConsumed)return NextResponse.json({error:"درخواست MFA قبلاً استفاده شده یا منقضی است؛ دوباره وارد شوید."},{status:401,headers:{"Cache-Control":"no-store"}});
  const body=await request.json();const code=String(body?.code||"").trim();
  const rows=await all<any>("SELECT id,username,role,is_active,must_change_password,mfa_enabled,mfa_secret_encrypted,mfa_recovery_codes_hash FROM admin_users WHERE username=? COLLATE NOCASE LIMIT 1",[challenge]);
  const user=rows[0];if(!user||!user.is_active||!user.mfa_enabled||!user.mfa_secret_encrypted)return NextResponse.json({error:"حساب یا تنظیمات MFA معتبر نیست."},{status:401});
  const mfaSecret=decryptMfaSecret(user.mfa_secret_encrypted);
  let usedRecoveryCode=false;
  if(!verifyTotpCode(mfaSecret,code)){
   const current=String(user.mfa_recovery_codes_hash||"[]");const remaining=consumeRecoveryCode(current,code);
   if(!remaining){await recordAdminAudit({actor:user.username,action:"admin_mfa_failed",resourceType:"admin_session",resourceId:String(user.id),details:{reason:"invalid_totp_or_recovery_code"},sourceIp:sourceIp(request)});return NextResponse.json({error:"کد یک‌بارمصرف یا بازیابی معتبر نیست."},{status:401,headers:{"Cache-Control":"no-store"}});}
   const consumed=await withTransaction(async tx=>{
    const latest=await tx.all<any>("SELECT mfa_recovery_codes_hash FROM admin_users WHERE id=?",[user.id]);
    if(String(latest[0]?.mfa_recovery_codes_hash||"[]")!==current)return false;
    await tx.run("UPDATE admin_users SET mfa_recovery_codes_hash=?,updated_at=? WHERE id=?",[remaining,new Date().toISOString(),user.id]);
    return true;
   });
   if(!consumed){await recordAdminAudit({actor:user.username,action:"admin_mfa_failed",resourceType:"admin_session",resourceId:String(user.id),details:{reason:"recovery_code_replay"},sourceIp:sourceIp(request)});return NextResponse.json({error:"کد بازیابی قبلاً مصرف شده است."},{status:409});}
   usedRecoveryCode=true;
  }
  let sessionVersion:number;try{sessionVersion=await getAdminSessionVersion(user.username);}catch{return NextResponse.json({error:"سرویس نشست در دسترس نیست."},{status:503,headers:{"Cache-Control":"no-store"}});}
  const token=createAdminSessionToken({username:user.username,role:user.role as AdminRole,secret,sessionVersion,mustChangePassword:Boolean(user.must_change_password)});
  const response=NextResponse.json({ok:true,user:{username:user.username,role:user.role,mustChangePassword:Boolean(user.must_change_password)}},{headers:{"Cache-Control":"no-store"}});
  const secure=process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true";
  response.cookies.set("nm_session",token,{httpOnly:true,secure,sameSite:"lax",path:"/",maxAge:60*60});
  response.cookies.set("nm_mfa_challenge","",{httpOnly:true,secure,sameSite:"strict",path:"/",maxAge:0});
  await run("UPDATE admin_users SET last_login_at=?,updated_at=updated_at WHERE id=?",[new Date().toISOString(),user.id]);
  await recordAdminAudit({actor:user.username,action:"admin_login_success",resourceType:"admin_session",resourceId:String(user.id),details:{role:user.role,mfa:true,usedRecoveryCode},sourceIp:sourceIp(request)});
  return response;
 }catch(error){console.error("MFA verification failed",error);return NextResponse.json({error:"تأیید MFA ناموفق بود."},{status:500,headers:{"Cache-Control":"no-store"});}
}
