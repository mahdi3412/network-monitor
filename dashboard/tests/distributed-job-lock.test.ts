import test from "node:test";
import assert from "node:assert/strict";
import {withDistributedJobLock} from "../lib/distributed-job-lock";

test("local job lock allows one owner and releases after completion",async()=>{
 delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;
 let release!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 let calls=0;
 const first=withDistributedJobLock("test-local-lock",async()=>{calls++;await gate;return "done";});
 await Promise.resolve();
 const second=await withDistributedJobLock("test-local-lock",async()=>{calls++;return "duplicate";});
 assert.equal(second.acquired,false);
 release();
 const completed=await first;
 assert.equal(completed.value,"done");
 assert.equal(calls,1);
 const after=await withDistributedJobLock("test-local-lock",async()=>"again");
 assert.equal(after.acquired,true);
});

test("Redis job lock uses atomic SET NX PX and owner-checked release",async()=>{
 const oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN,oldFetch=globalThis.fetch;
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example/";
 process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const commands:unknown[][]=[];
 globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal((init?.headers as Record<string,string>)?.Authorization,"Bearer test-token");
  const command=JSON.parse(String(init?.body)) as unknown[];
  commands.push(command);
  return new Response(JSON.stringify({result:commands.length===1?"OK":1}),{status:200});
 }) as typeof fetch;
 try{
  const result=await withDistributedJobLock("test-redis-lock",async()=>"worked",45000);
  assert.equal(result.acquired,true);
  assert.equal(result.value,"worked");
  assert.deepEqual(commands[0].slice(0,2),["SET","network-monitor:job-lock:test-redis-lock"]);
  assert.equal(commands[0][3],"NX");
  assert.equal(commands[0][4],"PX");
  assert.equal(commands[0][5],"45000");
  assert.equal(commands[1][0],"EVAL");
  assert.match(String(commands[1][1]),/redis.call\('GET'/);
 }finally{
  globalThis.fetch=oldFetch;
  if(oldUrl===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
  if(oldToken===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
 }
});

test("Redis contention skips work and partial configuration fails closed",async()=>{
 const oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN,oldFetch=globalThis.fetch;
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";
 process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 let calls=0;
 globalThis.fetch=(async()=>new Response(JSON.stringify({result:null}),{status:200})) as typeof fetch;
 try{
  const skipped=await withDistributedJobLock("test-contended-lock",async()=>{calls++;});
  assert.equal(skipped.acquired,false);
  assert.equal(calls,0);
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  await assert.rejects(()=>withDistributedJobLock("test-partial-lock",async()=>{calls++;}),/requires both HTTPS Redis URL and token/);
  assert.equal(calls,0);
 }finally{
  globalThis.fetch=oldFetch;
  if(oldUrl===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
  if(oldToken===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
 }
});

test("Redis backend errors do not run scheduled work without a lock",async()=>{
 const oldUrl=process.env.UPSTASH_REDIS_REST_URL,oldToken=process.env.UPSTASH_REDIS_REST_TOKEN,oldFetch=globalThis.fetch;
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";
 process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 let calls=0;
 globalThis.fetch=(async()=>new Response("unavailable",{status:503})) as typeof fetch;
 try{
  await assert.rejects(()=>withDistributedJobLock("test-error-lock",async()=>{calls++;}),/backend is unavailable/);
  assert.equal(calls,0);
 }finally{
  globalThis.fetch=oldFetch;
  if(oldUrl===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=oldUrl;
  if(oldToken===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=oldToken;
 }
});
