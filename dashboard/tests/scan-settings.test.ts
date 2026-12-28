import test from "node:test";
import assert from "node:assert/strict";
import { normalizeScanSettings } from "../lib/scan-settings";

test("persisted scan settings are normalized and clamped to safe limits", () => {
  const settings = normalizeScanSettings({
    enabled: true,
    profile: "FULL",
    maxHostsPerRange: 99999,
    maxTotalHosts: 999999,
    parallelPings: 999,
    batchDelayMs: -10,
    includeRouted: true,
    maxMinutes: 999,
    intervalSeconds: 1
  }, {});

  assert.equal(settings.enabled, true);
  assert.equal(settings.profile, "full");
  assert.equal(settings.maxHostsPerRange, 8190);
  assert.equal(settings.maxTotalHosts, 65534);
  assert.equal(settings.parallelPings, 64);
  assert.equal(settings.batchDelayMs, 0);
  assert.equal(settings.includeRouted, true);
  assert.equal(settings.maxMinutes, 240);
  assert.equal(settings.intervalSeconds, 300);
});

test("persisted settings preserve explicit false values and fall back from invalid profiles", () => {
  const settings = normalizeScanSettings({
    enabled: false,
    includeRouted: false,
    profile: "unsafe"
  }, {
    NETWORK_SCAN_ENABLED: "true",
    NETWORK_SCAN_INCLUDE_ROUTED: "true",
    NETWORK_SCAN_PROFILE: "full"
  });

  assert.equal(settings.enabled, false);
  assert.equal(settings.includeRouted, false);
  assert.equal(settings.profile, "light");
});
