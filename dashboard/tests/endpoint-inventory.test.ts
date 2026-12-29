import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { hasUsableInventory, normalizeCollectedAt, normalizeHardware, normalizeSoftware, validAgentKey } from "../lib/endpoint-inventory";

test("hardware inventory keeps supported component types and preserves unknown capacity", () => {
  const rows = normalizeHardware([
    { componentType: "cpu", componentKey: "CPU0", name: "Intel CPU", capacityBytes: null, serialNumber: "A\u0000B", details: { cores: 8 } },
    { componentType: "usb", componentKey: "USB\\VID_1234", name: "USB HID", capacityBytes: null, details: { pnpClass: "HIDClass" } },
    { componentType: "unknown", componentKey: "x", name: "Ignored" }
  ], "2026-12-27T00:00:00.000Z");

  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, "cpu");
  assert.equal(rows[0].key, "CPU0");
  assert.equal(rows[0].capacity, null);
  assert.equal(rows[0].serial, "A B");
  assert.deepEqual(JSON.parse(rows[0].details), { cores: 8 });
  assert.equal(rows[1].type, "usb");
  assert.equal(JSON.parse(rows[1].details).pnpClass, "HIDClass");
});

test("software inventory requires a name and builds a stable fallback key", () => {
  const rows = normalizeSoftware([
    { name: "Browser", version: "12.3", publisher: "Vendor", architecture: "x64" },
    { name: "", version: "1" }
  ], "2026-12-27T00:00:00.000Z");

  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "Browser");
  assert.equal(rows[0].key, "Browser|12.3|Vendor|x64");
});

test("agent inventory authentication compares the stored SHA-256 key hash", () => {
  const key = crypto.randomBytes(24).toString("hex");
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  assert.equal(validAgentKey(key, hash), true);
  assert.equal(validAgentKey(key + "00", hash), false);
  assert.equal(validAgentKey("not-a-key", hash), false);
});

test("empty or fully-invalid inventory snapshots are rejected before replacing stored data", () => {
  assert.equal(hasUsableInventory([]), false);
  assert.equal(hasUsableInventory(normalizeHardware([{ componentType: "unknown" }], "2026-12-27T00:00:00.000Z")), false);
  assert.equal(hasUsableInventory(normalizeSoftware([{ name: "" }], "2026-12-27T00:00:00.000Z")), false);
  assert.equal(hasUsableInventory(normalizeSoftware([{ name: "Browser" }], "2026-12-27T00:00:00.000Z")), true);
});

test("inventory collection timestamps cannot be pushed into the future by an agent clock", () => {
  const now = Date.parse("2026-12-28T12:00:00.000Z");
  assert.equal(normalizeCollectedAt("2026-12-28T11:00:00.000Z", now), "2026-12-28T11:00:00.000Z");
  assert.equal(normalizeCollectedAt("2027-01-01T00:00:00.000Z", now), "2026-12-28T12:00:00.000Z");
  assert.equal(normalizeCollectedAt("not-a-date", now), "2026-12-28T12:00:00.000Z");
  assert.equal(normalizeCollectedAt(undefined, now), "2026-12-28T12:00:00.000Z");
});
