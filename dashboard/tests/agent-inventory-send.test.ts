import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import inventory from "../../client/electron/inventory.js";

const { send } = inventory.__test as {
  send: (serverUrl: string, agentId: string, agentKey: string, inventoryType: string, items: unknown[]) => Promise<any>
};

test("Agent inventory upload sends the authenticated payload and verifies accepted count", async () => {
  let received: any = null;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      received = {
        method: request.method,
        path: request.url,
        key: request.headers["x-agent-key"],
        body: JSON.parse(Buffer.concat(chunks).toString("utf8"))
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, inventoryType: "software", itemCount: 2 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const items = [{ name: "Browser" }, { name: "Editor" }];
    const result = await send(`http://127.0.0.1:${address.port}`, "agent-test", "secret-test-key", "software", items);
    assert.equal(result.itemCount, 2);
    assert.equal(received.method, "POST");
    assert.equal(received.path, "/api/endpoint-inventory");
    assert.equal(received.key, "secret-test-key");
    assert.equal(received.body.agentId, "agent-test");
    assert.equal(received.body.inventoryType, "software");
    assert.equal(received.body.items.length, 2);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Agent inventory upload rejects unconfirmed or impossible accepted counts", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, itemCount: 0 }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await assert.rejects(
      send(`http://127.0.0.1:${address.port}`, "agent-test", "secret-test-key", "software", [{ name: "Browser" }]),
      /invalid accepted item count/
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
