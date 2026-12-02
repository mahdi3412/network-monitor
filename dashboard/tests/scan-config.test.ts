import test from "node:test";
import assert from "node:assert/strict";
import { cidrInfo, intToIp, planRanges, scanConfig } from "../lib/scan-config";

const defaults = scanConfig({});
const plan = (input: { onLink?: string[]; configured?: string[]; routed?: string[] }, env: Record<string, string> = {}) =>
  planRanges({ onLink: [], configured: [], routed: [], ...input }, scanConfig(env));

test("defaults are conservative: auto scan off, light profile, routed subnets excluded", () => {
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.profile, "light");
  assert.equal(defaults.includeRouted, false);
  assert.equal(defaults.maxHostsPerRange, 1022);
  assert.equal(defaults.parallelPings, 8);
});

test("environment overrides are clamped and validated", () => {
  const cfg = scanConfig({ NETWORK_SCAN_ENABLED: "true", NETWORK_SCAN_PROFILE: "FULL", NETWORK_SCAN_PARALLEL: "999", NETWORK_SCAN_INTERVAL_SECONDS: "5" });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.profile, "full");
  assert.equal(cfg.parallelPings, 64);
  assert.equal(cfg.intervalSeconds, 300);
  assert.equal(scanConfig({ NETWORK_SCAN_PROFILE: "nuke" }).profile, "light");
});

test("cidrInfo normalises and rejects bad input", () => {
  assert.deepEqual(cidrInfo("10.1.2.77/24"), { network: 167838208, broadcast: 167838463, prefix: 24, hosts: 254, subnet: "10.1.2.0/24" });
  for (const bad of ["10.0.0.0/31", "10.0.0.0/33", "abc", "300.1.1.1/24", "10.0.0.0/7"]) assert.equal(cidrInfo(bad), null, bad);
  assert.equal(intToIp(167772161), "10.0.0.1");
});

test("only the server's own subnet is planned by default; routed subnets are ignored", () => {
  const result = plan({ onLink: ["10.0.0.0/24"], routed: ["10.9.0.0/24", "10.8.0.0/24"] });
  assert.deepEqual(result.ranges.map((r) => r.subnet), ["10.0.0.0/24"]);
  assert.equal(result.totalHosts, 254);
});

test("routed subnets are planned only when explicitly enabled", () => {
  const result = plan({ onLink: ["10.0.0.0/24"], routed: ["10.9.0.0/24"] }, { NETWORK_SCAN_INCLUDE_ROUTED: "1" });
  assert.deepEqual(result.ranges.map((r) => `${r.subnet}:${r.source}`), ["10.0.0.0/24:server", "10.9.0.0/24:routed"]);
});

test("a big corporate /16 is skipped, an explicit /24 inside it is not", () => {
  const result = plan({ onLink: ["10.20.0.0/16"], configured: ["10.20.5.0/24"] });
  assert.deepEqual(result.ranges.map((r) => r.subnet), ["10.20.5.0/24"]);
  assert.deepEqual(result.skipped, [{ subnet: "10.20.0.0/16", reason: "too-large" }]);
});

test("ranges inside a larger planned range are not scanned twice; duplicates and invalid input are reported", () => {
  const nested = plan({ onLink: ["10.0.0.0/22"], configured: ["10.0.1.0/24", "10.0.3.0/25", "192.168.5.0/24"] });
  assert.deepEqual(nested.ranges.map((r) => r.subnet).sort(), ["10.0.0.0/22", "192.168.5.0/24"]);
  assert.deepEqual(nested.skipped.map((s) => `${s.subnet}:${s.reason}`).sort(), ["10.0.1.0/24:covered", "10.0.3.0/25:covered"]);

  const messy = plan({ onLink: ["10.0.0.0/24", "10.0.0.9/24"], configured: ["nope", "10.0.0.0/24"] });
  assert.deepEqual(messy.ranges.map((r) => r.subnet), ["10.0.0.0/24"]);
  assert.deepEqual(messy.skipped, [{ subnet: "nope", reason: "invalid" }]);
});

test("the total host cap keeps higher-priority ranges first", () => {
  const result = plan({ onLink: ["10.0.0.0/24"], configured: ["10.1.0.0/24", "10.2.0.0/24"] }, { NETWORK_SCAN_MAX_TOTAL_HOSTS: "600" });
  assert.deepEqual(result.ranges.map((r) => r.subnet), ["10.0.0.0/24", "10.1.0.0/24"]);
  assert.deepEqual(result.skipped, [{ subnet: "10.2.0.0/24", reason: "total-limit" }]);
});

test("the per-range limit can be raised deliberately", () => {
  assert.equal(plan({ onLink: ["10.20.0.0/20"] }).ranges.length, 0);
  assert.equal(plan({ onLink: ["10.20.0.0/20"] }, { NETWORK_SCAN_MAX_HOSTS_PER_RANGE: "4094" }).ranges.length, 1);
});
