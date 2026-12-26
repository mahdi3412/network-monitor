import test from "node:test";
import assert from "node:assert/strict";
import { mapInBatches } from "../lib/throttle";
import { planRanges, scanConfig, type ScanConfig } from "../lib/scan-config";

const baseConfig: ScanConfig = {
  enabled: false,
  profile: "passive",
  maxHostsPerRange: 1022,
  maxTotalHosts: 508,
  parallelPings: 8,
  batchDelayMs: 0,
  includeRouted: false,
  maxMinutes: 20,
  intervalSeconds: 900
};

test("scan configuration clamps concurrency, host limits and interval to safe bounds", () => {
  const config = scanConfig({
    NETWORK_SCAN_PARALLEL: "999",
    NETWORK_SCAN_MAX_HOSTS_PER_RANGE: "99999",
    NETWORK_SCAN_MAX_TOTAL_HOSTS: "-1",
    NETWORK_SCAN_INTERVAL_SECONDS: "1",
    NETWORK_SCAN_MAX_MINUTES: "999"
  });

  assert.equal(config.parallelPings, 64);
  assert.equal(config.maxHostsPerRange, 8190);
  assert.equal(config.maxTotalHosts, 2);
  assert.equal(config.intervalSeconds, 300);
  assert.equal(config.maxMinutes, 240);
});

test("scan planner respects the total-host cap and does not include routed ranges by default", () => {
  const plan = planRanges({
    onLink: ["10.20.0.0/24"],
    configured: ["10.20.1.0/24", "10.30.0.0/16"],
    routed: ["10.20.2.0/24"]
  }, baseConfig);

  assert.deepEqual(plan.ranges.map((range) => range.subnet), ["10.20.0.0/24", "10.20.1.0/24"]);
  assert.equal(plan.totalHosts, 508);
  assert.ok(plan.skipped.some((range) => range.subnet === "10.30.0.0/16" && range.reason === "too-large"));
  assert.ok(!plan.ranges.some((range) => range.subnet === "10.20.2.0/24"));
});

test("batch runner finishes the active batch but starts no later batch after cancellation", async () => {
  let stop = false;
  const started: number[] = [];

  const result = await mapInBatches([1, 2, 3, 4, 5], 2, 0, async (value) => {
    started.push(value);
    if (value === 1) stop = true;
    return value * 10;
  }, () => stop);

  assert.deepEqual(started.sort(), [1, 2]);
  assert.deepEqual(result.sort(), [10, 20]);
});
