import { NextResponse } from "next/server.js";
import { all,initDb,run } from "../../../../lib/db";
import { createAdminSessionToken,verifyAdminPassword,type AdminRole } from "../../../../lib/admin-users";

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
    const rows=await all<any>("SELECT id,username,display_name,password_hash,role,is_active,must_change_password FROM admin_users WHERE username=? COLLATE NOCASE LIMIT 1",[username]);
    const user=rows[0];
    if(!user||!user.is_active||!verifyAdminPassword(password,String(user.password_hash||"")))return NextResponse.json({error:"نام کاربری یا رمز عبور صحیح نیست."},{status:401});
    const role=user.role as AdminRole;
    const token=createAdminSessionToken({username:user.username,role,secret,mustChangePassword:Boolean(user.must_change_password)});
    const secure=process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true";
    const response=NextResponse.json({ok:true,user:{username:user.username,displayName:user.display_name,role,mustChangePassword:Boolean(user.must_change_password)}},{headers:{"Cache-Control":"no-store"}});
    response.cookies.set("nm_session",token,{httpOnly:true,secure,sameSite:"lax",path:"/",maxAge:60*60});
    await run("UPDATE admin_users SET last_login_at=?,updated_at=updated_at WHERE id=?",[new Date().toISOString(),user.id]);
    return response;
  }catch(error){
    console.error("admin login failed",error);
    return NextResponse.json({error:"ورود ناموفق بود."},{status:500,headers:{"Cache-Control":"no-store"}});
  }
}
