import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import dgram from "node:dgram";

const execFileAsync = promisify(execFile);

export type LocalDiscoveryRecord = {
  ip: string;
  hostname: string;
  mac: string;
  services: string[];
  method: "mdns" | "ssdp";
  evidence: string[];
};

function dnsName(packet: Buffer, start: number): { name: string; next: number } {
  const labels: string[] = [];
  let offset = start;
  let next = start;
  let jumped = false;
  let guard = 0;
  while (offset < packet.length && guard++ < 128) {
    const length = packet[offset];
    if (length === 0) {
      if (!jumped) next = offset + 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (offset + 1 >= packet.length) break;
      const pointer = ((length & 0x3f) << 8) | packet[offset + 1];
      if (!jumped) next = offset + 2;
      offset = pointer;
      jumped = true;
      continue;
    }
    if (length & 0xc0 || offset + length + 1 > packet.length) break;
    labels.push(packet.toString("utf8", offset + 1, offset + 1 + length));
    offset += length + 1;
    if (!jumped) next = offset;
  }
  return { name: labels.join("."), next };
}

function mdnsQuery(): Buffer {
  const labels = ["_services", "_dns-sd", "_udp", "local"];
  const name = Buffer.concat([...labels.map((label) => Buffer.concat([Buffer.from([Buffer.byteLength(label)]), Buffer.from(label)])), Buffer.from([0])]);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(1, 4);
  const question = Buffer.alloc(4);
  question.writeUInt16BE(12, 0);
  question.writeUInt16BE(1, 2);
  return Buffer.concat([header, name, question]);
}

function parseMdns(packet: Buffer): { hostname: string; services: string[] } {
  if (packet.length < 12) return { hostname: "", services: [] };
  const questions = packet.readUInt16BE(4);
  const total = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
  let offset = 12;
  for (let i = 0; i < questions && offset < packet.length; i++) {
    offset = dnsName(packet, offset).next + 4;
  }
  const services = new Set<string>();
  let hostname = "";
  for (let i = 0; i < total && offset + 10 <= packet.length; i++) {
    const parsedName = dnsName(packet, offset);
    offset = parsedName.next;
    if (offset + 10 > packet.length) break;
    const type = packet.readUInt16BE(offset);
    const length = packet.readUInt16BE(offset + 8);
    const dataStart = offset + 10;
    const dataEnd = dataStart + length;
    if (dataEnd > packet.length) break;
    if (type === 12 && parsedName.name === "_services._dns-sd._udp.local") {
      const service = dnsName(packet, dataStart).name;
      if (service) services.add(service);
    } else if (type === 33) {
      const target = dnsName(packet, dataStart + 6).name;
      if (target && !hostname) hostname = target.replace(/\.local$/i, "");
      if (parsedName.name) services.add(parsedName.name);
    } else if (type === 1 && length === 4) {
      // The response source address is authoritative for this scan record; A records are retained as evidence only.
    }
    offset = dataEnd;
  }
  return { hostname, services: Array.from(services) };
}

export async function discoverMdns(timeoutMs = 1200): Promise<LocalDiscoveryRecord[]> {
  return new Promise((resolve) => {
    const records = new Map<string, LocalDiscoveryRecord>();
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try { socket.close(); } catch {}
      resolve(Array.from(records.values()));
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.on("error", finish);
    socket.on("message", (packet, remote) => {
      const parsed = parseMdns(packet);
      const ip = remote.address;
      if (!ip || ip.startsWith("224.") || ip === "0.0.0.0") return;
      const current = records.get(ip) || { ip, hostname: "", mac: "", services: [], method: "mdns" as const, evidence: [] };
      current.hostname ||= parsed.hostname;
      current.services = Array.from(new Set([...current.services, ...parsed.services]));
      current.evidence = ["multicast-dns-response", ...current.services];
      records.set(ip, current);
    });
    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(1);
        socket.send(mdnsQuery(), 5353, "224.0.0.251", (error) => { if (error) finish(); });
      } catch { finish(); }
    });
  });
}

