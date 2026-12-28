import { execFile } from "child_process";
import { promisify } from "util";
import os from "os";

const execFileAsync = promisify(execFile);

function ipv4ToInt(ip: string) {
  return ip.split(".").reduce((n, octet) => (n << 8) + Number(octet), 0) >>> 0;
}

function intToIpv4(value: number) {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

function maskToPrefix(mask: string) {
  const bits = mask.split(".").map(Number);
  if (bits.length !== 4 || bits.some((n) => n < 0 || n > 255)) return null;
  let binary = "";
  for (const n of bits) binary += n.toString(2).padStart(8, "0");
  const firstZero = binary.indexOf("0");
  if (firstZero === -1) return 32;
  if (binary.slice(firstZero).includes("1")) return null;
  return firstZero;
}

function normalize(ip: string, prefix: number) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || prefix < 1 || prefix > 32) return null;
  const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIpv4((ipv4ToInt(ip) & mask) >>> 0) + "/" + prefix;
}

// کارت‌های مجازی/VPN (Hyper-V، WSL، VMware، Docker، ...) هیچ‌وقت هدف اسکن نیستند
const VIRTUAL_NAME = /vethernet|vmware|virtualbox|vbox|hyper-v|loopback|hamachi|tap-|tailscale|wireguard|zerotier|docker|wsl|bluetooth|npcap/i;
const VIRTUAL_OUI = ["00:50:56", "00:0c:29", "00:05:69", "00:15:5d", "08:00:27", "0a:00:27"];

function isVirtualInterface(name: string, mac: string | undefined) {
  const lower = String(mac || "").toLowerCase();
  return VIRTUAL_NAME.test(name) || VIRTUAL_OUI.some((prefix) => lower.startsWith(prefix));
}

// زیرشبکه‌ای که خود سرور مستقیماً در آن است (کارت‌های فیزیکی، بدون link-local)
function detectOnLink(): string[] {
  const values = new Set<string>();
  for (const [name, items] of Object.entries(os.networkInterfaces())) {
    for (const iface of items || []) {
      if (iface.family !== "IPv4" || iface.internal || !iface.address || !iface.netmask) continue;
      if (iface.address.startsWith("169.254.") || isVirtualInterface(name, iface.mac)) continue;
      const prefix = maskToPrefix(iface.netmask);
      if (prefix != null && prefix >= 8 && prefix <= 30) {
        const subnet = normalize(iface.address, prefix);
        if (subnet) values.add(subnet);
      }
    }
  }
  return Array.from(values);
}

// زیرشبکه‌هایی که فقط از طریق یک gateway در جدول مسیریابی هستند (اسکن‌شان پیش‌فرض خاموش است)
async function detectRouted(): Promise<string[]> {
  const values = new Set<string>();
  try {
    if (process.platform === "win32") {
      const { stdout } = await execFileAsync("route", ["print", "-4"], { windowsHide: true, timeout: 3000 });
      for (const line of String(stdout || "").split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+\d+$/);
        if (!m || m[1] === "0.0.0.0") continue;
        const prefix = maskToPrefix(m[2]);
        if (prefix == null || prefix < 16 || prefix > 30) continue;
        const subnet = normalize(m[1], prefix);
        if (subnet) values.add(subnet);
      }
    } else {
      const { stdout } = await execFileAsync("ip", ["-4", "route"], { timeout: 3000 });
      for (const line of String(stdout || "").split(/\r?\n/)) {
        if (!/\svia\s/.test(line)) continue;
        const m = line.trim().match(/^(\d+\.\d+\.\d+\.\d+\/\d+)\b/);
        if (!m) continue;
        const [ip, prefixText] = m[1].split("/");
        const prefix = Number(prefixText);
        if (prefix >= 16 && prefix <= 30) {
          const subnet = normalize(ip, prefix);
          if (subnet) values.add(subnet);
        }
      }
    }
  } catch {}
  return Array.from(values);
}

export function parseDefaultGatewayIps(platform: string, output: string): string[] {
  const gateways = new Set<string>();
  for (const line of String(output || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = platform === "win32"
      ? trimmed.match(/^0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+\d+\.\d+\.\d+\.\d+\s+\d+$/)
      : trimmed.match(/^default\s+via\s+(\d+\.\d+\.\d+\.\d+)\b/);
    const ip = match?.[1] || "";
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split(".").every((part) => Number(part) <= 255) && ip !== "0.0.0.0") {
      gateways.add(ip);
    }
  }
  return Array.from(gateways);
}

let cachedGateways: { at: number; ips: string[] } | null = null;

export async function detectDefaultGatewayIps(): Promise<string[]> {
  if (cachedGateways && Date.now() - cachedGateways.at < 60_000) return cachedGateways.ips;
  try {
    const executable = process.platform === "win32" ? "route" : "ip";
    const args = process.platform === "win32" ? ["print", "-4"] : ["-4", "route"];
    const { stdout } = await execFileAsync(executable, args, { windowsHide: true, timeout: 3000 });
    const ips = parseDefaultGatewayIps(process.platform, String(stdout || ""));
    cachedGateways = { at: Date.now(), ips };
    return ips;
  } catch {
    cachedGateways = { at: Date.now(), ips: [] };
    return [];
  }
}

const byAddress = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

// دیده‌بانی محدوده‌ها چند بار در دقیقه صدا زده می‌شود (صفحه هر ۱۰ ثانیه)؛ نتیجه ۶۰ ثانیه کش می‌شود
let cached: { at: number; onLink: string[]; routed: string[] } | null = null;

export async function detectServerRanges(): Promise<{ onLink: string[]; routed: string[] }> {
  if (!cached || Date.now() - cached.at > 60_000) {
    const onLink = detectOnLink();
    const routed = (await detectRouted()).filter((subnet) => !onLink.includes(subnet));
    cached = { at: Date.now(), onLink: onLink.sort(byAddress), routed: routed.sort(byAddress) };
  }
  return { onLink: cached.onLink, routed: cached.routed };
}

// برای فهرست محدوده‌ها در داشبورد: شبکه خود سرور + شبکه‌های پشت مسیریاب
export async function detectServerIpv4Ranges(): Promise<string[]> {
  const { onLink, routed } = await detectServerRanges();
  return [...onLink, ...routed].sort(byAddress);
}
