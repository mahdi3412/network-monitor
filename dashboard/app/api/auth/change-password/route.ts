import { NextResponse } from "next/server.js";
import { all,initDb,run } from "../../../../lib/db";
import { createAdminSessionToken,hashAdminPassword,verifyAdminPassword,getAdminSessionVersion,revokeAdminSessions,type AdminRole } from "../../../../lib/admin-users";
import { recordAdminAudit } from "../../../../lib/admin-audit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
function sourceIp(request:Request){return process.env.TRUST_PROXY_HEADERS==="true"?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,80)||null:null;}
export async function POST(request:Request){
  try{
    await initDb();
    const username=request.headers.get("x-network-monitor-user")||"";
    if(!username)return NextResponse.json({error:"نشست معتبر نیست."},{status:401});
    const body=await request.json();const current=String(body?.currentPassword||"");const next=String(body?.newPassword||"");
    if(next.length<14||next.length>256)return NextResponse.json({error:"رمز جدید باید حداقل ۱۴ نویسه داشته باشد."},{status:400});
    const rows=await all<any>("SELECT id,password_hash,role FROM admin_users WHERE username=? COLLATE NOCASE AND is_active=1",[username]);
    const user=rows[0];if(!user||!verifyAdminPassword(current,String(user.password_hash||"")))return NextResponse.json({error:"رمز فعلی صحیح نیست."},{status:401});
    if(current===next)return NextResponse.json({error:"رمز جدید باید با رمز فعلی متفاوت باشد."},{status:400});
    let sessionVersion:number;
    try{await revokeAdminSessions(username);sessionVersion=await getAdminSessionVersion(username);}catch(error){console.error("admin session revocation unavailable",error);return NextResponse.json({error:"سرویس ابطال نشست در دسترس نیست؛ رمز تغییر نکرد."},{status:503,headers:{"Cache-Control":"no-store"}});}
    await run("UPDATE admin_users SET password_hash=?,must_change_password=0,updated_at=? WHERE id=?",[hashAdminPassword(next),new Date().toISOString(),user.id]);
    await recordAdminAudit({actor:username,action:"admin_user_password_change",resourceType:"admin_user",resourceId:String(user.id),details:{selfService:true},sourceIp:sourceIp(request)});
    const secret=process.env.ADMIN_SESSION_SECRET||"";
    if(secret.length<32)return NextResponse.json({error:"ADMIN_SESSION_SECRET پیکربندی نشده است."},{status:503});
    const token=createAdminSessionToken({username,role:user.role as AdminRole,secret,sessionVersion,mustChangePassword:false});
    const response=NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
    response.cookies.set("nm_session",token,{httpOnly:true,secure:process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true",sameSite:"lax",path:"/",maxAge:60*60});
    return response;
  }catch(error){console.error("admin password change failed",error);return NextResponse.json({error:"تغییر رمز عبور ناموفق بود."},{status:500});}
}