export async function discoverSsdp(timeoutMs = 1400): Promise<LocalDiscoveryRecord[]> {
  return new Promise((resolve) => {
    const records = new Map<string, LocalDiscoveryRecord>();
    const socket = dgram.createSocket("udp4");
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try { socket.close(); } catch {}
      resolve(Array.from(records.values()));
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.on("error", finish);
    socket.on("message", (packet, remote) => {
      const text = packet.toString("utf8");
      const headers = new Map<string,string>();
      for (const line of text.split(/\r?\n/)) {
        const split = line.indexOf(":");
        if (split > 0) headers.set(line.slice(0, split).trim().toLowerCase(), line.slice(split + 1).trim());
      }
      const server = headers.get("server") || "";
      const st = headers.get("st") || headers.get("nt") || "";
      const usn = headers.get("usn") || "";
      const location = headers.get("location") || "";
      const current = records.get(remote.address) || {
        ip: remote.address, hostname: "", mac: "", services: [], method: "ssdp" as const, evidence: []
      };
      current.services = Array.from(new Set([...current.services, "SSDP", st, server].filter(Boolean)));
      current.evidence = ["ssdp-response", usn, location].filter(Boolean);
      records.set(remote.address, current);
    });
    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(1);
        const message = [
          "M-SEARCH * HTTP/1.1",
          "HOST: 239.255.255.250:1900",
          "MAN: \"ssdp:discover\"",
          "MX: 1",
          "ST: ssdp:all",
          "", ""
        ].join("\r\n");
        socket.send(Buffer.from(message), 1900, "239.255.255.250", (error) => { if (error) finish(); });
      } catch { finish(); }
    });
  });
}

export async function getIpv6NeighborTable(): Promise<Array<{ ip: string; mac: string; state: string; interfaceName: string }>> {
  const found = new Map<string, { ip: string; mac: string; state: string; interfaceName: string }>();
  try {
    if (process.platform === "win32") {
      const { stdout } = await execFileAsync("netsh", ["interface", "ipv6", "show", "neighbors"], { windowsHide: true, timeout: 4000 });
      for (const line of String(stdout || "").split(/\r?\n/)) {
        const match = line.trim().match(/^(?:\d+\s+)?([0-9a-f:]{3,39})\s+([0-9a-f-]{17})\s+(\S+)$/i);
        if (!match || !match[1].includes(":") || !match[2].includes("-")) continue;
        found.set(match[1].toLowerCase(), { ip: match[1].toLowerCase(), mac: match[2].replace(/-/g, ":").toLowerCase(), state: match[3], interfaceName: "" });
      }
    } else {
      const { stdout } = await execFileAsync("ip", ["-6", "neigh"], { timeout: 4000 });
      for (const line of String(stdout || "").split(/\r?\n/)) {
        const match = line.match(/^([0-9a-f:]+)\s+dev\s+(\S+)(?:\s+lladdr\s+([0-9a-f:]{17}))?.*?\b(REACHABLE|STALE|DELAY|PROBE|FAILED|INCOMPLETE)\b/i);
        if (!match) continue;
        found.set(match[1].toLowerCase(), { ip: match[1].toLowerCase(), mac: String(match[3] || ""), state: match[4].toUpperCase(), interfaceName: match[2] });
      }
    }
  } catch {}
  return Array.from(found.values());
}

export function enumerateInterfaces() {
  const interfaces = os.networkInterfaces();
  return Object.entries(interfaces).flatMap(([name, entries]) => (entries || []).map((entry) => ({
    name, address: entry.address, family: entry.family, netmask: entry.netmask,
    mac: entry.mac, internal: entry.internal, cidr: entry.cidr || null
  })));
}

