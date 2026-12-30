import { createHmac,randomBytes,scryptSync,timingSafeEqual } from "node:crypto";

export type AdminRole="admin"|"operator"|"viewer";
export function hashAdminPassword(password:string):string{
  const salt=randomBytes(16);
  const digest=scryptSync(password,salt,64);
  return "scrypt$"+salt.toString("base64url")+"$"+digest.toString("base64url");
}
export function verifyAdminPassword(password:string,encoded:string):boolean{
  try{
    const [scheme,saltText,digestText]=String(encoded||"").split("$");
    if(scheme!=="scrypt"||!saltText||!digestText)return false;
    const salt=Buffer.from(saltText,"base64url");
    const expected=Buffer.from(digestText,"base64url");
    if(salt.length!==16||expected.length!==64)return false;
    const actual=scryptSync(password,salt,64);
    return timingSafeEqual(actual,expected);
  }catch{return false;}
}
export function createAdminSessionToken(input:{username:string;role:AdminRole;secret:string;expiresInSeconds?:number;mustChangePassword?:boolean;sessionVersion?:number}):string{
  const payload=Buffer.from(JSON.stringify({sub:input.username,role:input.role,ver:input.sessionVersion??0,pwdChangeRequired:Boolean(input.mustChangePassword),exp:Math.floor(Date.now()/1000)+(input.expiresInSeconds||8*60*60)})).toString("base64url");
  const signature=createHmac("sha256",input.secret).update(payload).digest("base64url");
  return payload+"."+signature;
}

function sessionRedisConfig(){const configuredUrl=process.env.UPSTASH_REDIS_REST_URL||"";const url=configuredUrl.endsWith("/")?configuredUrl.slice(0,-1):configuredUrl;const token=process.env.UPSTASH_REDIS_REST_TOKEN||"";return url.startsWith("https://")&&token?{url,token}:null;}
async function sessionRedisCommand(command:string[]):Promise<unknown>{
 const config=sessionRedisConfig();if(!config)throw new Error("Shared session revocation requires configured Upstash Redis REST credentials.");
 const response=await fetch(config.url,{method:"POST",headers:{"Authorization":"Bearer "+config.token,"Content-Type":"application/json"},body:JSON.stringify(command),cache:"no-store"});
 if(!response.ok)throw new Error("Shared session revocation service unavailable.");
 const payload=await response.json() as {result?:unknown};
 if(!Object.prototype.hasOwnProperty.call(payload,"result"))throw new Error("Invalid shared session revocation response.");
 return payload.result;
}
function sessionVersionKey(username:string){return "network-monitor:session-version:"+username.trim().toLowerCase();}
export async function getAdminSessionVersion(username:string):Promise<number>{
 const value=await sessionRedisCommand(["GET",sessionVersionKey(username)]);
 if(value===null)return 0;
 const version=Number(value);if(!Number.isSafeInteger(version)||version<0)throw new Error("Invalid shared session version.");
 return version;
}
export async function revokeAdminSessions(username:string):Promise<number>{
 const value=await sessionRedisCommand(["INCR",sessionVersionKey(username)]);
 const version=Number(value);if(!Number.isSafeInteger(version)||version<1)throw new Error("Invalid shared session version response.");
 return version;
}
