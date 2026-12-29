import { execFile } from "child_process";
import { promisify } from "util";
import net from "node:net";
import tls from "node:tls";
import dns from "node:dns/promises";
import { all, initDb, run, runWithId } from "./db";
import { configuredNetworkRanges, persistedConfiguredNetworkRanges } from "./network-ranges";
import { detectDefaultGatewayIps, detectServerRanges } from "./server-network";
import { cidrInfo, intToIp, ipToInt, planRanges, type ScanConfig, type ScanPlan } from "./scan-config";
import { mapInBatches, sleep } from "./throttle";
import { classifyDevice, lookupMacVendor, mergeProbeResultsWithArp, parseServiceBanner, preserveServiceVersionEvidence, stableMacIdentity, type ServiceVersionEvidence } from "./discovery-utils";
import { getEffectiveScanConfig } from "./scan-settings";
import { buildDeviceDiscoveryEvent } from "./device-alerts";
import { discoverMdns, discoverSsdp, enumerateInterfaces, getDhcpLeases, getIpv6NeighborTable, type DhcpLease } from "./local-discovery";
import { discoverSnmpSwitch } from "./snmp-switch-discovery";

// اسکن شبکه سمت سرور — طراحی «امن»:
 //  - passive: جدول ARP/DNS و IPv6 Neighbor Cache؛ DHCP Lease فقط در صورت تنظیم مجاز
 //  - light (پیش‌فرض): ICMP با نرخ پایین، DNS معکوس، NetBIOS و یک درخواست محدود mDNS/SSDP
 //  - full: light + TCP Connect و پورت‌های منتخب + SNMP v2c فقط خواندنی (اختیاری)
// هیچ روشی که با حساب کاربری سرور به ماشین‌ها وارد شود (WMI، CIM، net view، query user) اجرا نمی‌شود.

const execFileAsync = promisify(execFile);
const SERVER_ID = "__server__";
const CHUNK = 64;

// وضعیت در globalThis تا با HMR در حالت dev دو اسکن هم‌زمان اجرا نشود
type ScanProgress = {
  phase: "idle" | "planning" | "scanning" | "completed" | "cancelled" | "timed-out" | "error";
  currentRange: string | null;
  completedRanges: number;
  totalRanges: number;
  scannedHosts: number;
  totalHosts: number;
  discoveredHosts: number;
  errors: number;
  percent: number;
};
const emptyProgress = (): ScanProgress => ({
  phase: "idle", currentRange: null, completedRanges: 0, totalRanges: 0,
  scannedHosts: 0, totalHosts: 0, discoveredHosts: 0, errors: 0, percent: 0
});
const state = ((globalThis as any).__networkMonitorScan ??= {
  scanning: false, startedAt: null, cancelRequested: false, progress: emptyProgress()
}) as {
  scanning: boolean;
  startedAt: string | null;
  cancelRequested: boolean;
  progress: ScanProgress;
};
state.progress ??= emptyProgress();
state.progress.errors ??= 0;

const tcpPorts = [
  { port: 445, name: "SMB" },
  { port: 139, name: "NETBIOS" },
  { port: 135, name: "RPC" },
  { port: 3389, name: "RDP" },
  { port: 5985, name: "WINRM" },
  { port: 5986, name: "WINRMS" },
  { port: 80, name: "HTTP" },
  { port: 443, name: "HTTPS" },
  { port: 22, name: "SSH" },
  { port: 9100, name: "Printer" },
  { port: 631, name: "IPP" },
  { port: 515, name: "LPD" },
  { port: 554, name: "RTSP" },
  { port: 5060, name: "SIP" },
  { port: 21, name: "FTP" },
  { port: 23, name: "TELNET" },
  { port: 25, name: "SMTP" },
  { port: 110, name: "POP3" },
  { port: 143, name: "IMAP" },
  { port: 389, name: "LDAP" },
  { port: 3306, name: "MYSQL" },
  { port: 5432, name: "POSTGRES" },
  { port: 6379, name: "REDIS" },
  { port: 8080, name: "HTTP-ALT" },
  { port: 8443, name: "HTTPS-ALT" },
  { port: 1433, name: "MSSQL" },
  { port: 5000, name: "NAS" },
  { port: 5001, name: "NAS" }
];

const tcpDiscoveryPorts = [22, 80, 443, 445];

/* ---------- پروب‌ها ---------- */

async function ping(ip: string) {
  const args = process.platform === "win32" ? ["-n", "1", "-w", "500", ip] : ["-c", "1", "-W", "1", ip];
  const started = Date.now();
  try {
    await execFileAsync("ping", args, { windowsHide: true, timeout: process.platform === "win32" ? 1700 : 1800 });
    return Date.now() - started;
  } catch {
    return null;
  }
}

async function reverseLookup(ip: string) {
  try {
    const names = await Promise.race([dns.reverse(ip), sleep(1500).then(() => [] as string[])]);
    return String(names[0] || "").replace(/\.$/, "");
  } catch {
    return "";
  }
}

async function getArpTable() {
  const result = new Map<string, string>();
  try {
    if (process.platform === "win32") {
      const { stdout } = await execFileAsync("arp", ["-a"], { windowsHide: true, timeout: 3000 });
      for (const line of String(stdout || "").split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 3 || !/^\d+\.\d+\.\d+\.\d+$/.test(parts[0])) continue;
        if (parts[2].toLowerCase() !== "dynamic") continue;
        if (!/^[0-9a-f]{2}([-:][0-9a-f]{2}){5}$/i.test(parts[1])) continue;
        result.set(parts[0], parts[1].replace(/-/g, ":").toLowerCase());
      }
    } else {
      const { stdout } = await execFileAsync("ip", ["neigh"], { timeout: 3000 });
      for (const line of String(stdout || "").split(/\r?\n/)) {
        const match = line.match(/^(\d+\.\d+\.\d+\.\d+)\s+.*?lladdr\s+([0-9a-f:]{17})\s+(?:router\s+)?(REACHABLE|STALE|DELAY|PROBE)\b/i);
        if (match) result.set(match[1], match[2].toLowerCase());
      }
    }
  } catch {}
  return result;
}

// نام NetBIOS (UDP 137) — همان کاری که ویندوز با «ping -a» می‌کند؛ فقط وقتی DNS نام را نداشت
async function getNetbiosIdentity(ip: string) {
  if (process.platform !== "win32") return { hostname: "", username: "", mac: "" };
  try {
    const { stdout } = await execFileAsync("nbtstat", ["-A", ip], { windowsHide: true, timeout: 3000, maxBuffer: 1024 * 1024 });
    let hostname = "";
    let serverName = "";
    let username = "";
    let mac = "";
    for (const line of String(stdout || "").split(/\r?\n/)) {
      const macMatch = line.match(/MAC\s+Address\s*=\s*([0-9a-f]{2}(?:[-:][0-9a-f]{2}){5})/i);
      if (macMatch?.[1]) mac = macMatch[1].replace(/-/g, ":").toLowerCase();
      const match = line.trim().match(/^(\S+)\s+<([0-9a-f]{2})>\s+(UNIQUE|GROUP)\b/i);
      if (!match) continue;
      const suffix = match[2].toLowerCase();
      const unique = match[3].toUpperCase() === "UNIQUE";
      if (!hostname && suffix === "00" && unique) hostname = match[1].trim();
      // بعضی ویندوزها رکورد <00> را نمی‌دهند؛ رکورد <20> UNIQUE نام کامپیوتر است
      if (!serverName && suffix === "20" && unique) serverName = match[1].trim();
      if (!username && suffix === "03" && unique) username = match[1].trim();
    }
    return { hostname: hostname || serverName, username, mac };
  } catch {
    return { hostname: "", username: "", mac: "" };
  }
}

async function probePort(ip: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    try {
      socket.connect(port, ip);
    } catch {
      finish(false);
    }
  });
}

// فقط در پروفایل full؛ پورت‌ها چهارتا‌چهارتا بررسی می‌شوند، نه همه با هم
async function tcpProbe(ip: string, ports = tcpPorts) {
  const open = await mapInBatches(ports, 4, 0, async ({ port, name }) => ({ name, open: await probePort(ip, port) }));
  return open.filter((item) => item.open).map((item) => item.name);
}

async function tcpConnectDiscovery(ip: string) {
  const open = await mapInBatches(tcpDiscoveryPorts, 2, 0, async (port) => ({ port, open: await probePort(ip, port) }));
  return open.some((item) => item.open);
}