export async function getLldpNeighbors(): Promise<Array<{ interfaceName: string; systemName: string; portId: string; chassisId: string; protocol: string }>> {
  if (process.platform === "win32") {
    try {
      const script = "Import-Module NetAdapter -ErrorAction Stop; Get-NetAdapterLldp -ErrorAction Stop | ConvertTo-Json -Depth 8 -Compress";
      const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        windowsHide: true, timeout: 4000, maxBuffer: 1024 * 1024
      });
      const parsed = JSON.parse(String(stdout || "[]"));
      const items = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
      const find = (value: any, pattern: RegExp, depth = 0): string => {
        if (!value || typeof value !== "object" || depth > 8) return "";
        for (const [key, child] of Object.entries(value)) {
          if (pattern.test(key) && (typeof child === "string" || typeof child === "number")) return String(child);
          const nested = find(child, pattern, depth + 1);
          if (nested) return nested;
        }
        return "";
      };
      return items.map((item: any) => ({
        interfaceName: String(item.Name || item.InterfaceAlias || item.InterfaceDescription || ""),
        systemName: find(item, /remote.*system.*name|systemname|chassisname/i),
        portId: find(item, /remote.*port.*id|portid/i),
        chassisId: find(item, /remote.*chassis.*id|chassisid/i),
        protocol: "LLDP"
      })).filter((item: any) => item.systemName || item.portId || item.chassisId);
    } catch { return []; }
  }
  try {
    const { stdout } = await execFileAsync("lldpcli", ["show", "neighbors", "-f", "json"], { timeout: 3000, maxBuffer: 1024 * 1024 });
    const data = JSON.parse(String(stdout || "{}"));
    const result: Array<{ interfaceName: string; systemName: string; portId: string; chassisId: string; protocol: string }> = [];
    const interfaces = data?.lldp?.interface || {};
    for (const [interfaceName, value] of Object.entries<any>(interfaces)) {
      const rawNeighbors = value?.chassis;
      const neighbors = Array.isArray(rawNeighbors) ? rawNeighbors : rawNeighbors && typeof rawNeighbors === "object" ? Object.values(rawNeighbors) : [];
      const field = (item: any): string => {
        if (Array.isArray(item)) return String(item[0]?.value || item[0]?.id?.value || "");
        if (item && typeof item === "object") return String(item.value || item.id?.value || "");
        return String(item || "");
      };
      for (const neighbor of neighbors as any[]) {
        result.push({
          interfaceName,
          systemName: field(neighbor?.name) || field(neighbor?.descr),
          portId: field(neighbor?.port?.id) || field(neighbor?.port),
          chassisId: field(neighbor?.id) || field(neighbor?.chassisid),
          protocol: field(value?.via) || field(neighbor?.via) || "LLDP"
        });
      }
    }
    return result;
  } catch { return []; }
}

export type DhcpLease = { ip: string; mac: string; hostname: string; state: string; expiresAt: string };

let dhcpCache: { at: number; value: { status: "disabled" | "unsupported" | "success" | "error"; leases: DhcpLease[] } } | null = null;
let dhcpPending: Promise<{ status: "disabled" | "unsupported" | "success" | "error"; leases: DhcpLease[] }> | null = null;

export async function getDhcpLeases(): Promise<{ status: "disabled" | "unsupported" | "success" | "error"; leases: DhcpLease[] }> {
  if (dhcpCache && Date.now() - dhcpCache.at < 30_000) return dhcpCache.value;
  if (!dhcpPending) dhcpPending = readDhcpLeases();
  try {
    const value = await dhcpPending;
    dhcpCache = { at: Date.now(), value };
    return value;
  } finally {
    dhcpPending = null;
  }
}

