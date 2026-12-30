import {createCipheriv,createDecipheriv,createHmac,randomBytes,timingSafeEqual} from "node:crypto";

function encryptionKey(){
 const raw=process.env.ADMIN_MFA_ENCRYPTION_KEY||"";
 let key:Buffer;
 try{key=/^[a-f0-9]{64}$/i.test(raw)?Buffer.from(raw,"hex"):Buffer.from(raw,"base64url");}catch{throw new Error("ADMIN_MFA_ENCRYPTION_KEY is invalid.");}
 if(key.length!==32)throw new Error("ADMIN_MFA_ENCRYPTION_KEY must decode to exactly 32 bytes.");
 return key;
}
const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function generateMfaSecret(){const bytes=randomBytes(20);let bits=0,value=0,out="";for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(value>>>(bits-5))&31];bits-=5;}}if(bits)out+=alphabet[(value<<(5-bits))&31];return out;}
function decodeBase32(value:string):Buffer|null{
 const normalized=value.toUpperCase().replace(/=+$/,"").replace(/\s/g,"");let bits=0,buffer=0;const out:number[]=[];
 for(const char of normalized){const index=alphabet.indexOf(char);if(index<0)return null;buffer=(buffer<<5)|index;bits+=5;if(bits>=8){out.push((buffer>>>(bits-8))&255);bits-=8;}}
 return Buffer.from(out);
}
export function encryptMfaSecret(secret:string){
 const key=encryptionKey(),iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,iv);
 const encrypted=Buffer.concat([cipher.update(secret,"utf8"),cipher.final()]);
 return ["v1",iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),encrypted.toString("base64url")].join(".");
}
export function decryptMfaSecret(value:string){
 const [version,ivText,tagText,dataText,...extra]=String(value||"").split(".");
 if(version!=="v1"||!ivText||!tagText||!dataText||extra.length)throw new Error("Encrypted MFA secret is invalid.");
 const decipher=createDecipheriv("aes-256-gcm",encryptionKey(),Buffer.from(ivText,"base64url"));
 decipher.setAuthTag(Buffer.from(tagText,"base64url"));
 return Buffer.concat([decipher.update(Buffer.from(dataText,"base64url")),decipher.final()]).toString("utf8");
}
function totpAt(secret:string,timeMs:number){
 const key=decodeBase32(secret);if(!key||!key.length)return "";
 const counter=BigInt(Math.floor(timeMs/30000));
 const message=Buffer.alloc(8);message.writeBigUInt64BE(counter);
 const digest=createHmac("sha1",key).update(message).digest();
 const offset=digest[digest.length-1]&15;
 const binary=((digest[offset]&127)<<24)|(digest[offset+1]<<16)|(digest[offset+2]<<8)|digest[offset+3];
 return String(binary%1000000).padStart(6,"0");
}
export function verifyTotpCode(secret:string,code:string,now=Date.now()){
 const normalized=String(code||"").replace(/\s/g,"");
 if(!/^\d{6}$/.test(normalized))return false;
 const supplied=Buffer.from(normalized);
 for(const offset of [-1,0,1]){const expected=Buffer.from(totpAt(secret,now+offset*30000));if(expected.length===supplied.length&&timingSafeEqual(expected,supplied))return true;}
 return false;
}
function recoveryDigest(code:string){return createHmac("sha256",encryptionKey()).update(code.toUpperCase().replace(/[^A-Z0-9]/g,"")).digest("hex");}
export function createRecoveryCodes(){
 const plain=Array.from({length:10},()=>randomBytes(7).toString("hex").toUpperCase());
 return {codes:plain,hashes:plain.map(recoveryDigest)};
}
export function consumeRecoveryCode(stored:string,code:string):string|null{
 let hashes:string[];try{hashes=JSON.parse(stored||"[]");}catch{return null;}
 if(!Array.isArray(hashes)||hashes.some(x=>typeof x!=="string"||!/^[a-f0-9]{64}$/i.test(x)))return null;
 const candidate=Buffer.from(recoveryDigest(code));
 const index=hashes.findIndex(hash=>{const expected=Buffer.from(hash);return expected.length===candidate.length&&timingSafeEqual(expected,candidate);});
 if(index<0)return null;
 hashes.splice(index,1);return JSON.stringify(hashes);
}
export function createMfaChallengeToken(username:string,secret:string){
 const payload=Buffer.from(JSON.stringify({sub:username,typ:"mfa",exp:Math.floor(Date.now()/1000)+300,nonce:randomBytes(12).toString("base64url")})).toString("base64url");
 return payload+"."+createHmac("sha256",secret).update(payload).digest("base64url");
}
export function verifyMfaChallengeToken(token:string,secret:string):string|null{
 try{
  const [payload,signature,extra]=token.split(".");if(!payload||!signature||extra!==undefined)return null;
  const expected=createHmac("sha256",secret).update(payload).digest(),actual=Buffer.from(signature,"base64url");
  if(expected.length!==actual.length||!timingSafeEqual(expected,actual))return null;
  const data=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));
  return data.typ==="mfa"&&typeof data.sub==="string"&&Number.isFinite(data.exp)&&data.exp>Math.floor(Date.now()/1000)?data.sub:null;
 }catch{return null;}
}

function challengeNonce(token:string){
 try{const payload=token.split(".")[0];const data=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));return typeof data.nonce==="string"&&/^[A-Za-z0-9_-]{16}$/.test(data.nonce)?data.nonce:null;}catch{return null;}
}
async function challengeRedis(command:string[]){
 const urlRaw=process.env.UPSTASH_REDIS_REST_URL||"",url=urlRaw.endsWith("/")?urlRaw.slice(0,-1):urlRaw,token=process.env.UPSTASH_REDIS_REST_TOKEN||"";
 if(!url.startsWith("https://")||!token)throw new Error("Shared MFA challenge store is not configured.");
 const response=await fetch(url,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(command),cache:"no-store"});
 if(!response.ok)throw new Error("Shared MFA challenge store is unavailable.");
 const data=await response.json() as {result?:unknown};if(!Object.prototype.hasOwnProperty.call(data,"result"))throw new Error("Invalid MFA challenge store response.");
 return data.result;
}
export async function storeMfaChallenge(token:string){
 const nonce=challengeNonce(token);if(!nonce)throw new Error("MFA challenge token is invalid.");
 const result=await challengeRedis(["SET","network-monitor:mfa-challenge:"+nonce,"1","EX","300","NX"]);
 if(result!=="OK")throw new Error("MFA challenge nonce collision.");
}
export async function consumeMfaChallenge(token:string){
 const nonce=challengeNonce(token);if(!nonce)return false;
 const script="local v=redis.call('GET',KEYS[1]); if v then redis.call('DEL',KEYS[1]); return v end; return nil";
 const result=await challengeRedis(["EVAL",script,"1","network-monitor:mfa-challenge:"+nonce]);
 return String(result||"")==="1";
}
