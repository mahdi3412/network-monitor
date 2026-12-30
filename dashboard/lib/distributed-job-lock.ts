import {randomUUID} from "node:crypto";

const localLocks=new Set<string>();

async function redisCommand(command:string[]):Promise<unknown>{
 const rawUrl=process.env.UPSTASH_REDIS_REST_URL||"";
 const url=rawUrl.endsWith("/")?rawUrl.slice(0,-1):rawUrl;
 const token=process.env.UPSTASH_REDIS_REST_TOKEN||"";
 if(!url.startsWith("https://")||!token)throw new Error("Distributed job lock requires both HTTPS Redis URL and token.");
 const response=await fetch(url,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(command),cache:"no-store"});
 if(!response.ok)throw new Error("Distributed job lock backend is unavailable.");
 const data=await response.json() as {result?:unknown};
 if(!Object.prototype.hasOwnProperty.call(data,"result"))throw new Error("Invalid distributed job lock response.");
 return data.result;
}

export async function withDistributedJobLock<T>(name:string,work:()=>Promise<T>,ttlMs=900000):Promise<{acquired:boolean;value?:T}>{
 const url=process.env.UPSTASH_REDIS_REST_URL||"",token=process.env.UPSTASH_REDIS_REST_TOKEN||"";
 if(!url&&!token){
  if(localLocks.has(name))return {acquired:false};
  localLocks.add(name);
  try{return {acquired:true,value:await work()};}
  finally{localLocks.delete(name);}
 }
 const lockKey="network-monitor:job-lock:"+name,owner=randomUUID();
 const ttl=Math.max(30000,Math.min(3600000,Math.floor(ttlMs)));
 const acquired=await redisCommand(["SET",lockKey,owner,"NX","PX",String(ttl)]);
 if(acquired!=="OK")return {acquired:false};
 try{return {acquired:true,value:await work()};}
 finally{
  const script="if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end";
  try{await redisCommand(["EVAL",script,"1",lockKey,owner]);}
  catch(error){console.error("distributed job lock release failed",name,error);}
 }
}