async function readDhcpLeases(): Promise<{ status: "disabled" | "unsupported" | "success" | "error"; leases: DhcpLease[] }> {
  const server = String(process.env.NETWORK_DHCP_SERVER || "").trim();
  const scope = String(process.env.NETWORK_DHCP_SCOPE || "").trim();
  if (!server || !scope) return { status: "disabled", leases: [] };
  if (process.platform !== "win32") return { status: "unsupported", leases: [] };
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(scope) || scope.split(".").some((part) => Number(part) > 255)) {
    return { status: "error", leases: [] };
  }
  const script = "$ErrorActionPreference='Stop'; Import-Module DhcpServer -ErrorAction Stop; Get-DhcpServerv4Lease -ComputerName $env:NETWORK_DHCP_SERVER -ScopeId $env:NETWORK_DHCP_SCOPE | Select-Object IPAddress,ClientId,HostName,AddressState,LeaseExpiryTime | ConvertTo-Json -Depth 3 -Compress";
  try {
    const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, timeout: 8000, maxBuffer: 2 * 1024 * 1024, env: process.env
    });
    const parsed = JSON.parse(String(stdout || "[]"));
    const values = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    const leases = values.map((item: any) => ({
      ip: String(item.IPAddress || "").trim(),
      mac: String(item.ClientId || "").replace(/-/g, ":").toLowerCase(),
      hostname: String(item.HostName || "").trim(),
      state: String(item.AddressState || "").trim(),
      expiresAt: String(item.LeaseExpiryTime || "")
    })).filter((item: DhcpLease) => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(item.ip) && /^active(?:reservation)?$/i.test(item.state));
    return { status: "success", leases };
  } catch {
    return { status: "error", leases: [] };
  }
}

type SnmpBinding = { oid: number[]; tag: number; value: Buffer };

function berLength(length: number): Buffer {
  if (length < 128) return Buffer.from([length]);
  const bytes: number[] = [];
  let value = length;
  while (value > 0) { bytes.unshift(value & 0xff); value >>>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function berTlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), berLength(value.length), value]);
}

function encodeBase128(value: number): number[] {
  const bytes = [value & 0x7f];
  let current = Math.floor(value / 128);
  while (current > 0) { bytes.unshift((current & 0x7f) | 0x80); current = Math.floor(current / 128); }
  return bytes;
}

function encodeOid(oid: number[]): Buffer {
  const first = 40 * oid[0] + oid[1];
  return berTlv(0x06, Buffer.from([ ...encodeBase128(first), ...oid.slice(2).flatMap(encodeBase128) ]));
}

function encodeSmallInteger(value: number): Buffer {
  return berTlv(0x02, Buffer.from([value & 0x7f]));
}

function readBer(packet: Buffer, offset: number) {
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
  return { tag, length, valueStart, next, value: packet.subarray(valueStart, next) };
}

export function decodeSnmpOid(bytes: Buffer): number[] {
  const encoded: number[] = [];
  let value = 0;
  for (const byte of bytes) {
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) { encoded.push(value); value = 0; }
  }
  if (!encoded.length) return [];
  const first = encoded.shift()!;
  const head = first < 40 ? [0, first] : first < 80 ? [1, first - 40] : [2, first - 80];
  return [...head, ...encoded];
}

function parseSnmpBindings(packet: Buffer): SnmpBinding[] {
  const outer = readBer(packet, 0);
  if (!outer || outer.tag !== 0x30) return [];
  const version = readBer(packet, outer.valueStart);
  const community = version && readBer(packet, version.next);
  const pdu = community && readBer(packet, community.next);
  if (!pdu || pdu.tag !== 0xa2) return [];
  const requestId = readBer(packet, pdu.valueStart);
  const errorStatus = requestId && readBer(packet, requestId.next);
  const errorIndex = errorStatus && readBer(packet, errorStatus.next);
  const list = errorIndex && readBer(packet, errorIndex.next);
  if (!list || list.tag !== 0x30 || (errorStatus?.value[0] || 0) !== 0) return [];
  const result: SnmpBinding[] = [];
  let offset = list.valueStart;
  while (offset < list.next && result.length < 64) {
    const binding = readBer(packet, offset);
    if (!binding || binding.tag !== 0x30) break;
    const oid = readBer(packet, binding.valueStart);
    const value = oid && readBer(packet, oid.next);
    if (!oid || oid.tag !== 0x06 || !value) break;
    result.push({ oid: decodeSnmpOid(oid.value), tag: value.tag, value: value.value });
    offset = binding.next;
  }
  return result;
}

