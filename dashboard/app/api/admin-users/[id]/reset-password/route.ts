import { NextResponse } from "next/server.js";
import { all,initDb,run } from "../../../../../lib/db";
import { hashAdminPassword,revokeAdminSessions } from "../../../../../lib/admin-users";
import { recordAdminAudit } from "../../../../../lib/admin-audit";

export const runtime="nodejs";
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  try{
    await initDb();const {id:rawId}=await params;const id=Number(rawId);
    if(!Number.isSafeInteger(id)||id<=0)return NextResponse.json({error:"شناسه کاربر معتبر نیست."},{status:400});
    const rows=await all<any>("SELECT username FROM admin_users WHERE id=?",[id]);
    if(!rows.length)return NextResponse.json({error:"کاربر پیدا نشد."},{status:404});
    const body=await request.json();const password=String(body?.password||"");
    if(password.length<14||password.length>256)return NextResponse.json({error:"رمز عبور باید حداقل ۱۴ نویسه داشته باشد."},{status:400});
    try{await revokeAdminSessions(rows[0].username);}catch(error){console.error("admin session revocation unavailable",error);return NextResponse.json({error:"سرویس ابطال نشست در دسترس نیست؛ رمز بازنشانی نشد."},{status:503,headers:{"Cache-Control":"no-store"}});}
    await run("UPDATE admin_users SET password_hash=?,must_change_password=1,updated_at=? WHERE id=?",[hashAdminPassword(password),new Date().toISOString(),id]);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"admin_user_password_reset",resourceType:"admin_user",resourceId:String(id),details:{username:rows[0].username}});
    return NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
  }catch(error){console.error("admin user password reset failed",error);return NextResponse.json({error:"بازنشانی رمز عبور ناموفق بود."},{status:500});}
}
