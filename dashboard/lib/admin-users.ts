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
export function createAdminSessionToken(input:{username:string;role:AdminRole;secret:string;expiresInSeconds?:number;mustChangePassword?:boolean}):string{
  const payload=Buffer.from(JSON.stringify({sub:input.username,role:input.role,pwdChangeRequired:Boolean(input.mustChangePassword),exp:Math.floor(Date.now()/1000)+(input.expiresInSeconds||8*60*60)})).toString("base64url");
  const signature=createHmac("sha256",input.secret).update(payload).digest("base64url");
  return payload+"."+signature;
}