async function snmpGetBulk(ip: string, community: string, oid: number[], repetitions: number): Promise<SnmpBinding[]> {
  const dgram = await import("node:dgram");
  const crypto = await import("node:crypto");
  const requestId = crypto.randomInt(1, 127);
  const variable = berTlv(0x30, Buffer.concat([encodeOid(oid), berTlv(0x05, Buffer.alloc(0))]));
  const pdu = berTlv(0xa5, Buffer.concat([
    encodeSmallInteger(requestId), encodeSmallInteger(0), encodeSmallInteger(repetitions), berTlv(0x30, variable)
  ]));
  const packet = berTlv(0x30, Buffer.concat([
    encodeSmallInteger(1), berTlv(0x04, Buffer.from(community)), pdu
  ]));
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let done = false;
    const finish = (result: SnmpBinding[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve(result);
    };
    const timer = setTimeout(() => finish([]), 850);
    socket.once("error", () => finish([]));
    socket.once("message", (message, remote) => finish(remote.address === ip ? parseSnmpBindings(message) : []));
    socket.send(packet, 161, ip, (error) => { if (error) finish([]); });
  });
}

function compareOid(left: number[], right: number[]) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}

function oidStartsWith(oid: number[], prefix: number[]) {
  return oid.length >= prefix.length && prefix.every((part, index) => oid[index] === part);
}

function decodeSnmpInteger(value: Buffer): number {
  let result = 0;
  for (const byte of value) result = result * 256 + byte;
  return result;
}

async function walkFdbTable(ip: string, community: string, base: number[], vlanIndexed: boolean, maxEntries: number, shouldStop: () => boolean) {
  const rows: Array<{ mac: string; port: number; vlanId: number | null }> = [];
  let cursor = base;
  for (let page = 0; page < 8 && rows.length < maxEntries && !shouldStop(); page++) {
    const bindings = await snmpGetBulk(ip, community, cursor, Math.min(16, maxEntries - rows.length));
    if (!bindings.length) break;
    let progressed = false;
    for (const binding of bindings) {
      if (!oidStartsWith(binding.oid, base)) return rows;
      if (compareOid(binding.oid, cursor) <= 0) continue;
      cursor = binding.oid;
      progressed = true;
      if (binding.tag !== 0x02) continue;
      const suffix = binding.oid.slice(base.length);
      if (suffix.length < (vlanIndexed ? 7 : 6)) continue;
      const macParts = suffix.slice(-6);
      if (macParts.length !== 6 || macParts.some((part) => part < 0 || part > 255)) continue;
      const mac = macParts.map((part) => part.toString(16).padStart(2, "0")).join(":");
      const first = macParts[0];
      if ((first & 3) !== 0 || /^00:00:00:00:00:00$/.test(mac)) continue;
      const port = decodeSnmpInteger(binding.value);
      if (port <= 0 || port > 65535) continue;
      const vlanId = vlanIndexed ? suffix[suffix.length - 7] : null;
      rows.push({ mac, port, vlanId: vlanId && vlanId >= 1 && vlanId <= 4094 ? vlanId : null });
      if (rows.length >= maxEntries) break;
    }
    if (!progressed) break;
  }
  return rows;
}

export async function walkSnmpBridgeFdb(ip: string, maxEntries = 128, shouldStop: () => boolean = () => false): Promise<Array<{ mac: string; port: number; vlanId: number | null; source: "q-bridge" | "bridge-mib" }>> {
  const community = String(process.env.NETWORK_SNMP_COMMUNITY || "").trim();
  if (!community || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || shouldStop()) return [];
  const qBridgeBase = [1,3,6,1,2,1,17,7,1,2,2,1,2];
  const bridgeBase = [1,3,6,1,2,1,17,4,3,1,2];
  const vlanRows = await walkFdbTable(ip, community, qBridgeBase, true, maxEntries, shouldStop);
  if (vlanRows.length) return vlanRows.map((row) => ({ ...row, source: "q-bridge" as const }));
  const bridgeRows = await walkFdbTable(ip, community, bridgeBase, false, maxEntries, shouldStop);
  return bridgeRows.map((row) => ({ ...row, source: "bridge-mib" as const }));
}
