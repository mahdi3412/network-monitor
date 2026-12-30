import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";
import { middleware } from "../middleware";
import { createAdminSessionToken } from "../lib/admin-users";

const username = "network-admin";
const password = "a-long-random-ci-password-with-more-than-20";
const authorization = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");

test("dashboard middleware fails closed until strong admin credentials are configured", async () => {
  delete process.env.ADMIN_USERNAME;
  delete process.env.ADMIN_PASSWORD;
  const response = await middleware(new NextRequest("http://localhost:3000/"));
  assert.equal(response.status, 503);
});

test("dashboard and management APIs require Basic Auth while Agent heartbeat keeps its own key flow", async () => {
  process.env.ADMIN_USERNAME = username;
  process.env.ADMIN_PASSWORD = password;

  const unauthorized = await middleware(new NextRequest("http://localhost:3000/api/clients"));
  assert.equal(unauthorized.status, 401);

  const authorized = await middleware(new NextRequest("http://localhost:3000/api/clients", {
    headers: { authorization }
  }));
  assert.equal(authorized.headers.get("x-middleware-next"), "1");

  const heartbeat = await middleware(new NextRequest("http://localhost:3000/api/heartbeat", { method: "POST" }));
  assert.equal(heartbeat.headers.get("x-middleware-next"), "1");
});

test("state-changing admin requests reject a foreign Origin", async () => {
  process.env.ADMIN_USERNAME = username;
  process.env.ADMIN_PASSWORD = password;

  const response = await middleware(new NextRequest("http://localhost:3000/api/network-scan", {
    method: "POST",
    headers: { authorization, origin: "https://attacker.example" }
  }));
  assert.equal(response.status, 403);
});

test("placeholder and weak passwords are rejected", async () => {
  process.env.ADMIN_USERNAME = "change-this-admin";
  process.env.ADMIN_PASSWORD = "replace-with-a-long-random-password";
  const response = await middleware(new NextRequest("http://localhost:3000/"));
  assert.equal(response.status, 503);
});


test("viewer role is read-only and operator role cannot change administrative settings",async()=>{
 process.env.ADMIN_USERNAME=username;
 process.env.ADMIN_PASSWORD=password;
 process.env.ADMIN_VIEWER_USERNAME="network-viewer";
 process.env.ADMIN_VIEWER_PASSWORD="viewer-password-that-is-long-enough-2026";
 process.env.ADMIN_OPERATOR_USERNAME="network-operator";
 process.env.ADMIN_OPERATOR_PASSWORD="operator-password-that-is-long-enough-2026";
 const viewer="Basic "+Buffer.from("network-viewer:viewer-password-that-is-long-enough-2026").toString("base64");
 const operator="Basic "+Buffer.from("network-operator:operator-password-that-is-long-enough-2026").toString("base64");
 const read=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{authorization:viewer}}));
 assert.equal(read.headers.get("x-middleware-next"),"1");
 const auditRead=await middleware(new NextRequest("http://localhost:3000/api/admin-audit",{headers:{authorization:viewer}}));
 assert.equal(auditRead.status,403);
 const write=await middleware(new NextRequest("http://localhost:3000/api/scan-settings",{method:"POST",headers:{authorization:viewer}}));
 assert.equal(write.status,403);
 const operatorScan=await middleware(new NextRequest("http://localhost:3000/api/network-scan",{method:"POST",headers:{authorization:operator}}));
 assert.equal(operatorScan.headers.get("x-middleware-next"),"1");
 const operatorSettings=await middleware(new NextRequest("http://localhost:3000/api/scan-settings",{method:"POST",headers:{authorization:operator}}));
 assert.equal(operatorSettings.status,403);
 delete process.env.ADMIN_VIEWER_USERNAME;delete process.env.ADMIN_VIEWER_PASSWORD;
 delete process.env.ADMIN_OPERATOR_USERNAME;delete process.env.ADMIN_OPERATOR_PASSWORD;
});

test("production HTTPS policy rejects plain HTTP unless a trusted proxy reports HTTPS",async()=>{
 process.env.NODE_ENV="production";
 process.env.REQUIRE_HTTPS="true";
 process.env.ADMIN_USERNAME=username;process.env.ADMIN_PASSWORD=password;
 const plain=await middleware(new NextRequest("http://localhost:3000/"));
 assert.equal(plain.status,426);
 process.env.TRUST_PROXY_HEADERS="true";
 const proxied=await middleware(new NextRequest("http://localhost:3000/",{headers:{"x-forwarded-proto":"https","authorization":authorization}}));
 assert.equal(proxied.headers.get("x-middleware-next"),"1");
 delete process.env.NODE_ENV;delete process.env.REQUIRE_HTTPS;delete process.env.TRUST_PROXY_HEADERS;
});

