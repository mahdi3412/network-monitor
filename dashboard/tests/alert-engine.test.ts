import test from "node:test";
import assert from "node:assert/strict";
import { matchesRule, metricValue } from "../lib/alert-engine";

test("alert metrics: calculate RAM and disk percentages only from complete samples", () => {
  assert.equal(metricValue({metric:"cpu_percent"},{cpuPercent:91.2}),91.2);
  assert.equal(metricValue({metric:"memory_percent"},{memoryTotalBytes:1600,memoryUsedBytes:1200}),75);
  assert.equal(metricValue({metric:"disk_free_percent"},{diskTotalBytes:1000,diskFreeBytes:90}),9);
  assert.equal(metricValue({metric:"memory_percent"},{memoryTotalBytes:0,memoryUsedBytes:10}),null);
  assert.equal(metricValue({metric:"disk_free_percent"},{diskTotalBytes:1000}),null);
  assert.equal(metricValue({metric:"cpu_percent"},{cpuPercent:null}),null);
});

test("alert operators: boundaries are deterministic and unsupported operators fail closed", () => {
  assert.equal(matchesRule(91,">",90),true);
  assert.equal(matchesRule(90,">",90),false);
  assert.equal(matchesRule(90,">=",90),true);
  assert.equal(matchesRule(9,"<",10),true);
  assert.equal(matchesRule(10,"<",10),false);
  assert.equal(matchesRule(10,"=",10),true);
  assert.equal(matchesRule(10,"DROP TABLE",10),false);
});
