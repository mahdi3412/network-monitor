import { NextResponse } from "next/server.js";
import { recordAdminAudit } from "../../../../lib/admin-audit";
import { revokeAdminSessions } from "../../../../lib/admin-users";
export const runtime="nodejs";
export async function POST(request:Request){
  const username=request.headers.get("x-network-monitor-user")||"anonymous";
  const sourceIp=process.env.TRUST_PROXY_HEADERS==="true"?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,80)||null:null;
  let revocationFailed=false;
  if(username!=="anonymous"){
    try{await revokeAdminSessions(username);}catch(error){revocationFailed=true;console.error("admin logout session revocation unavailable",error);}
    await recordAdminAudit({actor:username,action:"admin_logout",resourceType:"admin_session",details:{selfService:true,revocationFailed},sourceIp});
  }
  const response=NextResponse.json(revocationFailed?{error:"سرویس ابطال نشست در دسترس نیست؛ خروج محلی انجام شد اما ابطال سراسری تأیید نشد."}:{ok:true},{status:revocationFailed?503:200,headers:{"Cache-Control":"no-store"}});
  response.cookies.set("nm_session","",{httpOnly:true,secure:process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true",sameSite:"lax",path:"/",maxAge:0});
  return response;
}
