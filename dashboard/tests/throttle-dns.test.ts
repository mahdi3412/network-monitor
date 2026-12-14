import test from "node:test";
import assert from "node:assert/strict";
import { createLimiter, mapInBatches, sleep } from "../lib/throttle";
import { installDnsLimiter } from "../lib/dns-limiter";
import { createComputerDnsCache } from "../lib/computer-dns-cache";

test("limiter never runs more than max tasks at once and finishes everything", async () => {
  const limiter = createLimiter(4);
  let current = 0;
  let peak = 0;
  await Promise.all(
    Array.from({ length: 200 }, () =>
      limiter.run(async () => {
        current++;
        peak = Math.max(peak, current);
        await sleep(1);
        current--;
      })
    )
  );
  assert.equal(peak, 4);
  assert.equal(limiter.active, 0);
  assert.equal(limiter.waiting, 0);
});

test("mapInBatches respects batch size, delay and the stop condition", async () => {
  let current = 0;
  let peak = 0;
  const started = Date.now();
  const results = await mapInBatches(Array.from({ length: 20 }, (_, i) => i), 5, 30, async (x) => {
    current++;
    peak = Math.max(peak, current);
    await sleep(2);
    current--;
    return x * 2;
  });
  assert.equal(peak, 5);
  assert.equal(results.length, 20);
  assert.ok(Date.now() - started >= 90, "three pauses of 30ms between four batches");

  let calls = 0;
  const stopped = await mapInBatches(Array.from({ length: 20 }, (_, i) => i), 5, 0, async (x) => x, () => ++calls > 2);
  assert.equal(stopped.length, 10);
});

test("DNS limiter caps in-flight queries for the module and for Resolver instances, and installs once", async () => {
  let current = 0;
  let peak = 0;
  const slow = async () => {
    current++;
    peak = Math.max(peak, current);
    await sleep(2);
    current--;
    return ["1.2.3.4"];
  };
  const fake: any = { resolve4: slow, resolve: slow, reverse: slow, lookup: slow, Resolver: class {} };
  fake.Resolver.prototype.resolve4 = slow;
  fake.Resolver.prototype.reverse = slow;

  assert.equal(installDnsLimiter(fake, 6), true);
  assert.equal(installDnsLimiter(fake, 6), false);
  await Promise.all([
    ...Array.from({ length: 300 }, () => fake.resolve4("a")),
    ...Array.from({ length: 300 }, () => new fake.Resolver().reverse("1.1.1.1"))
  ]);
  assert.equal(peak, 6);
});

test("computer DNS cache: gentle background refresh, single flight, TTLs", async () => {
  let calls = 0;
  let current = 0;
  let peak = 0;
  let clock = 0;
  const cache = createComputerDnsCache({
    concurrency: 4,
    pauseMs: 1,
    ttlMs: 1000,
    failTtlMs: 200,
    now: () => clock,
    resolve: async (host) => {
      calls++;
      current++;
      peak = Math.max(peak, current);
      await sleep(1);
      current--;
      if (host.startsWith("bad")) throw new Error("NXDOMAIN");
      return ["10.0.0.1"];
    }
  });
  const names = [...Array.from({ length: 100 }, (_, i) => `PC${i}.corp.local`), "bad1.corp.local"];
  const settle = async () => {
    while (cache.refreshing) await sleep(2);
  };

  assert.deepEqual(cache.get("PC1.corp.local"), []);
  assert.equal(cache.refresh(names), true);
  assert.equal(cache.refresh(names), false, "second refresh while one is running is ignored");
  await settle();
  assert.equal(calls, 101);
  assert.equal(peak, 4);
  assert.deepEqual(cache.get("pc1.CORP.local"), ["10.0.0.1"], "lookups are case-insensitive");
  assert.deepEqual(cache.get("bad1.corp.local"), []);

  assert.equal(cache.refresh(names), false, "nothing is stale yet");
  clock = 300;
  assert.equal(cache.refresh(names), true, "failures are retried sooner");
  await settle();
  assert.equal(calls, 102);
  clock = 2000;
  assert.equal(cache.refresh(names), true, "everything is stale after the TTL");
  await settle();
  assert.equal(calls, 203);
});
