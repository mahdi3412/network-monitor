import { NextRequest, NextResponse } from "next/server.js";

const rateBuckets = new Map<string,{startedAt:number;count:number}>();
function rateLimit(request:NextRequest,limit:number,windowMs:number,bucket:string){
 const trustedProxy=process.env.TRUST_PROXY_HEADERS==="true";
 const forwarded=trustedProxy?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim():"";
 const ip=forwarded||(trustedProxy?(request.headers.get("x-real-ip")||"unknown"):"shared-direct-origin");
 const key=ip+"|"+bucket;
 const now=Date.now();
 let state=rateBuckets.get(key);
 if(!state||now-state.startedAt>=windowMs){state={startedAt:now,count:0};rateBuckets.set(key,state);}
 state.count++;
 if(rateBuckets.size>5000){for(const [k,v] of rateBuckets)if(now-v.startedAt>windowMs*2)rateBuckets.delete(k);}
 return state.count<=limit?null:Math.max(1,Math.ceil((windowMs-(now-state.startedAt))/1000));
}
function secureHeaders(response:NextResponse){
 response.headers.set("X-Content-Type-Options","nosniff");
 response.headers.set("Referrer-Policy","strict-origin-when-cross-origin");
 response.headers.set("X-Frame-Options","DENY");
 response.headers.set("Permissions-Policy","camera=(), microphone=(), geolocation=()");
 return response;
}

function ipv4Number(value:string):number|null{
 const parts=value.split(".");
 if(parts.length!==4)return null;
 let result=0;
 for(const part of parts){if(!/^(0|[1-9]\d{0,2})$/.test(part))return null;const n=Number(part);if(n>255)return null;result=(result*256+n)>>>0;}
 return result>>>0;
}
function ipAllowed(ip:string,cidrs:string[]){
 const address=ipv4Number(ip);
 if(address===null)return false;
 return cidrs.some((entry)=>{
  const [network,prefixText]=entry.trim().split("/");
  const base=ipv4Number(network);
  const prefix=prefixText===undefined?32:Number(prefixText);
  if(base===null||!Number.isInteger(prefix)||prefix<0||prefix>32)return false;
  const mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0;
  return (address&mask)===(base&mask);
 });
}

