import dnsPromises from "node:dns/promises";
import { createLimiter } from "./throttle";

// شبکه ایمنی سراسری: کل پروسه سرور هیچ‌وقت بیش از `max` پرسش DNS هم‌زمان نمی‌فرستد.
// (قبلاً چند مسیر هزاران پرسش DNS را هم‌زمان می‌فرستادند و شبکه را از کار می‌انداختند.)
// با جایگزین کردن توابع resolve/reverse روی ماژول و Resolver اعمال می‌شود؛ کد فراخوان تغییری نمی‌کند.

const LIMITED = ["resolve", "resolve4", "resolve6", "reverse"] as const;
const FLAG = Symbol.for("networkMonitor.dnsLimiterInstalled");

type Target = Record<string, any> & { Resolver?: { prototype: Record<string, any> } };

export function installDnsLimiter(target: Target = dnsPromises as unknown as Target, max = 16) {
  if ((target as any)[FLAG]) return false;
  (target as any)[FLAG] = true;

  const limiter = createLimiter(max);

  for (const name of LIMITED) {
    const original = target[name];
    if (typeof original === "function") {
      target[name] = (...args: unknown[]) => limiter.run(() => original.apply(target, args));
    }
    const proto = target.Resolver?.prototype;
    const originalMethod = proto?.[name];
    if (proto && typeof originalMethod === "function") {
      proto[name] = function (this: unknown, ...args: unknown[]) {
        return limiter.run(() => originalMethod.apply(this, args));
      };
    }
  }
  return true;
}
