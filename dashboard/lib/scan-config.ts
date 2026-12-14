// تنظیمات و برنامه‌ریزی اسکن شبکه. این فایل فقط محاسبه می‌کند و هیچ بسته‌ای به شبکه نمی‌فرستد.
//
// اصل طراحی: اسکن باید «امن» باشد. پیش‌فرض‌ها طوری‌اند که روی یک شبکه اداری بزرگ
// الگوی شبیه حمله (پویش گسترده پورت، هزاران ping، ورود به ده‌ها ماشین) ایجاد نشود.

export type ScanProfile = "passive" | "light" | "full";

export type ScanConfig = {
  enabled: boolean;          // اسکن خودکار دوره‌ای (پیش‌فرض خاموش)
  profile: ScanProfile;      // passive: فقط جدول ARP | light: ping + DNS | full: light + پورت و SNMP
  maxHostsPerRange: number;  // بزرگ‌ترین محدوده مجاز (پیش‌فرض /22 = ۱۰۲۲ میزبان)
  maxTotalHosts: number;     // سقف کل میزبان‌ها در یک اسکن
  parallelPings: number;     // تعداد ping هم‌زمان
  batchDelayMs: number;      // مکث بین دسته‌ها
  includeRouted: boolean;    // اسکن زیرشبکه‌های پشت مسیریاب (route table)
  maxMinutes: number;        // سقف زمان یک اسکن
  intervalSeconds: number;   // فاصله اسکن خودکار
};

type Env = Record<string, string | undefined>;

const isTrue = (value: string | undefined) => ["1", "true", "yes", "on"].includes(String(value || "").toLowerCase());

function intEnv(env: Env, name: string, fallback: number, min: number, max: number) {
  const value = Number(env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function scanConfig(env: Env = process.env): ScanConfig {
  const raw = String(env.NETWORK_SCAN_PROFILE || "light").toLowerCase();
  const profile: ScanProfile = raw === "passive" || raw === "full" ? raw : "light";
  return {
    enabled: isTrue(env.NETWORK_SCAN_ENABLED),
    profile,
    maxHostsPerRange: intEnv(env, "NETWORK_SCAN_MAX_HOSTS_PER_RANGE", 1022, 2, 8190),
    maxTotalHosts: intEnv(env, "NETWORK_SCAN_MAX_TOTAL_HOSTS", 4096, 2, 65534),
    parallelPings: intEnv(env, "NETWORK_SCAN_PARALLEL", 8, 1, 64),
    batchDelayMs: intEnv(env, "NETWORK_SCAN_BATCH_DELAY_MS", 250, 0, 5000),
    includeRouted: isTrue(env.NETWORK_SCAN_INCLUDE_ROUTED),
    maxMinutes: intEnv(env, "NETWORK_SCAN_MAX_MINUTES", 20, 1, 240),
    intervalSeconds: intEnv(env, "NETWORK_SCAN_INTERVAL_SECONDS", 900, 300, 86400)
  };
}

/* ---------- محاسبات CIDR ---------- */

export function ipToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

export function intToIp(value: number): string {
  return [Math.floor(value / 16777216) % 256, Math.floor(value / 65536) % 256, Math.floor(value / 256) % 256, value % 256].join(".");
}

export type CidrInfo = { network: number; broadcast: number; prefix: number; hosts: number; subnet: string };

export function cidrInfo(cidr: string): CidrInfo | null {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(String(cidr).trim());
  if (!match) return null;
  const ip = ipToInt(match[1]);
  const prefix = Number(match[2]);
  if (ip === null || prefix < 8 || prefix > 30) return null;
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ip / size) * size;
  return { network, broadcast: network + size - 1, prefix, hosts: size - 2, subnet: `${intToIp(network)}/${prefix}` };
}

/* ---------- برنامه اسکن ---------- */

export type PlannedRange = { subnet: string; hosts: number; source: "server" | "configured" | "routed" };
export type SkippedRange = { subnet: string; reason: "invalid" | "too-large" | "covered" | "total-limit" };
export type RangePlan = { ranges: PlannedRange[]; skipped: SkippedRange[]; totalHosts: number };
export type ScanPlan = RangePlan & { enabled: boolean; profile: ScanProfile };

const PRIORITY = { server: 0, configured: 1, routed: 2 } as const;

export function planRanges(
  input: { onLink: string[]; configured: string[]; routed: string[] },
  cfg: ScanConfig
): RangePlan {
  type Candidate = { info: CidrInfo; source: PlannedRange["source"] };
  const skipped: SkippedRange[] = [];
  const seen = new Set<string>();
  const candidates: Candidate[] = [];

  const add = (list: string[], source: PlannedRange["source"]) => {
    for (const cidr of list) {
      const info = cidrInfo(cidr);
      if (!info) {
        skipped.push({ subnet: String(cidr), reason: "invalid" });
        continue;
      }
      if (seen.has(info.subnet)) continue;
      seen.add(info.subnet);
      if (info.hosts > cfg.maxHostsPerRange) {
        skipped.push({ subnet: info.subnet, reason: "too-large" });
        continue;
      }
      candidates.push({ info, source });
    }
  };

  add(input.onLink, "server");
  add(input.configured, "configured");
  if (cfg.includeRouted) add(input.routed, "routed");

  // اگر محدوده‌ای داخل محدوده بزرگ‌تری باشد، دوباره اسکن نمی‌شود
  const kept: Candidate[] = [];
  for (const candidate of [...candidates].sort((a, b) => b.info.hosts - a.info.hosts)) {
    const inside = kept.some((k) => candidate.info.network >= k.info.network && candidate.info.broadcast <= k.info.broadcast);
    if (inside) skipped.push({ subnet: candidate.info.subnet, reason: "covered" });
    else kept.push(candidate);
  }

  // سقف کل میزبان‌ها به ترتیب اولویت: شبکه خود سرور، تنظیم‌شده توسط مدیر، سپس مسیریابی‌شده
  kept.sort((a, b) => PRIORITY[a.source] - PRIORITY[b.source] || a.info.network - b.info.network);
  const ranges: PlannedRange[] = [];
  let totalHosts = 0;
  for (const candidate of kept) {
    if (totalHosts + candidate.info.hosts > cfg.maxTotalHosts) {
      skipped.push({ subnet: candidate.info.subnet, reason: "total-limit" });
      continue;
    }
    totalHosts += candidate.info.hosts;
    ranges.push({ subnet: candidate.info.subnet, hosts: candidate.info.hosts, source: candidate.source });
  }

  return { ranges, skipped, totalHosts };
}