test("admin API requests are rate limited with Retry-After",async()=>{
 process.env.ADMIN_USERNAME=username;process.env.ADMIN_PASSWORD=password;process.env.TRUST_PROXY_HEADERS="true";process.env.API_RATE_LIMIT_PER_MINUTE="30";
 const ip="198.51.100.239";
 let last:Awaited<ReturnType<typeof middleware>>|null=null;
 for(let i=0;i<31;i++)last=await middleware(new NextRequest("http://localhost:3000/api/software",{headers:{"x-real-ip":ip}}));
 assert.equal(last?.status,429);
 assert.ok(Number(last?.headers.get("Retry-After"))>=1);
 delete process.env.TRUST_PROXY_HEADERS;delete process.env.API_RATE_LIMIT_PER_MINUTE;
});


test("administrator subnet allow-list is enforced only with trusted proxy client IP",async()=>{
 process.env.ADMIN_USERNAME=username;process.env.ADMIN_PASSWORD=password;
 process.env.TRUST_PROXY_HEADERS="true";process.env.REQUIRE_HTTPS="false";process.env.ADMIN_ALLOWED_CIDRS="192.0.2.0/24,198.51.100.8/32";
 const allowed=await middleware(new NextRequest("http://localhost:3000/",{headers:{authorization,"x-forwarded-proto":"https","x-forwarded-for":"192.0.2.55"}}));
 assert.equal(allowed.status,200,`allowed subnet request returned ${allowed.status}`);
 assert.equal(allowed.headers.get("x-middleware-next"),"1");
 const denied=await middleware(new NextRequest("http://localhost:3000/",{headers:{authorization,"x-forwarded-proto":"https","x-forwarded-for":"203.0.113.7"}}));
 assert.equal(denied.status,403);
 process.env.ADMIN_INTERNAL_API_TOKEN="internal-api-token-that-is-at-least-32-characters";
 const internal=await middleware(new NextRequest("http://localhost:3000/api/scan-settings",{method:"GET",headers:{authorization,"x-network-monitor-internal-token":process.env.ADMIN_INTERNAL_API_TOKEN}}));
 assert.equal(internal.headers.get("x-middleware-next"),"1");
 delete process.env.ADMIN_INTERNAL_API_TOKEN;
 delete process.env.TRUST_PROXY_HEADERS;delete process.env.REQUIRE_HTTPS;delete process.env.ADMIN_ALLOWED_CIDRS;
});


test("failed Basic Auth attempts are limited independently from normal API traffic",async()=>{
 process.env.ADMIN_USERNAME=username;process.env.ADMIN_PASSWORD=password;process.env.TRUST_PROXY_HEADERS="true";
 const headers={"x-forwarded-for":"203.0.113.201"};
 let last:Awaited<ReturnType<typeof middleware>>|null=null;
 for(let i=0;i<11;i++)last=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers}));
 assert.equal(last?.status,429);
 assert.ok(Number(last?.headers.get("Retry-After"))>=1);
 delete process.env.TRUST_PROXY_HEADERS;
});


test("database user signed session authenticates without bootstrap Basic Auth",async()=>{
 delete process.env.ADMIN_USERNAME;delete process.env.ADMIN_PASSWORD;
 process.env.ADMIN_SESSION_SECRET="test-session-secret-with-more-than-32-characters";
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const originalFetch=globalThis.fetch;globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
   const command=JSON.parse(String(init?.body||"[]"));
   return new Response(JSON.stringify({result:command[0]==="GET"?0:[1,60]}),{status:200});
  }) as typeof fetch;
 const token=createAdminSessionToken({username:"db-operator",role:"operator",secret:process.env.ADMIN_SESSION_SECRET,sessionVersion:0});
 const response=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+token}}));
 assert.equal(response.headers.get("x-middleware-next"),"1");
 assert.equal(response.headers.get("x-middleware-request-x-network-monitor-user"),"db-operator");
 assert.equal(response.headers.get("x-middleware-request-x-network-monitor-role"),"operator");
 globalThis.fetch=originalFetch;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;
 delete process.env.ADMIN_SESSION_SECRET;
});

test("database sessions fail closed when shared session revocation service is unavailable",async()=>{
 process.env.ADMIN_SESSION_SECRET="revocation-fail-closed-secret-more-than-32";
 const token=createAdminSessionToken({username:"db-operator",role:"operator",secret:process.env.ADMIN_SESSION_SECRET,sessionVersion:0});
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const originalFetch=globalThis.fetch;globalThis.fetch=(async()=>new Response("offline",{status:503})) as typeof fetch;
 try{const response=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+token}}));assert.equal(response.status,503);}
 finally{globalThis.fetch=originalFetch;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;delete process.env.ADMIN_SESSION_SECRET;}
});

