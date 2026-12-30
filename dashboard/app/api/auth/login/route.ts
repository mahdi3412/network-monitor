import { NextResponse } from "next/server.js";
import { all,initDb,run } from "../../../../lib/db";
import { createAdminSessionToken,verifyAdminPassword,getAdminSessionVersion,type AdminRole } from "../../../../lib/admin-users";
import { recordAdminAudit } from "../../../../lib/admin-audit";
import { createMfaChallengeToken,storeMfaChallenge } from "../../../../lib/admin-mfa";

function sourceIp(request:Request){return process.env.TRUST_PROXY_HEADERS==="true"?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,80)||null:null;}

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;

export async function POST(request:Request){
  try{
    await initDb();
    const secret=process.env.ADMIN_SESSION_SECRET||"";
    if(secret.length<32)return NextResponse.json({error:"ADMIN_SESSION_SECRET باید حداقل ۳۲ نویسه تصادفی باشد."},{status:503});
    const body=await request.json();
    const username=String(body?.username||"").trim();
    const password=String(body?.password||"");
    if(!username||username.length>128||password.length>1024)return NextResponse.json({error:"نام کاربری یا رمز عبور نامعتبر است."},{status:400});
    const rows=await all<any>("SELECT id,username,display_name,password_hash,role,is_active,must_change_password,mfa_enabled,mfa_secret_encrypted FROM admin_users WHERE username=? COLLATE NOCASE LIMIT 1",[username]);
    const user=rows[0];
    if(!user||!user.is_active||!verifyAdminPassword(password,String(user.password_hash||""))){
      await recordAdminAudit({actor:"anonymous",action:"admin_login_failed",resourceType:"admin_session",resourceId:username||null,details:{reason:!user?"unknown_user":!user.is_active?"inactive_user":"invalid_password"},sourceIp:sourceIp(request)});
      return NextResponse.json({error:"نام کاربری یا رمز عبور صحیح نیست."},{status:401});
    }
    const role=user.role as AdminRole;
    if(user.mfa_enabled){
      if(!user.mfa_secret_encrypted)return NextResponse.json({error:"تنظیم MFA این حساب ناقص است؛ با مدیر سامانه تماس بگیرید."},{status:503,headers:{"Cache-Control":"no-store"}});
      const challenge=createMfaChallengeToken(user.username,secret);
      try{await storeMfaChallenge(challenge);}catch(error){console.error("MFA challenge store unavailable",error);return NextResponse.json({error:"سرویس تأیید دومرحله‌ای در دسترس نیست."},{status:503,headers:{"Cache-Control":"no-store"}});}
      const response=NextResponse.json({ok:true,mfaRequired:true,user:{username:user.username,displayName:user.display_name,role}},{headers:{"Cache-Control":"no-store"}});
      response.cookies.set("nm_mfa_challenge",challenge,{httpOnly:true,secure:process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true",sameSite:"strict",path:"/",maxAge:300});
      await recordAdminAudit({actor:user.username,action:"admin_mfa_challenge_issued",resourceType:"admin_session",resourceId:String(user.id),details:{role},sourceIp:sourceIp(request)});
      return response;
    }
    let sessionVersion:number;
    try{sessionVersion=await getAdminSessionVersion(user.username);}catch(error){console.error("admin session service unavailable",error);return NextResponse.json({error:"سرویس مدیریت نشست در دسترس نیست؛ تنظیمات Redis را بررسی کنید."},{status:503,headers:{"Cache-Control":"no-store"}});}
    const token=createAdminSessionToken({username:user.username,role,secret,sessionVersion,mustChangePassword:Boolean(user.must_change_password)});
    const secure=process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true";
    const response=NextResponse.json({ok:true,user:{username:user.username,displayName:user.display_name,role,mustChangePassword:Boolean(user.must_change_password)}},{headers:{"Cache-Control":"no-store"}});
    response.cookies.set("nm_session",token,{httpOnly:true,secure,sameSite:"lax",path:"/",maxAge:60*60});
    await run("UPDATE admin_users SET last_login_at=?,updated_at=updated_at WHERE id=?",[new Date().toISOString(),user.id]);
    await recordAdminAudit({actor:user.username,action:"admin_login_success",resourceType:"admin_session",resourceId:String(user.id),details:{role},sourceIp:sourceIp(request)});
    return response;
  }catch(error){
    console.error("admin login failed",error);
    return NextResponse.json({error:"ورود ناموفق بود."},{status:500,headers:{"Cache-Control":"no-store"}});
  }
}