function basicToken(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

export function middleware(request: NextRequest) {
  const requireHttps = process.env.REQUIRE_HTTPS === "true" || (process.env.NODE_ENV === "production" && process.env.REQUIRE_HTTPS !== "false");
  const trustedProxy = process.env.TRUST_PROXY_HEADERS === "true";
  const forwardedProto = trustedProxy ? (request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase() : "";
  const secureRequest = request.nextUrl.protocol === "https:" || forwardedProto === "https";
  if (requireHttps && !secureRequest) {
    return secureHeaders(new NextResponse("HTTPS is required. Configure TLS at the reverse proxy and set TRUST_PROXY_HEADERS=true only behind a trusted proxy.", { status: 426, headers: { "Cache-Control": "no-store" } }));
  }

  if (request.nextUrl.pathname.startsWith("/api/") && !["/api/heartbeat","/api/endpoint-inventory","/api/health"].includes(request.nextUrl.pathname)) {
    const isScan = request.nextUrl.pathname === "/api/network-scan";
    const configuredLimit=Number(process.env.API_RATE_LIMIT_PER_MINUTE||120);
    const baseLimit=Number.isFinite(configuredLimit)?Math.max(30,Math.min(600,Math.floor(configuredLimit))):120;
    const limit = isScan ? 6 : baseLimit;
    const retry = rateLimit(request,limit,60*1000,isScan?"scan":"api");
    if (retry !== null) return secureHeaders(new NextResponse("Rate limit exceeded.", { status: 429, headers: { "Retry-After": String(retry), "Cache-Control": "no-store" } }));
  }
  // Agent endpoints authenticate with per-agent keys instead of dashboard Basic Auth.
  if (request.nextUrl.pathname === "/api/heartbeat" || request.nextUrl.pathname === "/api/endpoint-inventory") {
    return secureHeaders(NextResponse.next());
  }

  const identities = [
    { role: "admin", username: process.env.ADMIN_USERNAME || "", password: process.env.ADMIN_PASSWORD || "" },
    { role: "operator", username: process.env.ADMIN_OPERATOR_USERNAME || "", password: process.env.ADMIN_OPERATOR_PASSWORD || "" },
    { role: "viewer", username: process.env.ADMIN_VIEWER_USERNAME || "", password: process.env.ADMIN_VIEWER_PASSWORD || "" }
  ].filter((item) => item.username && item.password.length >= 20 && !item.username.includes(":") && item.username !== "change-this-admin" && item.password !== "replace-with-a-long-random-password");

  if (!identities.some((item) => item.role === "admin")) {
    return secureHeaders(new NextResponse("A strong ADMIN_USERNAME and ADMIN_PASSWORD are required.", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" }
    }));
  }

  // Reject cross-origin browser writes to avoid Basic-Auth CSRF.
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const origin = request.headers.get("origin");
    if (origin) {
      try {
        const originHost = new URL(origin).host.toLowerCase();
        const requestHost = (request.headers.get("host") || "").toLowerCase();
        if (!requestHost || originHost !== requestHost) return secureHeaders(new NextResponse("Cross-origin request blocked.", { status: 403 }));
      } catch {
        return secureHeaders(new NextResponse("Invalid request origin.", { status: 403 }));
      }
    }
  }

  const supplied = request.headers.get("authorization") || "";
  const matched = identities.find((item) => supplied === basicToken(item.username,item.password));
  if (!matched) {
    const authRetry=rateLimit(request,10,15*60*1000,"auth-fail");
    if(authRetry!==null)return secureHeaders(new NextResponse("Too many failed authentication attempts.",{status:429,headers:{"Retry-After":String(authRetry),"Cache-Control":"no-store"}}));
    return secureHeaders(new NextResponse("Authentication required.", {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Basic realm="Network Monitor", charset="UTF-8"',
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8"
      }
    }));
  }

  const adminOnlyPath = ["/admin-audit","/api/admin-audit","/settings","/api/scan-settings","/alert-rules","/api/alert-rules","/api/assets/identity"].some(path=>request.nextUrl.pathname===path||request.nextUrl.pathname.startsWith(path+"/"));
  if(adminOnlyPath&&matched.role!=="admin"){
    return secureHeaders(new NextResponse("Administrator role required for this resource.",{status:403,headers:{"Cache-Control":"no-store"}}));
  }

  if (!["GET","HEAD","OPTIONS"].includes(request.method)) {
    const pathname=request.nextUrl.pathname;
    const operatorAllowed = pathname === "/api/network-scan" || pathname === "/api/network-events";
    if (matched.role === "viewer" || (matched.role === "operator" && !operatorAllowed)) {
      return secureHeaders(new NextResponse("Insufficient role for this operation.", { status: 403, headers: { "Cache-Control":"no-store" } }));
    }
  }

  const allowedCidrs=(process.env.ADMIN_ALLOWED_CIDRS||"").split(",").map(value=>value.trim()).filter(Boolean);
  const internalToken=process.env.ADMIN_INTERNAL_API_TOKEN||"";
  const trustedInternal=internalToken.length>=32&&request.headers.get("x-network-monitor-internal-token")===internalToken;
  if(allowedCidrs.length&&!trustedInternal){
    const sourceIp=trustedProxy?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim():"";
    if(!sourceIp||!ipAllowed(sourceIp,allowedCidrs)){
      return secureHeaders(new NextResponse("Administrative access is not allowed from this subnet.",{status:403,headers:{"Cache-Control":"no-store"}}));
    }
  }

  const forwardedHeaders=new Headers(request.headers);
  forwardedHeaders.set("x-network-monitor-user",matched.username);
  forwardedHeaders.set("x-network-monitor-role",matched.role);
  return secureHeaders(NextResponse.next({request:{headers:forwardedHeaders}}));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt).*)"]
};