async function readServiceBanner(ip: string, port: number, request = ""): Promise<string> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let buffer = Buffer.alloc(0);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(buffer.toString("utf8").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").slice(0, 512));
    };
    const timer = setTimeout(finish, 1200);
    socket.setTimeout(1200);
    socket.once("connect", () => { if (request) socket.write(request); });
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]).subarray(0, 512);
      const text = buffer.toString("utf8");
      if ((!request && text.includes("\n")) || (request && (text.includes("\r\n\r\n") || text.includes("\n\n"))) || buffer.length >= 512) finish();
    });
    socket.once("timeout", finish);
    socket.once("error", finish);
    socket.once("close", finish);
    try { socket.connect(port, ip); } catch { finish(); }
  });
}

async function readTlsCertificate(ip: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = tls.connect({
      host: ip, port, rejectUnauthorized: false,
      ...(net.isIP(ip) ? {} : { servername: ip })
    });
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value.slice(0, 512));
    };
    const timer = setTimeout(() => finish(""), 1800);
    socket.setTimeout(1800);
    socket.once("secureConnect", () => {
      const certificate = socket.getPeerCertificate();
      const subject = typeof certificate.subject?.CN === "string" ? certificate.subject.CN : "";
      const issuer = typeof certificate.issuer?.CN === "string" ? certificate.issuer.CN : "";
      finish([
        socket.getProtocol() || "TLS",
        subject ? "subjectCN=" + subject : "",
        issuer ? "issuerCN=" + issuer : "",
        certificate.valid_to ? "validTo=" + certificate.valid_to : ""
      ].filter(Boolean).join(" "));
    });
    socket.once("timeout", () => finish(""));
    socket.once("error", () => finish(""));
  });
}

async function probeServiceDetails(ip: string, services: string[]): Promise<ServiceVersionEvidence[]> {
  const httpRequest = "HEAD / HTTP/1.0\r\nHost: " + ip + "\r\nConnection: close\r\n\r\n";
  const probes = [
    { name: "SSH", port: 22, request: "" },
    { name: "HTTP", port: 80, request: httpRequest },
    { name: "IPP", port: 631, request: httpRequest },
    { name: "RTSP", port: 554, request: "OPTIONS * RTSP/1.0\r\nCSeq: 1\r\n\r\n" },
    { name: "FTP", port: 21, request: "SYST\r\n" },
    { name: "SMTP", port: 25, request: "EHLO network-monitor.local\r\n" },
    { name: "POP3", port: 110, request: "CAPA\r\n" },
    { name: "IMAP", port: 143, request: "A001 CAPABILITY\r\n" },
    { name: "TELNET", port: 23, request: "" },
    { name: "MYSQL", port: 3306, request: "" },
    { name: "REDIS", port: 6379, request: "INFO server\r\n" },
    { name: "HTTP-ALT", port: 8080, request: httpRequest },
    { name: "WINRM", port: 5985, request: "HEAD /wsman HTTP/1.0\r\nHost: " + ip + "\r\nConnection: close\r\n\r\n" },
    { name: "LDAP", port: 389, request: "" },
    { name: "SIP", port: 5060, request: "OPTIONS sip:" + ip + " SIP/2.0\r\nVia: SIP/2.0/TCP network-monitor.local;branch=z9hG4bKnm1\r\nFrom: <sip:probe@network-monitor.local>;tag=nm1\r\nTo: <sip:" + ip + ">\r\nCall-ID: nm-probe@network-monitor.local\r\nCSeq: 1 OPTIONS\r\nMax-Forwards: 1\r\nContent-Length: 0\r\n\r\n" }
  ].filter((probe) => services.includes(probe.name));
  const plain = await mapInBatches(probes, 2, 0, async (probe) => {
    const banner = await readServiceBanner(ip, probe.port, probe.request);
    return banner ? parseServiceBanner(probe.name, probe.port, banner) : null;
  });
  const secureProbes = [
    { name: "HTTPS", port: 443 },
    { name: "WINRMS", port: 5986 },
    { name: "HTTPS-ALT", port: 8443 }
  ].filter((probe) => services.includes(probe.name));
  const secure = await mapInBatches(secureProbes, 2, 0, async (probe) => {
    const banner = await readTlsCertificate(ip, probe.port);
    return banner ? parseServiceBanner(probe.name, probe.port, banner) : null;
  });
  return [...plain, ...secure].filter((item): item is ServiceVersionEvidence => Boolean(item));
}

function readBerTlv(packet: Buffer, offset: number) {
  if (offset + 2 > packet.length) return null;
  const tag = packet[offset];
  let length = packet[offset + 1];
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (!count || count > 4 || offset + 2 + count > packet.length) return null;
    length = 0;
    for (let index = 0; index < count; index++) length = length * 256 + packet[offset + 2 + index];
    header += count;
  }
  const valueStart = offset + header;
  const next = valueStart + length;
  if (next > packet.length) return null;
  return { tag, length, valueStart, next };
}

function parseSnmpSysName(packet: Buffer): string {
  const outer = readBerTlv(packet, 0);
  if (!outer || outer.tag !== 0x30) return "";
  const version = readBerTlv(packet, outer.valueStart);
  const community = version && readBerTlv(packet, version.next);
  const pdu = community && readBerTlv(packet, community.next);
  if (!pdu || pdu.tag !== 0xa2) return "";
  const requestId = readBerTlv(packet, pdu.valueStart);
  const errorStatus = requestId && readBerTlv(packet, requestId.next);
  const errorIndex = errorStatus && readBerTlv(packet, errorStatus.next);
  const bindings = errorIndex && readBerTlv(packet, errorIndex.next);
  if (!bindings || bindings.tag !== 0x30) return "";
  if (errorStatus && errorStatus.length && packet[errorStatus.valueStart] !== 0) return "";
  const binding = readBerTlv(packet, bindings.valueStart);
  const oid = binding && readBerTlv(packet, binding.valueStart);
  const value = oid && readBerTlv(packet, oid.next);
  if (!value || value.tag !== 0x04) return "";
  return packet.toString("utf8", value.valueStart, value.next).replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 253);
}

