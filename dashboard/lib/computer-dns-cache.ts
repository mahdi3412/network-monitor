import dns from "node:dns/promises";
import { sleep } from "./throttle";

// نگاشت «نام DNS کامپیوتر ← IP» برای تطبیق کامپیوترهای AD با میزبان‌های شبکه.
// قبلاً هر درخواست `/api/network-hosts` (هر ۱۰ ثانیه) برای همه کامپیوترهای AD پرسش DNS می‌فرستاد؛
// حالا نتیجه کش می‌شود و تازه‌سازی فقط در پس‌زمینه، تک‌نخی و کند انجام می‌شود.

export type DnsResolveFn = (hostname: string) => Promise<string[]>;

type Options = {
  resolve: DnsResolveFn;
  concurrency?: number;
  pauseMs?: number;
  ttlMs?: number;
  failTtlMs?: number;
  now?: () => number;
};

export function createComputerDnsCache(options: Options) {
  const {
    resolve,
    concurrency = 8,
    pauseMs = 25,
    ttlMs = 6 * 60 * 60 * 1000,
    failTtlMs = 30 * 60 * 1000,
    now = Date.now
  } = options;

  const cache = new Map<string, { ips: string[]; at: number }>();
  let refreshing = false;

  const key = (hostname: string) => hostname.trim().toLowerCase();
  const isFresh = (entry: { ips: string[]; at: number } | undefined) =>
    !!entry && now() - entry.at < (entry.ips.length ? ttlMs : failTtlMs);

  return {
    get(hostname: string): string[] {
      return cache.get(key(hostname))?.ips ?? [];
    },

    // تازه‌سازی پس‌زمینه؛ اگر کاری در جریان باشد یا چیزی کهنه نباشد false برمی‌گرداند
    refresh(hostnames: string[]): boolean {
      if (refreshing) return false;
      const stale = Array.from(new Set(hostnames.map(key).filter(Boolean))).filter((name) => !isFresh(cache.get(name)));
      if (!stale.length) return false;

      refreshing = true;
      (async () => {
        try {
          for (let i = 0; i < stale.length; i += concurrency) {
            await Promise.all(
              stale.slice(i, i + concurrency).map(async (name) => {
                let ips: string[] = [];
                try {
                  ips = await resolve(name);
                } catch {
                  ips = [];
                }
                cache.set(name, { ips, at: now() });
              })
            );
            if (i + concurrency < stale.length) await sleep(pauseMs);
          }
        } finally {
          refreshing = false;
        }
      })();
      return true;
    },

    get refreshing() {
      return refreshing;
    },
    get size() {
      return cache.size;
    }
  };
}

// سرور DNS اکتیودایرکتوری (از AD_URLS) به‌عنوان جایگزین وقتی DNS سیستم نام را نمی‌شناسد
type AdResolver = InstanceType<typeof dns.Resolver>;
let adResolverPromise: Promise<AdResolver | null> | null = null;
function getAdResolver(): Promise<AdResolver | null> {
  if (adResolverPromise) return adResolverPromise;
  adResolverPromise = (async () => {
    const first = String(process.env.AD_URLS || "").split(/[\s,;]+/).filter(Boolean)[0] || "";
    const host = first.replace(/^ldaps?:\/\//i, "").replace(/[/:].*$/, "");
    if (!host) return null;
    try {
      const server = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : (await dns.resolve4(host))[0];
      if (!server) return null;
      const resolver = new dns.Resolver();
      resolver.setServers([server]);
      return resolver;
    } catch {
      return null;
    }
  })();
  return adResolverPromise;
}

async function resolveComputer(hostname: string): Promise<string[]> {
  let ips: string[] = [];
  try {
    ips = await dns.resolve4(hostname);
  } catch {}
  if (!ips.length) {
    const resolver = await getAdResolver();
    if (resolver) {
      try {
        ips = await resolver.resolve4(hostname);
      } catch {}
    }
  }
  return Array.from(new Set(ips));
}

export const computerDnsCache = createComputerDnsCache({ resolve: resolveComputer });
