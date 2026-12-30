import { NextResponse } from "next/server.js";
import { all,initDb,run } from "../../../lib/db";
import { hashAdminPassword,type AdminRole } from "../../../lib/admin-users";
import { recordAdminAudit } from "../../../lib/admin-audit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
const roles=new Set<AdminRole>(["admin","operator","viewer"]);
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});

export async function GET(request:Request){
  await initDb();
  const users=await all<any>("SELECT id,username,display_name,role,is_active,must_change_password,created_at,updated_at,last_login_at FROM admin_users ORDER BY username COLLATE NOCASE");
  await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"admin_user_list_viewed",resourceType:"admin_user_collection",details:{resultCount:users.length},sourceIp:request.headers.get("x-real-ip")});
  return json({users});
}

export async function POST(request:Request){
  try{
    await initDb();
    if((process.env.ADMIN_SESSION_SECRET||"").length<32)return json({error:"ابتدا ADMIN_SESSION_SECRET با حداقل ۳۲ نویسه را در محیط سرور تنظیم کنید."},503);
    const body=await request.json();
    const username=String(body?.username||"").trim();
    const displayName=String(body?.displayName||username).trim();
    const password=String(body?.password||"");
    const role=String(body?.role||"viewer") as AdminRole;
    if(!/^[a-zA-Z0-9._-]{3,64}$/.test(username))return json({error:"نام کاربری باید ۳ تا ۶۴ نویسه و شامل حروف انگلیسی، عدد، نقطه، خط تیره یا زیرخط باشد."},400);
    if(!displayName||displayName.length>120)return json({error:"نام نمایشی نامعتبر است."},400);
    if(password.length<14||password.length>256)return json({error:"رمز عبور باید حداقل ۱۴ نویسه داشته باشد."},400);
    if(!roles.has(role))return json({error:"نقش انتخاب‌شده معتبر نیست."},400);
    const now=new Date().toISOString();
    const id=await (async()=>{
      await run("INSERT INTO admin_users(username,display_name,password_hash,role,is_active,must_change_password,created_at,updated_at) VALUES(?,?,?,?,1,1,?,?)",[username,displayName,hashAdminPassword(password),role,now,now]);
      const rows=await all<any>("SELECT id FROM admin_users WHERE username=? COLLATE NOCASE",[username]);
      return Number(rows[0]?.id||0);
    })();
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"admin_user_create",resourceType:"admin_user",resourceId:String(id),details:{username,role}});
    return json({ok:true,id},201);
  }catch(error:any){
    if(String(error?.message||"").toLowerCase().includes("unique"))return json({error:"این نام کاربری قبلاً ثبت شده است."},409);
    console.error("admin user create failed",error);
    return json({error:"ایجاد کاربر ناموفق بود."},500);
  }
}
