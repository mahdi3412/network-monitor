import test from "node:test";
import assert from "node:assert/strict";
import { mergeProbeResultsWithArp } from "../lib/discovery-utils";

test("ARP fallback includes probed hosts that block ICMP without including unrelated cached neighbours", () => {
  const results = [
    { ip: "192.0.2.10", latencyMs: 4 },
    { ip: "192.0.2.11", latencyMs: null },
    { ip: "192.0.2.12", latencyMs: null }
  ];
  const arp = new Map([
    ["192.0.2.11", "00:11:22:33:44:55"],
    ["192.0.2.99", "00:11:22:33:44:99"]
  ]);

  assert.deepEqual(mergeProbeResultsWithArp(results, arp), [
    { ip: "192.0.2.10", latencyMs: 4 },
    { ip: "192.0.2.11", latencyMs: null }
  ]);
});
