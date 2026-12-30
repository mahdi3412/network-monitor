import { NextRequest, NextResponse } from "next/server.js";

const rateBuckets = new Map<string,{startedAt:number;count:number}>();
async function rateLimit(request:NextRequest,limit:number,windowMs:number,bucket:string):Promise<number|null|"unavailable">{
 const trustedProxy=process.env.TRUST_PROXY_HEADERS==="true";
 const forwarded=trustedProxy?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim():"";
 const ip=forwarded||(trustedProxy?(request.headers.get("x-real-ip")||"unknown"):"shared-direct-origin");
 const key=ip+"|"+bucket;
 const configuredRedisUrl=process.env.UPSTASH_REDIS_REST_URL||"";
 const redisUrl=configuredRedisUrl.endsWith("/")?configuredRedisUrl.slice(0,-1):configuredRedisUrl;
 const redisToken=process.env.UPSTASH_REDIS_REST_TOKEN||"";
 if(redisUrl||redisToken){
  if(!redisUrl.startsWith("https://")||!redisToken)return "unavailable";
  try{
   const script="local count=redis.call('INCR',KEYS[1]); if count==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]); end; local ttl=redis.call('TTL',KEYS[1]); if count>tonumber(ARGV[2]) then return {0,ttl}; end; return {1,ttl};";
   const response=await fetch(redisUrl,{method:"POST",headers:{"Authorization":"Bearer "+redisToken,"Content-Type":"application/json"},body:JSON.stringify(["EVAL",script,"1","network-monitor:rate:"+bucket+":"+key,String(Math.max(1,Math.ceil(windowMs/1000))),String(limit)])});
   if(!response.ok)return "unavailable";
   const payload=await response.json() as {result?:unknown};
   if(!Array.isArray(payload.result)||payload.result.length<2)return "unavailable";
   const allowed=Number(payload.result[0])===1;
   const ttl=Number(payload.result[1]);
   return allowed?null:Math.max(1,Number.isFinite(ttl)&&ttl>0?Math.ceil(ttl):Math.ceil(windowMs/1000));
  }catch{return "unavailable";}
 }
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
function ipv6Number(value:string):bigint|null{
 let input=value.toLowerCase();
 if(!input||input.includes("%")||!input.includes(":"))return null;
 const lastColon=input.lastIndexOf(":");
 const dotted=input.slice(lastColon+1);
 if(dotted.includes(".")){
  const v4=ipv4Number(dotted);if(v4===null)return null;
  const hi=((v4>>>16)&0xffff).toString(16),lo=(v4&0xffff).toString(16);
  input=input.slice(0,lastColon+1)+hi+":"+lo;
 }
 if((input.match(/::/g)||[]).length>1)return null;
 const compressed=input.includes("::");
 const halves=compressed?input.split("::"):[input,""];
 if(halves.length!==2)return null;
 const parse=(part:string):number[]=>{
  if(!part)return [];
  return part.split(":").map(group=>/^[0-9a-f]{1,4}$/.test(group)?parseInt(group,16):-1);
 };
 const left=parse(halves[0]),right=parse(halves[1]);
 if([...left,...right].some(n=>n<0))return null;
 let groups:number[];
 if(compressed){
  const missing=8-left.length-right.length;
  if(missing<1)return null;
  groups=[...left,...Array(missing).fill(0),...right];
 }else{
  groups=left;
  if(groups.length!==8)return null;
 }
 if(groups.length!==8)return null;
 return groups.reduce((result,group)=>(result<<16n)|BigInt(group),0n);
}
function ipAllowed(ip:string,cidrs:string[]){
 const address=ipv4Number(ip);
 if(address!==null)return cidrs.some(entry=>{
  const [network,prefixText,...extra]=entry.trim().split("/");
  if(extra.length)return false;
  const base=ipv4Number(network);
  const prefix=prefixText===undefined?32:Number(prefixText);
  if(base===null||!Number.isInteger(prefix)||prefix<0||prefix>32)return false;
  const mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0;
  return (address&mask)===(base&mask);
 });
 const address6=ipv6Number(ip);if(address6===null)return false;
 return cidrs.some(entry=>{
  const [network,prefixText,...extra]=entry.trim().split("/");
  if(extra.length)return false;
  const base=ipv6Number(network);
  const prefix=prefixText===undefined?128:Number(prefixText);
  if(base===null||!Number.isInteger(prefix)||prefix<0||prefix>128)return false;
  const mask=prefix===0?0n:((1n<<BigInt(prefix))-1n)<<(128n-BigInt(prefix));
  return (address6&mask)===(base&mask);
 });
}

function basicToken(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

function readCookie(request:NextRequest,name:string){
 const raw=request.headers.get("cookie")||"";
 for(const part of raw.split(";")){
  const index=part.indexOf("=");
  if(index<0)continue;
  if(part.slice(0,index).trim()===name)return part.slice(index+1).trim();
 }
 return "";
}
function decodeBase64Url(value:string){
 const normalized=value.replace(/-/g,"+").replace(/_/g,"/");
 const binary=atob(normalized+"=".repeat((4-normalized.length%4)%4));
 return Uint8Array.from(binary,(character)=>character.charCodeAt(0));
}
async function verifyAdminSession(token:string){
 try{
  const secret=process.env.ADMIN_SESSION_SECRET||"";
  if(secret.length<32)return null;
  const [payload,signature,extra]=token.split(".");
  if(!payload||!signature||extra!==undefined)return null;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const valid=await crypto.subtle.verify("HMAC",key,decodeBase64Url(signature),new TextEncoder().encode(payload));
  if(!valid)return null;
  const data=JSON.parse(new TextDecoder().decode(decodeBase64Url(payload)));
  if(typeof data.sub!=="string"||!["admin","operator","viewer"].includes(data.role)||!Number.isFinite(data.exp)||data.exp<=Math.floor(Date.now()/1000)||!Number.isSafeInteger(data.ver)||data.ver<0)return null;
  const configuredRedisUrl=process.env.UPSTASH_REDIS_REST_URL||"";
  const redisUrl=configuredRedisUrl.endsWith("/")?configuredRedisUrl.slice(0,-1):configuredRedisUrl;
  const redisToken=process.env.UPSTASH_REDIS_REST_TOKEN||"";
  if(!redisUrl.startsWith("https://")||!redisToken)return {unavailable:true};
  const response=await fetch(redisUrl,{method:"POST",headers:{"Authorization":"Bearer "+redisToken,"Content-Type":"application/json"},body:JSON.stringify(["GET","network-monitor:session-version:"+data.sub.toLowerCase()]),cache:"no-store"});
  if(!response.ok)return {unavailable:true};
  const result=await response.json() as {result?:unknown};
  if(!Object.prototype.hasOwnProperty.call(result,"result"))return {unavailable:true};
  const current=result.result===null?0:Number(result.result);
  if(!Number.isSafeInteger(current)||current<0)return {unavailable:true};
  if(current!==data.ver)return null;
  return {username:data.sub,role:data.role,mustChangePassword:Boolean(data.pwdChangeRequired)};
 }catch{return null;}
}

export async function middleware(request: NextRequest) {
  const requireHttps = process.env.REQUIRE_HTTPS === "true" || (process.env.NODE_ENV === "production" && process.env.REQUIRE_HTTPS !== "false");
  const trustedProxy = process.env.TRUST_PROXY_HEADERS === "true";
  const forwardedProto = trustedProxy ? (request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase() : "";
  const secureRequest = request.nextUrl.protocol === "https:" || forwardedProto === "https";
  if (requireHttps && !secureRequest) {
    return secureHeaders(new NextResponse("HTTPS is required. Configure TLS at the reverse proxy and set TRUST_PROXY_HEADERS=true only behind a trusted proxy.", { status: 426, headers: { "Cache-Control": "no-store" } }));
  }

  if (request.nextUrl.pathname.startsWith("/api/") && !["/api/heartbeat","/api/endpoint-inventory","/api/health"].includes(request.nextUrl.pathname)) {
    const isScan = request.nextUrl.pathname === "/api/network-scan";
    const isLogin = request.nextUrl.pathname === "/api/auth/login" || request.nextUrl.pathname === "/api/auth/mfa/verify";
    const configuredLimit=Number(process.env.API_RATE_LIMIT_PER_MINUTE||120);
    const baseLimit=Number.isFinite(configuredLimit)?Math.max(30,Math.min(600,Math.floor(configuredLimit))):120;
    const limit = isLogin ? 10 : isScan ? 6 : baseLimit;
    const windowMs = isLogin ? 15*60*1000 : 60*1000;
    const retry = await rateLimit(request,limit,windowMs,isLogin?"login":isScan?"scan":"api");
    if (retry === "unavailable") return secureHeaders(new NextResponse("Shared rate-limit service is unavailable.", { status: 503, headers: { "Retry-After": "30", "Cache-Control": "no-store" } }));
    if (retry !== null) return secureHeaders(new NextResponse("Rate limit exceeded.", { status: 429, headers: { "Retry-After": String(retry), "Cache-Control": "no-store" } }));
  }
  // Agent endpoints authenticate with per-agent keys instead of dashboard Basic Auth.
  if (request.nextUrl.pathname === "/api/heartbeat" || request.nextUrl.pathname === "/api/endpoint-inventory") {
    return secureHeaders(NextResponse.next());
  }

  // Reject cross-origin browser writes before either Basic Auth or session authentication.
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

  const identities = [
    { role: "admin", username: process.env.ADMIN_USERNAME || "", password: process.env.ADMIN_PASSWORD || "" },
    { role: "operator", username: process.env.ADMIN_OPERATOR_USERNAME || "", password: process.env.ADMIN_OPERATOR_PASSWORD || "" },
    { role: "viewer", username: process.env.ADMIN_VIEWER_USERNAME || "", password: process.env.ADMIN_VIEWER_PASSWORD || "" }
  ].filter((item) => item.username && item.password.length >= 20 && !item.username.includes(":") && item.username !== "change-this-admin" && item.password !== "replace-with-a-long-random-password");

  const publicLoginPath=request.nextUrl.pathname==="/login"||request.nextUrl.pathname==="/api/auth/login"||request.nextUrl.pathname==="/api/auth/mfa/verify";
  const sessionResult=await verifyAdminSession(readCookie(request,"nm_session"));
  if(sessionResult&&"unavailable" in sessionResult)return secureHeaders(new NextResponse("Shared session service is unavailable.",{status:503,headers:{"Retry-After":"30","Cache-Control":"no-store"}}));
  const session=sessionResult;
  const basicMatch=identities.find((item)=>request.headers.get("authorization")===basicToken(item.username,item.password));
  const matched=session?{role:session.role,username:session.username}:basicMatch;

  if(publicLoginPath&&!matched){
    const loginCidrs=(process.env.ADMIN_ALLOWED_CIDRS||"").split(",").map(value=>value.trim()).filter(Boolean);
    if(loginCidrs.length){
      const loginIp=trustedProxy?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim():"";
      if(!loginIp||!ipAllowed(loginIp,loginCidrs))return secureHeaders(new NextResponse("Administrative login is not allowed from this subnet.",{status:403,headers:{"Cache-Control":"no-store"}}));
    }
    return secureHeaders(NextResponse.next());
  }
  if(!matched){
    if(!identities.some((item)=>item.role==="admin"))return secureHeaders(new NextResponse("A strong ADMIN_USERNAME and ADMIN_PASSWORD are required, or sign in with a database user.",{status:503,headers:{"Cache-Control":"no-store","Content-Type":"text/plain; charset=utf-8"}}));
    const authRetry=await rateLimit(request,10,15*60*1000,"auth-fail");
    if(authRetry==="unavailable")return secureHeaders(new NextResponse("Shared rate-limit service is unavailable.",{status:503,headers:{"Retry-After":"30","Cache-Control":"no-store"}}));
    if(authRetry!==null)return secureHeaders(new NextResponse("Too many failed authentication attempts.",{status:429,headers:{"Retry-After":String(authRetry),"Cache-Control":"no-store"}}));
    return secureHeaders(new NextResponse("Authentication required.",{status:401,headers:{"WWW-Authenticate":'Basic realm="Network Monitor", charset="UTF-8"',"Cache-Control":"no-store","Content-Type":"text/plain; charset=utf-8"}}));
  }

  if(session?.mustChangePassword&&!["/account","/api/auth/change-password","/api/auth/logout"].includes(request.nextUrl.pathname)){
    if(request.nextUrl.pathname.startsWith("/api/"))return secureHeaders(new NextResponse("Password change required.",{status:403,headers:{"Cache-Control":"no-store"}}));
    return secureHeaders(NextResponse.redirect(new URL("/account?changePassword=1",request.url)));
  }

  const adminOnlyPath = ["/admin-audit","/api/admin-audit","/settings","/api/scan-settings","/alert-rules","/api/alert-rules","/api/assets/identity","/admin-users","/api/admin-users"].some(path=>request.nextUrl.pathname===path||request.nextUrl.pathname.startsWith(path+"/"));
  if(adminOnlyPath&&matched.role!=="admin"){
    return secureHeaders(new NextResponse("Administrator role required for this resource.",{status:403,headers:{"Cache-Control":"no-store"}}));
  }

  if (!["GET","HEAD","OPTIONS"].includes(request.method)) {
    const pathname=request.nextUrl.pathname;
    const operatorAllowed = pathname === "/api/network-scan" || pathname === "/api/network-events";
    const selfServiceAllowed = pathname === "/api/auth/change-password" || pathname === "/api/auth/logout" || pathname === "/api/auth/mfa";
    if ((matched.role === "viewer" && !selfServiceAllowed) || (matched.role === "operator" && !operatorAllowed && !selfServiceAllowed)) {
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