test("users marked for first-login password change are restricted to account security",async()=>{
 process.env.ADMIN_SESSION_SECRET="first-login-session-secret-with-more-than-32-characters";
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 const originalFetch=globalThis.fetch;globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  const command=JSON.parse(String(init?.body||"[]"));
  return new Response(JSON.stringify({result:command[0]==="GET"?0:[1,60]}),{status:200});
 }) as typeof fetch;
 const token=createAdminSessionToken({username:"new-db-user",role:"viewer",secret:process.env.ADMIN_SESSION_SECRET,mustChangePassword:true});
 const page=await middleware(new NextRequest("http://localhost:3000/clients",{headers:{cookie:"nm_session="+token}}));
 assert.equal(page.status,307);
 assert.ok(page.headers.get("location")?.includes("/account?changePassword=1"));
 const api=await middleware(new NextRequest("http://localhost:3000/api/clients",{headers:{cookie:"nm_session="+token}}));
 assert.equal(api.status,403);
 const change=await middleware(new NextRequest("http://localhost:3000/api/auth/change-password",{method:"POST",headers:{cookie:"nm_session="+token}}));
 assert.equal(change.headers.get("x-middleware-next"),"1");
 const logout=await middleware(new NextRequest("http://localhost:3000/api/auth/logout",{method:"POST",headers:{cookie:"nm_session="+token}}));
 assert.equal(logout.headers.get("x-middleware-next"),"1");
 globalThis.fetch=originalFetch;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;delete process.env.ADMIN_SESSION_SECRET;
});

test("configured Upstash rate limit is shared and fails closed on backend errors",async()=>{
 process.env.ADMIN_USERNAME=username;process.env.ADMIN_PASSWORD=password;
 process.env.UPSTASH_REDIS_REST_URL="https://redis.example";
 process.env.UPSTASH_REDIS_REST_TOKEN="test-token";
 process.env.TRUST_PROXY_HEADERS="true";
 const originalFetch=globalThis.fetch;
 let count=0;
 globalThis.fetch=(async(_input:RequestInfo|URL,init?:RequestInit)=>{
  assert.equal((init?.headers as Record<string,string>)?.Authorization,"Bearer test-token");
  count++;
  return new Response(JSON.stringify({result:[count<=2?1:0,45]}),{status:200,headers:{"Content-Type":"application/json"}});
 }) as typeof fetch;
 try{
  const headers={"x-forwarded-for":"198.51.100.241",authorization};
  const first=await middleware(new NextRequest("http://localhost:3000/api/software",{headers}));
  const second=await middleware(new NextRequest("http://localhost:3000/api/software",{headers}));
  const third=await middleware(new NextRequest("http://localhost:3000/api/software",{headers}));
  assert.equal(first.headers.get("x-middleware-next"),"1");
  assert.equal(second.headers.get("x-middleware-next"),"1");
  assert.equal(third.status,429);
  assert.equal(count,3);
  globalThis.fetch=(async()=>new Response("backend down",{status:503})) as typeof fetch;
  const unavailable=await middleware(new NextRequest("http://localhost:3000/api/software",{headers}));
  assert.equal(unavailable.status,503);
 }finally{
  globalThis.fetch=originalFetch;
  delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.TRUST_PROXY_HEADERS;
 }
});

test("administrator subnet allow-list supports IPv6 CIDR and rejects malformed ranges",async()=>{
 process.env.ADMIN_USERNAME=username;process.env.ADMIN_PASSWORD=password;
 process.env.TRUST_PROXY_HEADERS="true";process.env.REQUIRE_HTTPS="false";
 process.env.ADMIN_ALLOWED_CIDRS="2001:db8:1234::/48,2001:db8:ffff::1/128";
 const allowed=await middleware(new NextRequest("http://localhost:3000/",{headers:{authorization,"x-forwarded-proto":"https","x-forwarded-for":"2001:db8:1234:abcd::25"}}));
 assert.equal(allowed.headers.get("x-middleware-next"),"1");
 const exact=await middleware(new NextRequest("http://localhost:3000/",{headers:{authorization,"x-forwarded-proto":"https","x-forwarded-for":"2001:db8:ffff::1"}}));
 assert.equal(exact.headers.get("x-middleware-next"),"1");
 const denied=await middleware(new NextRequest("http://localhost:3000/",{headers:{authorization,"x-forwarded-proto":"https","x-forwarded-for":"2001:db8:5678::1"}}));
 assert.equal(denied.status,403);
 const malformed=await middleware(new NextRequest("http://localhost:3000/",{headers:{authorization,"x-forwarded-proto":"https","x-forwarded-for":"2001:db8:1234:zz::1"}}));
 assert.equal(malformed.status,403);
 delete process.env.TRUST_PROXY_HEADERS;delete process.env.REQUIRE_HTTPS;delete process.env.ADMIN_ALLOWED_CIDRS;
});
