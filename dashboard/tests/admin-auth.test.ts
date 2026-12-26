import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";
import { middleware } from "../middleware";

const username = "network-admin";
const password = "a-long-random-ci-password-with-more-than-20";
const authorization = "Basic " + Buffer.from(`${username}:${password}`).toString("base64");

test("dashboard middleware fails closed until strong admin credentials are configured", async () => {
  delete process.env.ADMIN_USERNAME;
  delete process.env.ADMIN_PASSWORD;
  const response = middleware(new NextRequest("http://localhost:3000/"));
  assert.equal(response.status, 503);
});

test("dashboard and management APIs require Basic Auth while Agent heartbeat keeps its own key flow", async () => {
  process.env.ADMIN_USERNAME = username;
  process.env.ADMIN_PASSWORD = password;

  const unauthorized = middleware(new NextRequest("http://localhost:3000/api/clients"));
  assert.equal(unauthorized.status, 401);

  const authorized = middleware(new NextRequest("http://localhost:3000/api/clients", {
    headers: { authorization }
  }));
  assert.equal(authorized.headers.get("x-middleware-next"), "1");

  const heartbeat = middleware(new NextRequest("http://localhost:3000/api/heartbeat", { method: "POST" }));
  assert.equal(heartbeat.headers.get("x-middleware-next"), "1");
});

test("state-changing admin requests reject a foreign Origin", async () => {
  process.env.ADMIN_USERNAME = username;
  process.env.ADMIN_PASSWORD = password;

  const response = middleware(new NextRequest("http://localhost:3000/api/network-scan", {
    method: "POST",
    headers: { authorization, origin: "https://attacker.example" }
  }));
  assert.equal(response.status, 403);
});

test("placeholder and weak passwords are rejected", async () => {
  process.env.ADMIN_USERNAME = "change-this-admin";
  process.env.ADMIN_PASSWORD = "replace-with-a-long-random-password";
  const response = middleware(new NextRequest("http://localhost:3000/"));
  assert.equal(response.status, 503);
});
