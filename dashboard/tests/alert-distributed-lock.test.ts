import test from "node:test";
import assert from "node:assert/strict";
import {withDistributedAlertLock} from "../lib/alert-engine";

test("distributed alert lock acquires, runs and compare-releases a Redis lease",async()=>{
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const originalFetch=globalThis.fetch;const commands:string[][]=[];
 globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  const command=JSON.parse(String(init?.body||"[]")) as string[];commands.push(command);
  return new Response(JSON.stringify({result:command[0]==="SET"?"OK":1}),{status:200});
 }) as typeof fetch;
 try{
  let ran=0;const result=await withDistributedAlertLock("network-monitor:test-lock",10000,async()=>++ran);
  assert.equal(result.acquired,true);assert.equal(result.value,1);assert.equal(ran,1);
  assert.equal(commands.length,2);assert.equal(commands[0][0],"SET");assert.ok(commands[0].includes("NX"));assert.ok(commands[0].includes("PX"));
  assert.equal(commands[1][0],"EVAL");assert.match(commands[1][1],/redis.call\('GET'/);
 }finally{globalThis.fetch=originalFetch;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;}
});

test("distributed alert lock skips work when another replica owns the lease",async()=>{
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const originalFetch=globalThis.fetch;let ran=0;
 globalThis.fetch=(async()=>new Response(JSON.stringify({result:null}),{status:200})) as typeof fetch;
 try{const result=await withDistributedAlertLock("network-monitor:test-lock-busy",10000,async()=>++ran);assert.equal(result.acquired,false);assert.equal(ran,0);}
 finally{globalThis.fetch=originalFetch;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;}
});

test("distributed alert lock fails closed when Redis is partially configured",async()=>{
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";delete process.env.UPSTASH_REDIS_REST_TOKEN;
 try{await assert.rejects(()=>withDistributedAlertLock("network-monitor:test-lock-partial",10000,async()=>true),/complete Upstash/);}
 finally{delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;}
});