async function getSnmpIdentity(ip: string) {
  if (net.isIP(ip) !== 4) return { hostname: "", status: "unsupported" };
  const community = String(process.env.NETWORK_SNMP_COMMUNITY || "").trim();
  if (!community) return { hostname: "", status: "disabled" };

  const dgram = await import("node:dgram");
  const crypto = await import("node:crypto");
  const length = (n: number) => (n < 128 ? Buffer.from([n]) : Buffer.from([0x81, n]));
  const tlv = (tag: number, value: Buffer) => Buffer.concat([Buffer.from([tag]), length(value.length), value]);
  const oid = (s: string) => {
    const p = s.split(".").filter(Boolean).map(Number);
    const out = [40 * p[0] + p[1]];
    for (const part of p.slice(2)) {
      const bytes = [part & 0x7f];
      let n = part >>> 7;
      while (n) {
        bytes.unshift((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      out.push(...bytes);
    }
    return tlv(0x06, Buffer.from(out));
  };
  const requestId = crypto.randomInt(1, 127);
  const varbind = tlv(0x30, Buffer.concat([oid("1.3.6.1.2.1.1.5.0"), tlv(0x05, Buffer.alloc(0))]));
  const pdu = tlv(0xa0, Buffer.concat([
    tlv(0x02, Buffer.from([requestId])),
    tlv(0x02, Buffer.from([0])),
    tlv(0x02, Buffer.from([0])),
    tlv(0x30, varbind)
  ]));
  const packet = tlv(0x30, Buffer.concat([tlv(0x02, Buffer.from([1])), tlv(0x04, Buffer.from(community)), pdu]));

  return await new Promise<{ hostname: string; status: string }>((resolve) => {
    const socket = dgram.createSocket("udp4");
    let done = false;
    const finish = (value: { hostname: string; status: string }) => {
      if (done) return;
      done = true;
      try { socket.close(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(() => finish({ hostname: "", status: "timeout" }), 1600);
    socket.once("error", () => finish({ hostname: "", status: "error" }));
    socket.once("message", (message, remote) => {
      clearTimeout(timer);
      if (remote.address !== ip) return finish({ hostname: "", status: "error" });
      const hostname = parseSnmpSysName(message);
      finish({ hostname, status: hostname ? "success" : "empty-response" });
    });
    socket.send(packet, 161, ip, (error) => {
      if (error) {
        clearTimeout(timer);
        finish({ hostname: "", status: "error" });
      }
    });
  });
}

/* ---------- شناسایی یک میزبان زنده ---------- */

type DirectoryByIp = Map<string, { hostname: string; dnsHostName: string; operatingSystem: string; description: string }>;

type Found = {
  ip: string;
  latencyMs: number | null;
  hostname: string;
  username: string;
  mac: string;
  services: string[];
  serviceDetails: ServiceVersionEvidence[];
  deviceType: string;
  method: string;
  diagnostics: Record<string, string>;
  vendor: string;
  confidence: number;
  evidence: string[];
};

async function describeHost(
  ip: string,
  latencyMs: number | null,
  cfg: ScanConfig,
  arp: Map<string, string>,
  directoryByIp: DirectoryByIp,
  gatewayIps: Set<string>,
  dhcpByIp: Map<string, DhcpLease>,
  tcpDiscovered = false
): Promise<Found> {
  let hostname = await reverseLookup(ip);
  let username = "";
  let mac = arp.get(ip) || "";
  let services: string[] = [];
  let serviceDetails: ServiceVersionEvidence[] = [];
  let deviceType = "unknown";
  let method = tcpDiscovered ? "tcp-connect" : latencyMs === null ? "arp" : "icmp";
  const diagnostics: Record<string, string> = { reverseDns: hostname ? "success" : "none", arp: mac ? "success" : "none", icmp: latencyMs === null ? "no-response" : "success", tcpConnect: tcpDiscovered ? "success" : cfg.profile === "full" ? "no-response" : "skipped" };

  // NetBIOS فقط وقتی DNS نام را نداشت و فقط در پروفایل‌هایی که به میزبان بسته می‌فرستند
  if (cfg.profile !== "passive" && !hostname && net.isIP(ip) === 4) {
    const netbios = await getNetbiosIdentity(ip);
    hostname = netbios.hostname;
    username = netbios.username;
    mac = mac || netbios.mac;
    diagnostics.netbios = hostname || username ? "success" : "none";
    // پاسخ NetBIOS یعنی میزبان ویندوز (یا Samba) است
    if (hostname || username) { deviceType = "windows"; method += "+netbios"; }
  } else {
    diagnostics.netbios = "skipped";
  }

  if (cfg.profile === "full") {
    services = await tcpProbe(ip);
    diagnostics.tcpServices = services.length ? "success" : "none";
    serviceDetails = await probeServiceDetails(ip, services);
    diagnostics.serviceFingerprint = serviceDetails.length ? "success" : "no-banner";
    if (!hostname) {
      const snmp = await getSnmpIdentity(ip);
      hostname = snmp.hostname;
      diagnostics.snmp = snmp.status;
      if (snmp.status === "success") services.push("SNMP");
      if (hostname) method += "+snmp";
    }
  }

  const dhcpLease = dhcpByIp.get(ip);
  if (dhcpLease) {
    if (!hostname && dhcpLease.hostname) hostname = dhcpLease.hostname;
    if (!mac && dhcpLease.mac) mac = dhcpLease.mac;
    diagnostics.dhcpLease = "success";
    if (dhcpLease.hostname || dhcpLease.mac) method += "+dhcp";
  } else {
    diagnostics.dhcpLease = process.env.NETWORK_DHCP_SERVER && process.env.NETWORK_DHCP_SCOPE ? "unavailable" : "disabled";
  }

  // کامپیوترهای AD که IP‌شان ثبت شده؛ آخرین راه برای پیدا کردن نام
  if (!hostname) {
    const directory = directoryByIp.get(ip);
    if (directory) {
      hostname = directory.hostname || directory.dnsHostName.split(".")[0] || "";
      if (hostname) method += "+ad-ip";
    }
    diagnostics.directoryIp = directory ? "success" : "none";
  }

  const directory = directoryByIp.get(ip);
  const vendor = lookupMacVendor(mac);
  const classification = classifyDevice({
    method, hostname, mac, vendor, services, gateway: gatewayIps.has(ip),
    directoryOperatingSystem: directory?.operatingSystem,
    directoryDescription: directory?.description,
    snmp: diagnostics.snmp === "success"
  });
  deviceType = classification.deviceType;
  diagnostics.deviceClassification = classification.confidence >= 0.75 ? "high-confidence" : classification.confidence >= 0.5 ? "medium-confidence" : "low-confidence";
  return { ip, latencyMs, hostname, username, mac, services, serviceDetails, deviceType, method, diagnostics,
    vendor: classification.vendor, confidence: classification.confidence, evidence: classification.evidence };
}

/* ---------- برنامه اسکن ---------- */

let planCache: { at: number; plan: ScanPlan } | null = null;

async function buildPlan(cfg: ScanConfig): Promise<ScanPlan> {
  const detected = await detectServerRanges();
  const configured = [
    ...configuredNetworkRanges().map((range) => range.subnet),
    ...(await persistedConfiguredNetworkRanges()).map((range) => range.subnet)
  ];
  const plan = planRanges({ onLink: detected.onLink, routed: detected.routed, configured }, cfg);
  return { enabled: cfg.enabled, profile: cfg.profile, ...plan };
}

// محدوده‌هایی که اسکن بعدی خواهد زد (برای نمایش به مدیر، بدون ارسال هیچ بسته‌ای)؛ ۳۰ ثانیه کش می‌شود
export async function planServerScan(): Promise<ScanPlan> {
  if (planCache && Date.now() - planCache.at < 30_000) return planCache.plan;
  await initDb();
  const plan = await buildPlan(await getEffectiveScanConfig());
  planCache = { at: Date.now(), plan };
  return plan;
}

async function persistRunResult(runId: number, status: "success" | "partial" | "cancelled" | "error", ranges: number, hosts: number, skipped: number, error?: unknown) {
  await run(
    "UPDATE network_scan_runs SET finished_at=?,status=?,scanned_ranges=?,discovered_hosts=?,skipped_ranges=?,error=? WHERE id=?",
    [new Date().toISOString(), status, ranges, hosts, skipped, error instanceof Error ? error.message : error ? String(error) : null, runId]
  );
}

const UPSERT_HOST =
  "INSERT INTO network_hosts(agent_id,ip,hostname,username,mac,adapter,subnet,method,identity_diagnostics,device_type,services,latency_ms,reachable,scanned_at,first_seen,last_seen,device_vendor,detection_confidence,evidence_json,identity_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id,ip) DO UPDATE SET hostname=CASE WHEN excluded.hostname<>'' THEN excluded.hostname ELSE network_hosts.hostname END,username=CASE WHEN excluded.username<>'' THEN excluded.username ELSE network_hosts.username END,mac=CASE WHEN excluded.mac<>'' THEN excluded.mac ELSE network_hosts.mac END,subnet=excluded.subnet,method=excluded.method,identity_diagnostics=excluded.identity_diagnostics,device_type=CASE WHEN excluded.detection_confidence>=network_hosts.detection_confidence THEN excluded.device_type ELSE network_hosts.device_type END,services=CASE WHEN excluded.services<>'[]' OR excluded.identity_diagnostics LIKE '%\"tcpServices\"%' THEN excluded.services ELSE network_hosts.services END,latency_ms=excluded.latency_ms,reachable=excluded.reachable,scanned_at=excluded.scanned_at,last_seen=excluded.last_seen,missed_scans=0,device_vendor=COALESCE(NULLIF(excluded.device_vendor,''),network_hosts.device_vendor),detection_confidence=MAX(network_hosts.detection_confidence,excluded.detection_confidence),evidence_json=excluded.evidence_json,identity_key=excluded.identity_key";

async function loadDirectoryByIp(): Promise<DirectoryByIp> {
  // همگام‌سازی AD برای هر کامپیوتر IP ثبت می‌کند؛ از آن به‌عنوان آخرین منبع نام استفاده می‌شود
  const result: DirectoryByIp = new Map();
  try {
    const rows = await all<any>("SELECT name,dns_host_name,ipv4_address,operating_system,description FROM directory_computers WHERE trim(ipv4_address)<>''");
    for (const row of rows) {
      const ip = String(row?.ipv4_address || "").trim();
      if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip) || result.has(ip)) continue;
      const hostname = String(row?.name || "").trim();
      const dnsHostName = String(row?.dns_host_name || "").trim();
      if (hostname || dnsHostName) result.set(ip, { hostname, dnsHostName, operatingSystem: String(row?.operating_system || ""), description: String(row?.description || "") });
    }
  } catch {}
  return result;
}

async function scanRange(
  runId: number,
  subnet: string,
  cfg: ScanConfig,
  directoryByIp: DirectoryByIp,
  gatewayIps: Set<string>,
  dhcpByIp: Map<string, DhcpLease>,
  expired: () => boolean,
  onProgress: (scanned: number, found: number) => void
) {
  const info = cidrInfo(subnet);
  if (!info) return { found: 0, partial: false, errors: 0, failedIps: [] as string[] };

  const ips: string[] = [];
  for (let value = info.network + 1; value < info.broadcast; value += 1) ips.push(intToIp(value));

  let found = 0;
  let errors = 0;
  const failedIps: string[] = [];
  for (let offset = 0; offset < ips.length; offset += CHUNK) {
    if (expired()) return { found, partial: true, errors, failedIps };
    const chunk = ips.slice(offset, offset + CHUNK);

    let alive: Array<{ ip: string; latencyMs: number | null }>;
    let probedCount = chunk.length;
    let arp = new Map<string, string>();
    const tcpDiscoveredIps = new Set<string>();
    if (cfg.profile === "passive") {
      arp = await getArpTable();
      alive = chunk.filter((ip) => arp.has(ip)).map((ip) => ({ ip, latencyMs: null }));
    } else {
      const results = await mapInBatches(chunk, cfg.parallelPings, cfg.batchDelayMs, async (ip) => ({ ip, latencyMs: await ping(ip) }), expired);
      probedCount = results.length;
      // Ping can populate ARP even when ICMP is filtered; use that neighbour evidence too.
      arp = await getArpTable();
      alive = mergeProbeResultsWithArp(results, arp);
      if (cfg.profile === "full" && !expired()) {
        const alreadyFound = new Set(alive.map((item) => item.ip));
        const candidates = chunk.filter((ip) => !alreadyFound.has(ip));
        const tcpResults = await mapInBatches(
          candidates,
          Math.max(1, Math.floor(cfg.parallelPings / 2)),
          cfg.batchDelayMs,
          async (ip) => ({ ip, open: await tcpConnectDiscovery(ip) }),
          expired
        );
        for (const result of tcpResults) if (result.open) { alive.push({ ip: result.ip, latencyMs: null }); tcpDiscoveredIps.add(result.ip); }
      }
    }
    if (!alive.length) { onProgress(probedCount, 0); if (expired()) return { found, partial: true, errors, failedIps }; continue; }

    const hostResults = await mapInBatches(
      alive,
      Math.max(2, Math.floor(cfg.parallelPings / 2)),
      cfg.batchDelayMs,
      async (item) => {
        try {
          return { host: await describeHost(item.ip, item.latencyMs, cfg, arp, directoryByIp, gatewayIps, dhcpByIp, tcpDiscoveredIps.has(item.ip)), error: false, ip: item.ip };
        } catch {
          return { host: null, error: true, ip: item.ip };
        }
      },
      expired
    );
    const batchErrors = hostResults.filter((item) => item.error).length;
    errors += batchErrors;
    state.progress.errors += batchErrors;
    failedIps.push(...hostResults.filter((item) => item.error).map((item) => item.ip));
    const hosts = hostResults.flatMap((item) => item.host ? [item.host] : []);

    const now = new Date().toISOString();
    for (const host of hosts) {
      const previous = await all<{ last_seen: string; mac: string | null; device_type: string | null; services: string | null; identity_diagnostics: string | null; evidence_json: string | null }>(
        "SELECT last_seen,mac,device_type,services,identity_diagnostics,evidence_json FROM network_hosts WHERE agent_id=? AND ip=? LIMIT 1",
        [SERVER_ID, host.ip]
      );
      const previousEvidence = (() => { try { return JSON.parse(previous[0]?.evidence_json || "{}"); } catch { return {}; } })();
      const serviceDetails = preserveServiceVersionEvidence(previousEvidence.serviceDetails, host.serviceDetails, host.diagnostics.tcpServices !== undefined);
      const previousMac = stableMacIdentity(previous[0]?.mac || "");
      const currentMac = stableMacIdentity(host.mac || "");
      const previousIpForMac = currentMac.length === 12
        ? await all<{ ip: string; last_seen: string }>("SELECT ip,last_seen FROM network_hosts WHERE agent_id=? AND lower(replace(replace(mac,':',''),'-',''))=? AND ip<>? ORDER BY last_seen DESC LIMIT 1", [SERVER_ID, currentMac, host.ip])
        : [];
      if (previousIpForMac.length) {
        const existingChange = await all<{ id: number }>(
          "SELECT id FROM network_events WHERE event_type='device_ip_changed' AND agent_id=? AND ip=? AND description LIKE ? AND created_at>=? LIMIT 1",
          [SERVER_ID, host.ip, "%" + currentMac + "%", previousIpForMac[0].last_seen]
        );
        if (!existingChange.length) {
          await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
            ["device_ip_changed","warning","آدرس IP دستگاه تغییر کرده است",[host.hostname || host.ip, previousIpForMac[0].ip + " → " + host.ip, "MAC: " + currentMac].join(" · "),SERVER_ID,host.ip,now]);
        }
      }
      const previousServices = (() => { try { return JSON.parse(previous[0]?.services || "[]").sort().join(","); } catch { return ""; } })();
      const currentServices = [...host.services].sort().join(",");
      const changeEvents: Array<[string,string,string]> = [];
      if (previous.length && previousMac && currentMac && previousMac !== currentMac) changeEvents.push(["device_mac_changed","warning","آدرس MAC دستگاه تغییر کرده است"]);
      if (previous.length && previous[0].device_type && previous[0].device_type !== "unknown" && host.confidence >= 0.65 && previous[0].device_type !== host.deviceType) changeEvents.push(["device_type_changed","info","نوع دستگاه با شواهد جدید تغییر تشخیص داده شد"]);
      const previousTcpProbed = (() => { try { return JSON.parse(previous[0]?.identity_diagnostics || "{}").tcpServices !== undefined; } catch { return false; } })();
      const currentTcpProbed = host.diagnostics.tcpServices !== undefined;
      if (previous.length && previousTcpProbed && currentTcpProbed && previousServices !== currentServices) changeEvents.push(["device_services_changed","info","سرویس‌های فعال دستگاه تغییر کرده‌اند"]);
      for (const [eventType,severity,title] of changeEvents) {
        await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
          [eventType,severity,title,[host.hostname || host.ip, "Subnet: " + subnet, previousMac && currentMac && previousMac !== currentMac ? "MAC: " + previousMac + " → " + currentMac : ""].filter(Boolean).join(" · "),SERVER_ID,host.ip,now]);
      }
      const previousSeen = previous[0]?.last_seen ? new Date(previous[0].last_seen).getTime() : 0;
      const returnThresholdMs = Math.max(30 * 60 * 1000, cfg.intervalSeconds * 2 * 1000);
      if (!previous.length) {
        const discoveryEvent=buildDeviceDiscoveryEvent({deviceType:host.deviceType,confidence:host.confidence,hostname:host.hostname,ip:host.ip,mac:host.mac,subnet,method:host.method,vendor:host.vendor,services:host.services});
        await run(
          "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
          [discoveryEvent.eventType,discoveryEvent.severity,discoveryEvent.title,discoveryEvent.description,SERVER_ID,host.ip,now]
        );
      } else if (previousSeen > 0 && Date.now() - previousSeen >= returnThresholdMs) {
        await run(
          "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
          ["device_returned", "warning", "دستگاه پس از غیبت دوباره مشاهده شد", [host.hostname || host.ip, "Subnet: " + subnet].join(" · "), SERVER_ID, host.ip, now]
        );
      }
      await run(UPSERT_HOST, [
        SERVER_ID, host.ip, host.hostname, host.username, host.mac, "server", subnet, host.method,
        JSON.stringify(host.diagnostics), host.deviceType, JSON.stringify(host.services), host.latencyMs, (host.latencyMs !== null || host.method.includes("tcp-connect") || host.services.length > 0) ? 1 : 0, now, now, now,
        host.vendor, host.confidence, JSON.stringify({ methods: host.method.split("+"), evidence: host.evidence, diagnostics: host.diagnostics, serviceDetails }),
        currentMac ? "mac:" + currentMac : "ip:" + host.ip
      ]);
      const identityKey = currentMac && currentMac.length === 12 ? "mac:" + currentMac : "ip:" + host.ip;
      await run("INSERT OR REPLACE INTO network_scan_host_snapshots(run_id,identity_key,agent_id,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        [runId, identityKey, SERVER_ID, host.ip, host.mac, host.hostname, host.deviceType, JSON.stringify(host.services), subnet, host.confidence, JSON.stringify({ methods: host.method.split("+"), evidence: host.evidence, diagnostics: host.diagnostics, serviceDetails })]);
      found += 1;
    }
    onProgress(probedCount, hosts.length);
    if (expired()) return { found, partial: true, errors, failedIps };
  }
  return { found, partial: false, errors, failedIps };
}

async function recordMissedHosts(subnet: string, cfg: ScanConfig, scanStartedAt: string, activeDhcpIps: Set<string> = new Set(), failedIps: Set<string> = new Set()) {
  // Passive mode only reads the ARP cache; absence there is not evidence that a host is offline.
  if (cfg.profile === "passive") return;
  const recentMs = Math.max(30 * 60 * 1000, cfg.intervalSeconds * 4 * 1000);
  const cutoff = new Date(new Date(scanStartedAt).getTime() - recentMs).toISOString();
  const missed = await all<{ ip: string; hostname: string | null; last_seen: string; missed_scans: number }>(
    "SELECT ip,hostname,last_seen,COALESCE(missed_scans,0) AS missed_scans FROM network_hosts WHERE agent_id=? AND subnet=? AND last_seen<? AND last_seen>=? AND COALESCE(missed_scans,0)<2",
    [SERVER_ID, subnet, scanStartedAt, cutoff]
  );
  const now = new Date().toISOString();
  for (const host of missed) {
    if (activeDhcpIps.has(host.ip) || failedIps.has(host.ip)) continue;
    const nextMisses = Number(host.missed_scans || 0) + 1;
    await run(
      "UPDATE network_hosts SET missed_scans=?,reachable=CASE WHEN ?>=2 THEN 0 ELSE reachable END WHERE agent_id=? AND ip=? AND last_seen=?",
      [nextMisses, nextMisses, SERVER_ID, host.ip, host.last_seen]
    );
    if (nextMisses >= 2) {
      await run(
        "INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
        ["device_unreachable", "warning", "دستگاه در دو اسکن متوالی پاسخ نداده است", [host.hostname || host.ip, "Subnet: " + subnet].join(" · "), SERVER_ID, host.ip, now]
      );
    }
  }
}

export async function scanServerNetworks(options: { subnet?: string } = {}) {
  if (state.scanning) {
    return { scannedRanges: 0, discoveredHosts: 0, skippedRanges: 0, runId: null, alreadyRunning: true, partial: false, cancelled: false };
  }

  state.scanning = true;
  state.cancelRequested = false;
  state.startedAt = new Date().toISOString();
  state.progress = { ...emptyProgress(), phase: "planning" };
  planCache = null;
  let runId: number | null = null;

  try {
    await initDb();
    const cfg = await getEffectiveScanConfig();
    const plan = await buildPlan(cfg);
    if (options.subnet) {
      const selected = plan.ranges.filter((range) => range.subnet === options.subnet);
      if (!selected.length) throw new Error("درخواست اسکن خارج از محدوده‌های مجاز یا خارج از برنامه فعلی است.");
      plan.ranges = selected;
      plan.totalHosts = selected.reduce((sum, range) => sum + range.hosts, 0);
    }
    state.progress = {
      ...emptyProgress(), phase: "scanning", totalRanges: plan.ranges.length,
      totalHosts: plan.totalHosts
    };
    const directoryByIp = await loadDirectoryByIp();
    const dhcpResult = await getDhcpLeases();
    const dhcpByIp = new Map<string, DhcpLease>(dhcpResult.leases.map((lease) => [lease.ip, lease] as const));
    const gatewayIps = new Set(await detectDefaultGatewayIps());

    runId = await runWithId("INSERT INTO network_scan_runs(started_at,status) VALUES(?,?)", [state.startedAt, "running"]);
    for (const range of plan.ranges) {
      await run("INSERT OR REPLACE INTO network_scan_run_ranges(run_id,subnet,status) VALUES(?,?,?)", [runId, range.subnet, "pending"]);
    }

    const now = new Date().toISOString();
    for (const range of plan.ranges) {
      await run(
        "INSERT INTO network_ranges(agent_id,subnet,source,first_seen,last_seen) VALUES(?,?,?,?,?) ON CONFLICT(agent_id,subnet) DO UPDATE SET source=CASE WHEN network_ranges.source='configured' THEN 'configured' ELSE excluded.source END,last_seen=excluded.last_seen",
        [SERVER_ID, range.subnet, range.source === "configured" ? "configured" : "server-route", now, now]
      );
    }

    // سقف زمانی و توقف دستی: هیچ دسته جدیدی پس از درخواست توقف آغاز نمی‌شود.
    const deadline = Date.now() + cfg.maxMinutes * 60 * 1000;
    const expired = () => state.cancelRequested || Date.now() > deadline;

    let discoveredHosts = 0;
    const failedIps = new Set<string>();
    let scannedRanges = 0;
    let partial = false;
    for (const range of plan.ranges) {
      if (expired()) {
        partial = true;
        break;
      }
      scannedRanges += 1;
      await run("UPDATE network_scan_run_ranges SET status=? WHERE run_id=? AND subnet=?", ["running", runId, range.subnet]);
      state.progress.currentRange = range.subnet;
      const result = await scanRange(runId, range.subnet, cfg, directoryByIp, gatewayIps, dhcpByIp, expired, (scanned, found) => {
        state.progress.scannedHosts += scanned;
        state.progress.discoveredHosts += found;
        state.progress.percent = state.progress.totalHosts
          ? Math.min(100, Math.round(state.progress.scannedHosts / state.progress.totalHosts * 100))
          : 100;
      });
      discoveredHosts += result.found;
      result.failedIps.forEach((ip) => failedIps.add(ip));
      await run("UPDATE network_scan_run_ranges SET status=? WHERE run_id=? AND subnet=?", [result.partial ? "partial" : "success", runId, range.subnet]);
      if (!result.partial) state.progress.completedRanges += 1;
      if (result.partial) partial = true;
    }

    // Multicast probes are one-shot and disabled in Passive; IPv6 neighbor cache is read-only in every profile.
    if (!expired()) {
      const allowLocalDiscovery = !options.subnet;
      const [mdnsRecords, ssdpRecords, neighborTable] = await Promise.all([
        cfg.profile === "passive" || !allowLocalDiscovery ? Promise.resolve([]) : discoverMdns(),
        cfg.profile === "passive" || !allowLocalDiscovery ? Promise.resolve([]) : discoverSsdp(),
        allowLocalDiscovery ? getIpv6NeighborTable() : Promise.resolve([])
      ]);
      if (cfg.profile !== "passive" && allowLocalDiscovery) {
        const localByIp = new Map<string, { ip: string; hostname: string; mac: string; services: string[]; methods: string[]; evidence: string[] }>();
        for (const item of [...mdnsRecords, ...ssdpRecords]) {
          const current = localByIp.get(item.ip) || { ip: item.ip, hostname: "", mac: "", services: [], methods: [], evidence: [] };
          current.hostname ||= item.hostname;
          current.mac ||= item.mac;
          current.services = Array.from(new Set([...current.services, ...item.services]));
          current.methods = Array.from(new Set([...current.methods, item.method]));
          current.evidence = Array.from(new Set([...current.evidence, ...item.evidence]));
          localByIp.set(item.ip, current);
        }
        const localArp = await getArpTable();
        for (const item of localByIp.values()) {
          if (expired()) break;
          const value = ipToInt(item.ip);
          const inSelectedScope = value !== null && plan.ranges.some((range) => {
            const info = cidrInfo(range.subnet);
            return info && value > info.network && value < info.broadcast;
          });
          if (!inSelectedScope) continue;
          const mac = item.mac || localArp.get(item.ip) || "";
          const classification = classifyDevice({ hostname: item.hostname, mac, services: item.services, mdnsServices: item.services });
          const now = new Date().toISOString();
          const stableMac = stableMacIdentity(mac);
          const identityKey = stableMac ? "mac:" + stableMac : "ip:" + item.ip;
          const previous = await all<{ last_seen: string }>("SELECT last_seen FROM network_hosts WHERE agent_id=? AND ip=? LIMIT 1", [SERVER_ID, item.ip]);
          if (!previous.length) {
            const discoveryEvent=buildDeviceDiscoveryEvent({deviceType:classification.deviceType,confidence:classification.confidence,hostname:item.hostname,ip:item.ip,mac,vendor:classification.vendor,method:item.methods.join("+"),services:item.services});
            await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
              [discoveryEvent.eventType,discoveryEvent.severity,discoveryEvent.title,discoveryEvent.description,SERVER_ID,item.ip,now]);
          }
          await run(UPSERT_HOST, [
            SERVER_ID, item.ip, item.hostname, "", mac, "multicast", "", item.methods.join("+"),
            JSON.stringify({ mdns: item.methods.includes("mdns") ? "success" : "not-observed", ssdp: item.methods.includes("ssdp") ? "success" : "not-observed", icmp: "not-probed" }),
            classification.deviceType, JSON.stringify(item.services), null, 1, now, now, now,
            classification.vendor, classification.confidence,
            JSON.stringify({ methods: item.methods, evidence: item.evidence, diagnostics: { mdns: item.methods.includes("mdns") ? "success" : "not-observed", ssdp: item.methods.includes("ssdp") ? "success" : "not-observed" } }),
            identityKey
          ]);
          await run("INSERT OR REPLACE INTO network_scan_host_snapshots(run_id,identity_key,agent_id,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            [runId, identityKey, SERVER_ID, item.ip, mac, item.hostname, classification.deviceType, JSON.stringify(item.services), "", classification.confidence, JSON.stringify({ methods: item.methods, evidence: item.evidence })]);
          discoveredHosts += previous.length ? 0 : 1;
        }
      }

      // IPv6 neighbor cache is passive OS evidence; only retain entries on interfaces
      // whose IPv4 on-link ranges were included in this scan plan.
      const selectedInterfaceNames = new Set(enumerateInterfaces().filter((entry) => {
        if (entry.family !== "IPv4" || !entry.cidr) return false;
        const address = ipToInt(entry.address);
        return address !== null && plan.ranges.some((range) => {
          if (range.source !== "server") return false;
          const info = cidrInfo(range.subnet);
          return info && address > info.network && address < info.broadcast;
        });
      }).map((entry) => entry.name.toLowerCase()));
      for (const neighbor of neighborTable) {
        const interfaceName = neighbor.interfaceName.replace(/^\d+\s*:\s*/, "").trim().toLowerCase();
        if (expired() || !neighbor.mac || !interfaceName || !selectedInterfaceNames.has(interfaceName) || !["REACHABLE", "DELAY", "PROBE"].includes(neighbor.state.toUpperCase())) continue;
        const now = new Date().toISOString();
        const vendor = lookupMacVendor(neighbor.mac);
        const stableMac = stableMacIdentity(neighbor.mac);
        const identityKey = stableMac ? "mac:" + stableMac : "ip:" + neighbor.ip;
        await run(UPSERT_HOST, [
          SERVER_ID, neighbor.ip, "", "", neighbor.mac, neighbor.interfaceName, "", "ipv6-neighbor",
          JSON.stringify({ ipv6Neighbor: neighbor.state.toLowerCase(), icmp: "not-probed" }),
          "unknown", "[]", null, 1, now, now, now, vendor, 0.25,
          JSON.stringify({ methods: ["ipv6-neighbor"], evidence: ["os-neighbor-cache", neighbor.state], diagnostics: { ipv6Neighbor: neighbor.state.toLowerCase() } }),
          identityKey
        ]);
        await run("INSERT OR REPLACE INTO network_scan_host_snapshots(run_id,identity_key,agent_id,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          [runId, identityKey, SERVER_ID, neighbor.ip, neighbor.mac, "", "unknown", "[]", "", 0.25, JSON.stringify({ methods: ["ipv6-neighbor"], evidence: ["os-neighbor-cache", neighbor.state] })]);
      }

      // Active DHCP leases are inventory evidence, not proof of live reachability.
      // Only include leases inside the exact ranges selected for this scan.
      for (const lease of dhcpResult.leases) {
        if (expired()) break;
        const value = ipToInt(lease.ip);
        if (value === null) continue;
        const range = plan.ranges.find((item) => {
          const info = cidrInfo(item.subnet);
          return info && value > info.network && value < info.broadcast;
        });
        if (!range) continue;
        const now = new Date().toISOString();
        const existing = await all<{
          ip: string; last_seen: string; method: string; identity_key: string | null;
          hostname: string | null; mac: string | null; device_type: string | null;
          services: string | null; identity_diagnostics: string | null; evidence_json: string | null;
          device_vendor: string | null; detection_confidence: number | null; subnet: string | null;
        }>("SELECT ip,last_seen,method,identity_key,hostname,mac,device_type,services,identity_diagnostics,evidence_json,device_vendor,detection_confidence,subnet FROM network_hosts WHERE agent_id=? AND ip=? LIMIT 1", [SERVER_ID, lease.ip]);
        if (existing.length && Date.parse(existing[0].last_seen || "") >= Date.parse(state.startedAt || now)) continue;

        const old = existing[0];
        const stableMac = stableMacIdentity(lease.mac);
        const identityKey = stableMac ? "mac:" + stableMac : old?.identity_key || "ip:" + lease.ip;
        const classification = classifyDevice({ method: "dhcp-lease", hostname: lease.hostname || old?.hostname || "", mac: lease.mac || old?.mac || "" });
        const hostname = old?.hostname || lease.hostname;
        const mac = stableMac ? lease.mac : old?.mac || lease.mac;
        const deviceType = old?.device_type && old.device_type !== "unknown" ? old.device_type : classification.deviceType;
        const vendor = old?.device_vendor || lookupMacVendor(mac);
        const confidence = Math.max(Number(old?.detection_confidence || 0), classification.confidence);
        const oldEvidence = (() => { try { return JSON.parse(old?.evidence_json || "{}"); } catch { return {}; } })();
        const methods = Array.from(new Set([...(Array.isArray(oldEvidence.methods) ? oldEvidence.methods : []), "dhcp-lease"]));
        const evidence = {
          methods,
          evidence: Array.from(new Set([...(Array.isArray(oldEvidence.evidence) ? oldEvidence.evidence : []), "active-dhcp-lease", lease.state, lease.expiresAt].filter(Boolean))),
          diagnostics: { dhcpLease: "success", icmp: "not-probed", arp: "not-probed", tcpConnect: "not-probed", reverseDns: "not-probed", netbios: "not-probed", snmp: "not-probed" }
        };
        const services = old?.services || "[]";
        if (old) {
          const method = String(old.method || "");
          await run("UPDATE network_hosts SET hostname=?,mac=?,method=?,subnet=?,device_type=?,reachable=0,latency_ms=NULL,last_seen=?,scanned_at=?,missed_scans=0,identity_key=?,device_vendor=?,detection_confidence=?,identity_diagnostics=?,evidence_json=? WHERE agent_id=? AND ip=?", [
            hostname, mac, method.includes("dhcp-lease") ? method : method + "+dhcp-lease",
            old.subnet || range.subnet, deviceType, now, now, identityKey, vendor, confidence,
            JSON.stringify(evidence.diagnostics), JSON.stringify(evidence), SERVER_ID, lease.ip
          ]);
        } else {
          await run(UPSERT_HOST, [
            SERVER_ID, lease.ip, hostname, "", mac, "dhcp", range.subnet, "dhcp-lease",
            JSON.stringify(evidence.diagnostics), deviceType, services, null, 0, now, now, now,
            vendor, confidence, JSON.stringify(evidence), identityKey
          ]);
          const discoveryEvent=buildDeviceDiscoveryEvent({deviceType,confidence,hostname,ip:lease.ip,mac,subnet:range.subnet,method:"dhcp-lease",vendor});
          await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
            [discoveryEvent.eventType,discoveryEvent.severity,discoveryEvent.title,discoveryEvent.description+" · DHCP: "+lease.state,SERVER_ID,lease.ip,now]);
        }
        await run("INSERT OR REPLACE INTO network_scan_host_snapshots(run_id,identity_key,agent_id,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          [runId, identityKey, SERVER_ID, lease.ip, mac, hostname, deviceType, services, old?.subnet || range.subnet, confidence, JSON.stringify(evidence)]);
        discoveredHosts += 1;
        state.progress.discoveredHosts = discoveredHosts;
      }
    }

    // SNMPv2c read-only switch discovery runs only in Full profile and only
    // against hosts in successfully scanned, explicitly allowed ranges.
    const snmpCommunity = String(process.env.NETWORK_SNMP_COMMUNITY || "").trim();
    if (cfg.profile === "full" && snmpCommunity && !expired()) {
      const completedForSnmp = await all<{ subnet: string }>(
        "SELECT subnet FROM network_scan_run_ranges WHERE run_id=? AND status='success'", [runId]
      );
      if (completedForSnmp.length) {
        const placeholders = completedForSnmp.map(() => "?").join(",");
        const noResponseCutoff = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
        const generalCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const candidates = await all<{ ip: string; subnet: string; hostname: string | null }>(
          `SELECT h.ip,h.subnet,h.hostname FROM network_hosts h
           WHERE h.agent_id=? AND h.subnet IN (${placeholders}) AND h.last_seen>=?
             AND NOT EXISTS (SELECT 1 FROM network_snmp_probes p WHERE p.ip=h.ip AND p.last_attempt >= CASE WHEN p.status='no-response' THEN ? ELSE ? END)
           ORDER BY CASE WHEN h.device_type IN ('switch','router','firewall','access_point') THEN 0 ELSE 1 END,
             COALESCE((SELECT p.last_attempt FROM network_snmp_probes p WHERE p.ip=h.ip),'') ASC
           LIMIT 64`,
          [SERVER_ID, ...completedForSnmp.map((item) => item.subnet), state.startedAt || now, noResponseCutoff, generalCutoff]
        );
        const results = await mapInBatches(candidates, 2, 150, async (host) => ({
          host, discovery: await discoverSnmpSwitch(host.ip, snmpCommunity)
        }), () => expired());
        for (const { host, discovery } of results) {
          if (expired()) break;
          const observedAt = new Date().toISOString();
          if (!discovery) {
            await run(
              "INSERT INTO network_snmp_probes(ip,subnet,status,last_attempt,sys_name,details_json) VALUES(?,?,?,?,?,?) ON CONFLICT(ip) DO UPDATE SET subnet=excluded.subnet,status=excluded.status,last_attempt=excluded.last_attempt,sys_name='',details_json=excluded.details_json",
              [host.ip, host.subnet || "", "no-response", observedAt, "", JSON.stringify({ protocol: "SNMPv2c", communityConfigured: true })]
            );
            continue;
          }
          await run(
            "INSERT INTO network_snmp_probes(ip,subnet,status,last_attempt,sys_name,details_json) VALUES(?,?,?,?,?,?) ON CONFLICT(ip) DO UPDATE SET subnet=excluded.subnet,status=excluded.status,last_attempt=excluded.last_attempt,sys_name=excluded.sys_name,details_json=excluded.details_json",
            [host.ip, host.subnet || "", discovery.isSwitch ? "switch" : "snmp-responsive", observedAt, discovery.sysName, JSON.stringify(discovery.diagnostics)]
          );
          if (!discovery.isSwitch) continue;

          const oldSwitch = await all<{ switch_ip: string }>("SELECT switch_ip FROM network_switches WHERE switch_ip=? LIMIT 1", [host.ip]);
          await run(
            "INSERT INTO network_switches(switch_ip,sys_name,sys_descr,sys_object_id,vendor,last_seen,evidence_json) VALUES(?,?,?,?,?,?,?) ON CONFLICT(switch_ip) DO UPDATE SET sys_name=excluded.sys_name,sys_descr=excluded.sys_descr,sys_object_id=excluded.sys_object_id,vendor=excluded.vendor,last_seen=excluded.last_seen,evidence_json=excluded.evidence_json",
            [host.ip, discovery.sysName, discovery.sysDescr, discovery.sysObjectId, discovery.vendor, observedAt, JSON.stringify({ diagnostics: discovery.diagnostics, protocols: ["SNMPv2c", ...discovery.neighbors.map((item) => item.protocol)] })]
          );
          await run("DELETE FROM network_switch_ports WHERE switch_ip=?", [host.ip]);
          await run("DELETE FROM network_vlans WHERE switch_ip=?", [host.ip]);
          await run("DELETE FROM network_switch_neighbors WHERE switch_ip=?", [host.ip]);
          for (const port of discovery.ports) {
            await run(
              "INSERT OR REPLACE INTO network_switch_ports(switch_ip,mac,bridge_port,if_index,port_name,vlan_id,observed_at) VALUES(?,?,?,?,?,?,?)",
              [host.ip, port.mac, port.bridgePort, port.ifIndex, port.portName, port.vlanId || 0, observedAt]
            );
          }
          for (const vlan of discovery.vlans) {
            await run("INSERT OR REPLACE INTO network_vlans(switch_ip,vlan_id,name,observed_at) VALUES(?,?,?,?)",
              [host.ip, vlan.vlanId, vlan.name, observedAt]);
          }
          for (const neighbor of discovery.neighbors) {
            await run(
              "INSERT OR REPLACE INTO network_switch_neighbors(switch_ip,local_port,protocol,remote_chassis_id,remote_system_name,remote_port_id,remote_port_description,observed_at) VALUES(?,?,?,?,?,?,?,?)",
              [host.ip, neighbor.localPort, neighbor.protocol, neighbor.chassisId, neighbor.systemName, neighbor.remotePortId, neighbor.remotePortDescription, observedAt]
            );
          }
          const previousHost = await all<{ evidence_json: string | null; identity_diagnostics: string | null; method: string | null }>(
            "SELECT evidence_json,identity_diagnostics,method FROM network_hosts WHERE agent_id=? AND ip=? LIMIT 1", [SERVER_ID, host.ip]
          );
          let previousEvidence: any = {};
          try { previousEvidence = JSON.parse(previousHost[0]?.evidence_json || "{}"); } catch {}
          const methods = Array.from(new Set([...(Array.isArray(previousEvidence.methods) ? previousEvidence.methods : []), "snmp-switch"]));
          const evidence = Array.from(new Set([...(Array.isArray(previousEvidence.evidence) ? previousEvidence.evidence : []), "snmp-bridge-forwarding-database", ...discovery.neighbors.map((item) => item.protocol.toLowerCase() + "-neighbor")]));
          const diagnostics = { ...(previousEvidence.diagnostics || {}), snmpSwitch: "success", ...discovery.diagnostics };
          const type = gatewayIps.has(host.ip) ? "router" : "switch";
          await run(
            "UPDATE network_hosts SET device_type=?,device_vendor=CASE WHEN ?<>'' THEN ? ELSE device_vendor END,detection_confidence=MAX(detection_confidence,?),method=CASE WHEN instr(COALESCE(method,''),'snmp-switch')>0 THEN method ELSE COALESCE(method,'')||'+snmp-switch' END,identity_diagnostics=?,evidence_json=? WHERE agent_id=? AND ip=?",
            [type, discovery.vendor, discovery.vendor, discovery.isSwitch ? 0.94 : 0.75, JSON.stringify(diagnostics), JSON.stringify({ ...previousEvidence, methods, evidence, diagnostics, snmpSwitch: { sysName: discovery.sysName, sysDescr: discovery.sysDescr, sysObjectId: discovery.sysObjectId } }), SERVER_ID, host.ip]
          );
          await run(
            "UPDATE network_scan_host_snapshots SET device_type=?,detection_confidence=MAX(detection_confidence,?),evidence_json=? WHERE run_id=? AND agent_id=? AND ip=?",
            [type, 0.94, JSON.stringify({ methods, evidence, diagnostics, snmpSwitch: { sysName: discovery.sysName, sysDescr: discovery.sysDescr, sysObjectId: discovery.sysObjectId } }), runId, SERVER_ID, host.ip]
          );
          if (!oldSwitch.length) {
            await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
              ["switch_snmp_discovered", "info", "سوئیچ با SNMP شناسایی شد", [discovery.sysName || host.ip, discovery.vendor, discovery.ports.length + " MAC entries", discovery.vlans.length + " VLAN"].filter(Boolean).join(" · "), SERVER_ID, host.ip, observedAt]);
          }
        }
      }
    }

    // Evaluate missing devices only after DHCP/mDNS/SSDP evidence has been merged.
    // A partial range or cancelled run must never create offline conclusions.
    if (!expired()) {
      const completedRanges = await all<{ subnet: string }>(
        "SELECT subnet FROM network_scan_run_ranges WHERE run_id=? AND status='success'", [runId]
      );
      const activeDhcpIps = new Set(dhcpByIp.keys());
      for (const range of completedRanges) {
        await recordMissedHosts(range.subnet, cfg, state.startedAt || new Date().toISOString(), activeDhcpIps, failedIps);
      }
    }

    state.progress.discoveredHosts = discoveredHosts;
    const cancelled = state.cancelRequested;
    const timedOut = Date.now() > deadline;
    const finalStatus = cancelled ? "cancelled" : partial || timedOut ? "partial" : "success";
    await persistRunResult(runId, finalStatus, scannedRanges, discoveredHosts, plan.skipped.length);
    state.progress.phase = cancelled ? "cancelled" : timedOut ? "timed-out" : "completed";
    state.progress.currentRange = null;
    if (finalStatus === "success") state.progress.percent = 100;
    return {
      scannedRanges,
      discoveredHosts,
      skippedRanges: plan.skipped.length,
      runId,
      alreadyRunning: false,
      partial: finalStatus !== "success",
      cancelled
    };
  } catch (error) {
    state.progress.errors += 1;
    if (runId !== null) await persistRunResult(runId, "error", 0, 0, 0, error).catch(() => {});
    await run(
      "INSERT INTO network_events(event_type,severity,title,description,agent_id,created_at) VALUES(?,?,?,?,?,?)",
      ["scan_failed", "critical", "اسکن شبکه با خطا متوقف شد", error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500), SERVER_ID, new Date().toISOString()]
    ).catch(() => {});
    state.progress.phase = "error";
    state.progress.currentRange = null;
    console.error("server network discovery failed", error);
    throw error;
  } finally {
    state.scanning = false;
    state.cancelRequested = false;
  }
}

export async function scanServerHost(ip: string) {
  if (state.scanning) return { ok: false, alreadyRunning: true, found: false };
  if (net.isIP(ip) === 0) throw new Error("IP address is invalid.");
  state.scanning = true;
  state.cancelRequested = false;
  state.startedAt = new Date().toISOString();
  state.progress = { ...emptyProgress(), phase: "planning", totalRanges: 1, totalHosts: 1 };
  let runId: number | null = null;
  try {
    await initDb();
    const cfg = await getEffectiveScanConfig();
    const plan = await buildPlan(cfg);
    const version = net.isIP(ip);
    let subnet = "";
    if (version === 4) {
      const value = ipToInt(ip);
      const matching = plan.ranges.find((range) => {
        const info = cidrInfo(range.subnet);
        return info && value !== null && value > info.network && value < info.broadcast;
      });
      if (!matching) throw new Error("IP خارج از Subnetهای مجاز و برنامه‌ریزی‌شده است.");
      subnet = matching.subnet;
    } else {
      const neighbors = await getIpv6NeighborTable();
      if (!neighbors.some((item) => item.ip.toLowerCase() === ip.toLowerCase() && ["REACHABLE", "DELAY", "PROBE"].includes(item.state.toUpperCase()))) {
        throw new Error("اسکن IPv6 فقط برای همسایه‌هایی مجاز است که در Neighbor Cache سیستم‌عامل ثبت شده‌اند.");
      }
    }
    state.progress.phase = "scanning";
    const directoryByIp = await loadDirectoryByIp();
    const dhcpResult = await getDhcpLeases();
    const dhcpByIp = new Map<string, DhcpLease>(dhcpResult.leases.map((lease) => [lease.ip, lease] as const));
    const gatewayIps = new Set(await detectDefaultGatewayIps());
    const arp = version === 4 ? await getArpTable() : new Map<string,string>();
    const latencyMs = cfg.profile === "passive" ? null : await ping(ip);
    if (state.cancelRequested) { state.progress.phase = "cancelled"; return { ok: false, cancelled: true, found: false }; }
    const tcpDiscovered = cfg.profile === "full" && latencyMs === null && !arp.has(ip)
      ? await tcpConnectDiscovery(ip) : false;
    if (state.cancelRequested) { state.progress.phase = "cancelled"; return { ok: false, cancelled: true, found: false }; }
    const ipv6Neighbor = version === 6 ? (await getIpv6NeighborTable()).find((item) => item.ip.toLowerCase() === ip.toLowerCase()) : null;
    if (latencyMs === null && !arp.has(ip) && !tcpDiscovered && !ipv6Neighbor) {
      state.progress.phase = "completed";
      return { ok: true, found: false, ip, reason: "no-discovery-evidence" };
    }
    runId = await runWithId("INSERT INTO network_scan_runs(started_at,status) VALUES(?,?)", [state.startedAt, "running"]);
    await run("INSERT OR REPLACE INTO network_scan_run_ranges(run_id,subnet,status) VALUES(?,?,?)", [runId, "single-ip:" + ip, "running"]);
    const host = await describeHost(ip, latencyMs, cfg, arp, directoryByIp, gatewayIps, dhcpByIp, tcpDiscovered);
    if (state.cancelRequested) {
      await run("UPDATE network_scan_run_ranges SET status=? WHERE run_id=? AND subnet=?", ["cancelled", runId, "single-ip:" + ip]);
      await persistRunResult(runId, "cancelled", 0, 0, 0);
      state.progress.phase = "cancelled";
      return { ok: false, cancelled: true, found: false, runId };
    }
    if (ipv6Neighbor && !host.mac) host.mac = ipv6Neighbor.mac;
    if (version === 6 && ipv6Neighbor) {
      host.method = "ipv6-neighbor" + (latencyMs === null ? "" : "+icmp") + (tcpDiscovered ? "+tcp-connect" : "");
      host.diagnostics.arp = "not-applicable";
      host.diagnostics.ipv6Neighbor = ipv6Neighbor.state.toLowerCase();
      host.vendor = lookupMacVendor(host.mac);
      const classification = classifyDevice({ method: host.method, hostname: host.hostname, mac: host.mac, vendor: host.vendor, services: host.services });
      host.deviceType = classification.deviceType;
      host.confidence = classification.confidence;
      host.evidence = classification.evidence;
      host.diagnostics.deviceClassification = classification.confidence >= 0.75 ? "high-confidence" : classification.confidence >= 0.5 ? "medium-confidence" : "low-confidence";
    }
    const now = new Date().toISOString();
    const stableMac = stableMacIdentity(host.mac);
    const identityKey = stableMac ? "mac:" + stableMac : "ip:" + ip;
    const previous = await all<{ last_seen: string; mac: string | null; device_type: string | null; services: string | null; identity_diagnostics: string | null; evidence_json: string | null }>(
      "SELECT last_seen,mac,device_type,services,identity_diagnostics,evidence_json FROM network_hosts WHERE agent_id=? AND ip=? LIMIT 1", [SERVER_ID, ip]
    );
    const previousEvidence = (() => { try { return JSON.parse(previous[0]?.evidence_json || "{}"); } catch { return {}; } })();
    const serviceDetails = preserveServiceVersionEvidence(previousEvidence.serviceDetails, host.serviceDetails, host.diagnostics.tcpServices !== undefined);
    const existing = await all<{ subnet: string | null }>("SELECT subnet FROM network_hosts WHERE agent_id=? AND ip=? LIMIT 1", [SERVER_ID, ip]);
    subnet = subnet || existing[0]?.subnet || "";
    if (!previous.length) {
      const discoveryEvent=buildDeviceDiscoveryEvent({deviceType:host.deviceType,confidence:host.confidence,hostname:host.hostname,ip,mac:host.mac,subnet,method:host.method,vendor:host.vendor,services:host.services});
      await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
        [discoveryEvent.eventType,discoveryEvent.severity,discoveryEvent.title,discoveryEvent.description,SERVER_ID,ip,now]);
    } else {
      const oldMac = stableMacIdentity(previous[0].mac || "");
      const newMac = stableMacIdentity(host.mac || "");
      if (oldMac && newMac && oldMac !== newMac) {
        await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
          ["device_mac_changed","warning","آدرس MAC دستگاه تغییر کرده است",oldMac + " → " + newMac,SERVER_ID,ip,now]);
      }
      if (previous[0].device_type && previous[0].device_type !== "unknown" && host.confidence >= 0.65 && previous[0].device_type !== host.deviceType) {
        await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
          ["device_type_changed","info","نوع دستگاه با شواهد جدید تغییر تشخیص داده شد",previous[0].device_type + " → " + host.deviceType,SERVER_ID,ip,now]);
      }
      const oldTcp = (() => { try { return JSON.parse(previous[0].identity_diagnostics || "{}").tcpServices !== undefined; } catch { return false; } })();
      const oldServices = (() => { try { return JSON.parse(previous[0].services || "[]").sort().join(","); } catch { return ""; } })();
      if (oldTcp && host.diagnostics.tcpServices !== undefined && oldServices !== [...host.services].sort().join(",")) {
        await run("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at) VALUES(?,?,?,?,?,?,?)",
          ["device_services_changed","info","سرویس‌های فعال دستگاه تغییر کرده‌اند",oldServices + " → " + host.services.join(", "),SERVER_ID,ip,now]);
      }
    }
    await run(UPSERT_HOST, [
      SERVER_ID, ip, host.hostname, host.username, host.mac, "server-rescan", subnet, host.method,
      JSON.stringify(host.diagnostics), host.deviceType, JSON.stringify(host.services), host.latencyMs, (host.latencyMs !== null || host.method.includes("tcp-connect") || host.services.length > 0 || Boolean(ipv6Neighbor && ["REACHABLE", "DELAY", "PROBE"].includes(ipv6Neighbor.state.toUpperCase()))) ? 1 : 0, now,
      previous[0]?.last_seen || now, now, host.vendor, host.confidence,
      JSON.stringify({ methods: host.method.split("+"), evidence: host.evidence, diagnostics: host.diagnostics, serviceDetails }), identityKey
    ]);
    await run("INSERT OR REPLACE INTO network_scan_host_snapshots(run_id,identity_key,agent_id,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      [runId, identityKey, SERVER_ID, ip, host.mac, host.hostname, host.deviceType, JSON.stringify(host.services), subnet, host.confidence, JSON.stringify({ methods: host.method.split("+"), evidence: host.evidence, diagnostics: host.diagnostics, serviceDetails })]);
    await run("UPDATE network_scan_run_ranges SET status=? WHERE run_id=? AND subnet=?", ["success", runId, "single-ip:" + ip]);
    await persistRunResult(runId, "success", 1, 1, 0);
    state.progress = { ...state.progress, phase: "completed", scannedHosts: 1, discoveredHosts: 1, completedRanges: 1, percent: 100, currentRange: null };
    return { ok: true, found: true, ip, hostname: host.hostname, deviceType: host.deviceType, confidence: host.confidence, runId };
  } catch (error) {
    if (runId !== null) await persistRunResult(runId, "error", 0, 0, 0, error).catch(() => {});
    state.progress.phase = "error";
    state.progress.errors += 1;
    throw error;
  } finally {
    state.scanning = false;
    state.cancelRequested = false;
  }
}

export function cancelServerScan() {
  if (!state.scanning) return false;
  state.cancelRequested = true;
  return true;
}

export function serverScanStatus() {
  return {
    scanning: state.scanning,
    startedAt: state.startedAt,
    cancelRequested: Boolean(state.cancelRequested),
    progress: { ...state.progress }
  };
}
