import { NextResponse } from "next/server";
export const runtime="nodejs";
export async function POST(){
  const response=NextResponse.json({ok:true},{headers:{"Cache-Control":"no-store"}});
  response.cookies.set("nm_session","",{httpOnly:true,secure:process.env.NODE_ENV==="production"||process.env.REQUIRE_HTTPS==="true",sameSite:"lax",path:"/",maxAge:0});
  return response;
}
