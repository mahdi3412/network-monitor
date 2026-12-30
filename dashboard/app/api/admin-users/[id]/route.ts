import { NextResponse } from "next/server.js";
import { all,initDb,run } from "../../../../lib/db";
import { recordAdminAudit } from "../../../../lib/admin-audit";
import { revokeAdminSessions } from "../../../../lib/admin-users";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
function sourceIp(request:Request){return process.env.TRUST_PROXY_HEADERS==="true"?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,80)||null:null;}

export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){
  try{
    await initDb();
    const {id:rawId}=await params;const id=Number(rawId);
    if(!Number.isSafeInteger(id)||id<=0)return json({error:"شناسه کاربر معتبر نیست."},400);
    const rows=await all<any>("SELECT id,username,display_name,role,is_active FROM admin_users WHERE id=?",[id]);
    const user=rows[0];if(!user)return json({error:"کاربر پیدا نشد."},404);
    const body=await request.json();
    const actor=request.headers.get("x-network-monitor-user")||"admin";
    const role=body?.role===undefined?user.role:String(body.role);
    const isActive=body?.isActive===undefined?Boolean(user.is_active):Boolean(body.isActive);
    const displayName=body?.displayName===undefined?user.display_name:String(body.displayName).trim();
    if(!["admin","operator","viewer"].includes(role))return json({error:"نقش معتبر نیست."},400);
    if(!displayName||displayName.length>120)return json({error:"نام نمایشی نامعتبر است."},400);
    if(user.username.toLowerCase()===actor.toLowerCase()&&(!isActive||role!=="admin"))return json({error:"نمی‌توانید حساب مدیر فعلی را غیرفعال یا تنزل نقش دهید."},409);
    const securityChanged=role!==user.role||isActive!==Boolean(user.is_active);
    if(securityChanged){try{await revokeAdminSessions(user.username);}catch(error){console.error("admin session revocation unavailable",error);return json({error:"سرویس ابطال نشست در دسترس نیست؛ تغییر امنیتی انجام نشد."},503);}}
    await run("UPDATE admin_users SET role=?,is_active=?,display_name=?,updated_at=? WHERE id=?",[role,isActive?1:0,displayName,new Date().toISOString(),id]);
    await recordAdminAudit({actor,action:"admin_user_update",resourceType:"admin_user",resourceId:String(id),details:{role,isActive,displayName},sourceIp:sourceIp(request)});
    return json({ok:true});
  }catch(error){console.error("admin user update failed",error);return json({error:"به‌روزرسانی کاربر ناموفق بود."},500);}
}
