import dgram from "node:dgram";

export type SnmpVarBind = { oid: string; type: number; value: string };
export type SwitchPortLearning = {
  mac: string;
  bridgePort: number;
  ifIndex: number | null;
  portName: string;
  vlanId: number | null;
};
export type SwitchVlan = { vlanId: number; name: string };
export type SwitchNeighbor = {
  protocol: "LLDP" | "CDP";
  localPort: string;
  chassisId: string;
  systemName: string;
  remotePortId: string;
  remotePortDescription: string;
};
export type SnmpSwitchDiscovery = {
  ip: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  vendor: string;
  isSwitch: boolean;
  ports: SwitchPortLearning[];
  vlans: SwitchVlan[];
  neighbors: SwitchNeighbor[];
  diagnostics: Record<string, string>;
  observedAt: string;
};

const OID = {
  sysDescr: "1.3.6.1.2.1.1.1",
  sysObjectId: "1.3.6.1.2.1.1.2",
  sysName: "1.3.6.1.2.1.1.5",
  ifDescr: "1.3.6.1.2.1.2.2.1.2",
  ifName: "1.3.6.1.2.1.31.1.1.1.1",
  bridgePortIfIndex: "1.3.6.1.2.1.17.1.4.1.2",
  bridgeFdbPort: "1.3.6.1.2.1.17.4.3.1.2",
  vlanFdbPort: "1.3.6.1.2.1.17.7.1.2.2.1.2",
  vlanFdbId: "1.3.6.1.2.1.17.7.1.4.2.1.3",
  vlanStaticName: "1.3.6.1.2.1.17.7.1.4.3.1.1",
  lldpLocalPortDescription: "1.0.8802.1.1.2.1.3.7.1.3.1.1.3",
  lldpChassis: "1.0.8802.1.1.2.1.4.1.1.5",
  lldpPort: "1.0.8802.1.1.2.1.4.1.1.7",
  lldpPortDescription: "1.0.8802.1.1.2.1.4.1.1.8",
  lldpSystemName: "1.0.8802.1.1.2.1.4.1.1.9",
  cdpDeviceId: "1.3.6.1.4.1.9.9.23.1.2.1.1.6",
  cdpDevicePort: "1.3.6.1.4.1.9.9.23.1.2.1.1.7",
  cdpPlatform: "1.3.6.1.4.1.9.9.23.1.2.1.1.8"
};

function encodeLength(length: number): Buffer {
  if (length < 128) return Buffer.from([length]);
  const bytes: number[] = [];
  let value = length;
  while (value > 0) { bytes.unshift(value & 0xff); value >>>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}
function encodeInteger(value: number): Buffer {
  let n = Math.max(0, Math.trunc(value));
  const bytes: number[] = [n & 0xff];
  n = Math.floor(n / 256);
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
}
function encodeOid(value: string): Buffer {
  const parts = value.split(".").filter(Boolean).map(Number);
  if (parts.length < 2 || parts.some((part) => !Number.isInteger(part) || part < 0)) throw new Error("Invalid OID");
  const encoded: number[] = [];
  const append = (part: number) => {
    const bytes = [part & 0x7f];
    let rest = Math.floor(part / 128);
    while (rest > 0) { bytes.unshift((rest & 0x7f) | 0x80); rest = Math.floor(rest / 128); }
    for (let i = 0; i < bytes.length - 1; i++) bytes[i] |= 0x80;
    encoded.push(...bytes);
  };
  append(parts[0] * 40 + parts[1]);
  for (const part of parts.slice(2)) append(part);
  return tlv(0x06, Buffer.from(encoded));
}
function makeRequest(community: string, oid: string, requestId: number): Buffer {
  const binding = tlv(0x30, Buffer.concat([encodeOid(oid), tlv(0x05, Buffer.alloc(0))]));
  const bindings = tlv(0x30, binding);
  const pdu = tlv(0xa5, Buffer.concat([
    encodeInteger(requestId), encodeInteger(0), encodeInteger(20), bindings
  ]));
  return tlv(0x30, Buffer.concat([
    encodeInteger(1), tlv(0x04, Buffer.from(community, "utf8")), pdu
  ]));
}
type Tlv = { tag: number; start: number; end: number; next: number };
function readTlv(packet: Buffer, offset: number): Tlv | null {
  if (offset + 2 > packet.length) return null;
  const tag = packet[offset];
  let length = packet[offset + 1];
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (!count || count > 4 || offset + 2 + count > packet.length) return null;
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + packet[offset + 2 + i];
    header += count;
  }
  const start = offset + header;
  const end = start + length;
  return end <= packet.length ? { tag, start, end, next: end } : null;
}
function decodeInteger(packet: Buffer, item: Tlv): number {
  let value = 0;
  for (let i = item.start; i < item.end; i++) value = value * 256 + packet[i];
  if (item.end > item.start && (packet[item.start] & 0x80)) value -= 2 ** ((item.end - item.start) * 8);
  return value;
}
function decodeOid(packet: Buffer, item: Tlv): string {
  const values: number[] = [];
  let current = 0;
  for (let i = item.start; i < item.end; i++) {
    current = current * 128 + (packet[i] & 0x7f);
    if (!(packet[i] & 0x80)) { values.push(current); current = 0; }
  }
  if (!values.length) return "";
  const first = values.shift()!;
  const head = first < 40 ? [0, first] : first < 80 ? [1, first - 40] : [2, first - 80];
  return [...head, ...values].join(".");
}
export function parseSnmpResponse(packet: Buffer): { requestId: number; errorStatus: number; bindings: SnmpVarBind[] } | null {
  const outer = readTlv(packet, 0);
  if (!outer || outer.tag !== 0x30) return null;
  const version = readTlv(packet, outer.start);
  const community = version && readTlv(packet, version.next);
  const pdu = community && readTlv(packet, community.next);
  if (!pdu || pdu.tag !== 0xa2) return null;
  const request = readTlv(packet, pdu.start);
  const error = request && readTlv(packet, request.next);
  const errorIndex = error && readTlv(packet, error.next);
  const list = errorIndex && readTlv(packet, errorIndex.next);
  if (!request || !error || !list || list.tag !== 0x30) return null;
  const bindings: SnmpVarBind[] = [];
  let offset = list.start;
  while (offset < list.end) {
    const pair = readTlv(packet, offset);
    if (!pair || pair.tag !== 0x30) break;
    const oid = readTlv(packet, pair.start);
    const value = oid && readTlv(packet, oid.next);
    if (!oid || oid.tag !== 0x06 || !value) break;
    let decoded = "";
    if (value.tag === 0x02 || value.tag === 0x41 || value.tag === 0x42 || value.tag === 0x43) decoded = String(decodeInteger(packet, value));
    else if (value.tag === 0x06) decoded = decodeOid(packet, value);
    else if (value.tag === 0x40 && value.end - value.start === 4) decoded = Array.from(packet.subarray(value.start, value.end)).join(".");
    else if (value.tag === 0x04) decoded = packet.toString("utf8", value.start, value.end).replace(/\0/g, "").trim();
    bindings.push({ oid: decodeOid(packet, oid), type: value.tag, value: decoded });
    offset = pair.next;
  }
  return { requestId: decodeInteger(packet, request), errorStatus: decodeInteger(packet, error), bindings };
}
function oidHasPrefix(oid: string, prefix: string): boolean {
  return oid === prefix || oid.startsWith(prefix + ".");
}
function suffix(oid: string, root: string): number[] {
  return oid.startsWith(root + ".") ? oid.slice(root.length + 1).split(".").map(Number) : [];
}
function macFromSuffix(parts: number[]): string {
  if (parts.length !== 6 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return "";
  return parts.map((part) => part.toString(16).padStart(2, "0")).join(":");
}
function vendorFromDescription(value: string): string {
  const text = value.toLowerCase();
  if (/cisco|1\.3\.6\.1\.4\.1\.9(?:\.|$)/.test(text)) return "Cisco";
  if (/aruba|hewlett.?packard|hpe|procurve/.test(text)) return "Hewlett Packard Enterprise";
  if (/juniper|1\.3\.6\.1\.4\.1\.2636(?:\.|$)/.test(text)) return "Juniper";
  if (/fortinet|fortigate|1\.3\.6\.1\.4\.1\.12356(?:\.|$)/.test(text)) return "Fortinet";
  if (/ubiquiti|unifi/.test(text)) return "Ubiquiti";
  if (/mikrotik/.test(text)) return "MikroTik";
  if (/tp-link|tplink/.test(text)) return "TP-Link";
  if (/dell/.test(text)) return "Dell";
  if (/netgear/.test(text)) return "NETGEAR";
  if (/extreme networks/.test(text)) return "Extreme Networks";
  return "";
}
let nextRequestId = 1000;
async function request(ip: string, community: string, oid: string, timeoutMs: number, port = 161): Promise<SnmpVarBind[]> {
  const requestId = ++nextRequestId;
  const packet = makeRequest(community, oid, requestId);
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let settled = false;
    const finish = (value: SnmpVarBind[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(() => finish([]), timeoutMs);
    socket.once("error", () => finish([]));
    socket.once("message", (message, remote) => {
      if (remote.address !== ip) return;
      const response = parseSnmpResponse(message);
      if (!response || response.requestId !== requestId || response.errorStatus !== 0) return finish([]);
      finish(response.bindings);
    });
    socket.send(packet, port, ip, (error) => { if (error) finish([]); });
  });
}
async function walk(ip: string, community: string, root: string, maxRows = 256, port = 161, timeoutMs = 1300): Promise<SnmpVarBind[]> {
  const result: SnmpVarBind[] = [];
  let cursor = root;
  for (let page = 0; page < Math.ceil(maxRows / 20) + 1 && result.length < maxRows; page++) {
    const bindings = await request(ip, community, cursor, timeoutMs, port);
    if (!bindings.length) break;
    let advanced = false;
    for (const binding of bindings) {
      if (!oidHasPrefix(binding.oid, root) || binding.oid === cursor) continue;
      result.push(binding);
      cursor = binding.oid;
      advanced = true;
      if (result.length >= maxRows) break;
    }
    if (!advanced) break;
  }
  return result;
}
async function scalar(ip: string, community: string, root: string, port = 161, timeoutMs = 1300): Promise<string> {
  const values = await request(ip, community, root + ".0", timeoutMs, port);
  return values.find((item) => item.oid === root + ".0")?.value || "";
}
function mapNeighborRows(
  protocol: "LLDP" | "CDP",
  chassisRows: SnmpVarBind[],
  nameRows: SnmpVarBind[],
  portRows: SnmpVarBind[],
  descriptionRows: SnmpVarBind[],
  chassisRoot: string,
  nameRoot: string,
  portRoot: string,
  descriptionRoot: string
): SwitchNeighbor[] {
  const names = new Map(nameRows.map((item) => [suffix(item.oid, nameRoot).slice(-3).join("."), item.value]));
  const ports = new Map(portRows.map((item) => [suffix(item.oid, portRoot).slice(-3).join("."), item.value]));
  const descriptions = new Map(descriptionRows.map((item) => [suffix(item.oid, descriptionRoot).slice(-3).join("."), item.value]));
  return chassisRows.map((item) => {
    const index = suffix(item.oid, chassisRoot).slice(-3).join(".");
    const parts = index.split(".");
    return {
      protocol,
      localPort: parts.length >= 2 ? parts[1] : "",
      chassisId: item.value,
      systemName: names.get(index) || "",
      remotePortId: ports.get(index) || "",
      remotePortDescription: descriptions.get(index) || ""
    };
  }).filter((item) => item.chassisId || item.systemName || item.remotePortId);
}

export function parseSwitchTables(input: {
  ip: string; sysName: string; sysDescr: string; sysObjectId: string;
  ifNames: SnmpVarBind[]; ifDescrs: SnmpVarBind[]; bridgePorts: SnmpVarBind[];
  bridgeFdb: SnmpVarBind[]; vlanFdb: SnmpVarBind[]; vlanFdbIds: SnmpVarBind[]; vlanNames: SnmpVarBind[];
  lldpLocalPortDescriptions: SnmpVarBind[]; lldpChassis: SnmpVarBind[]; lldpNames: SnmpVarBind[]; lldpPorts: SnmpVarBind[]; lldpDescriptions: SnmpVarBind[];
  cdpNames: SnmpVarBind[]; cdpPorts: SnmpVarBind[]; cdpPlatforms: SnmpVarBind[];
}): SnmpSwitchDiscovery {
  const ifNames = new Map(input.ifNames.map((item) => [suffix(item.oid, OID.ifName)[0], item.value]));
  const ifDescrs = new Map(input.ifDescrs.map((item) => [suffix(item.oid, OID.ifDescr)[0], item.value]));
  const bridgeToIf = new Map(input.bridgePorts.map((item) => [suffix(item.oid, OID.bridgePortIfIndex)[0], Number(item.value)]));
  const ifToName = new Map<number,string>();
  for (const [ifIndex, name] of ifNames) ifToName.set(Number(ifIndex), name);
  for (const [ifIndex, name] of ifDescrs) if (!ifToName.has(Number(ifIndex))) ifToName.set(Number(ifIndex), name);
  const vlanNames = new Map(input.vlanNames.map((item) => [Number(suffix(item.oid, OID.vlanStaticName)[0]), item.value]));
  const fdbToVlan = new Map(input.vlanFdbIds.map((item) => [Number(item.value), Number(suffix(item.oid, OID.vlanFdbId)[0])]));
  const ports = new Map<string, SwitchPortLearning>();
  const addFdb = (item: SnmpVarBind, root: string, vlanAware: boolean) => {
    const index = suffix(item.oid, root);
    const vlanId = vlanAware ? fdbToVlan.get(index[0]) ?? null : null;
    const mac = macFromSuffix(vlanAware ? index.slice(1) : index);
    const bridgePort = Number(item.value);
    if (!mac || !Number.isInteger(bridgePort) || bridgePort <= 0) return;
    const ifIndex = bridgeToIf.get(bridgePort) ?? null;
    const portName = ifIndex === null ? "" : ifToName.get(ifIndex) || "";
    const key = [vlanId || 0, mac].join(":");
    ports.set(key, { mac, bridgePort, ifIndex, portName, vlanId });
  };
  // Prefer Q-BRIDGE entries when available: they preserve VLAN context and
  // avoid duplicating the same MAC once with and once without a VLAN ID.
  if (!input.vlanFdb.length) for (const item of input.bridgeFdb) addFdb(item, OID.bridgeFdbPort, false);
  for (const item of input.vlanFdb) addFdb(item, OID.vlanFdbPort, true);
  const vlanIds = new Set<number>([
    ...input.vlanNames.map((item) => Number(suffix(item.oid, OID.vlanStaticName)[0])),
    ...input.vlanFdbIds.map((item) => Number(suffix(item.oid, OID.vlanFdbId)[0])),
    ...Array.from(fdbToVlan.values())
  ].filter((id) => Number.isInteger(id) && id > 0 && id <= 4094));
  const vlans = Array.from(vlanIds).sort((a,b)=>a-b).map((vlanId) => ({ vlanId, name: vlanNames.get(vlanId) || "" }));
  const localPortNames = new Map(input.lldpLocalPortDescriptions.map((item) => [suffix(item.oid, OID.lldpLocalPortDescription)[0], item.value]));
  const lldp = mapNeighborRows("LLDP", input.lldpChassis, input.lldpNames, input.lldpPorts, input.lldpDescriptions, OID.lldpChassis, OID.lldpSystemName, OID.lldpPort, OID.lldpPortDescription).map((item) => ({ ...item, localPort: localPortNames.get(Number(item.localPort)) || item.localPort }));
  const cdpRoot = OID.cdpDeviceId;
  const cdp = input.cdpNames.map((item) => {
    const index = suffix(item.oid, cdpRoot).slice(-2).join(".");
    const parts = index.split(".");
    const port = input.cdpPorts.find((entry) => suffix(entry.oid, OID.cdpDevicePort).slice(-2).join(".") === index)?.value || "";
    const platform = input.cdpPlatforms.find((entry) => suffix(entry.oid, OID.cdpPlatform).slice(-2).join(".") === index)?.value || "";
    return { protocol: "CDP" as const, localPort: ifToName.get(Number(parts[0])) || parts[0] || "", chassisId: "", systemName: item.value, remotePortId: port, remotePortDescription: platform };
  });
  const neighbors = [...lldp, ...cdp];
  const vendor = vendorFromDescription(input.sysDescr + " " + input.sysObjectId);
  const isSwitch = Boolean(ports.size || neighbors.length || (input.bridgePorts.length > 0 && vendor) || /switch|catalyst|nexus|procurve|aruba|juniper|exos|ethernet.?switch|routeros/i.test(input.sysDescr));
  return {
    ip: input.ip, sysName: input.sysName, sysDescr: input.sysDescr, sysObjectId: input.sysObjectId,
    vendor, isSwitch, ports: Array.from(ports.values()), vlans, neighbors,
    diagnostics: {
      sysName: input.sysName ? "success" : "empty",
      sysDescr: input.sysDescr ? "success" : "empty",
      bridgeFdb: input.bridgeFdb.length || input.vlanFdb.length ? "success" : "empty-or-unsupported",
      vlanTable: input.vlanNames.length || input.vlanFdb.length ? "success" : "empty-or-unsupported",
      lldp: lldp.length ? "success" : "empty-or-unsupported",
      cdp: cdp.length ? "success" : "empty-or-unsupported"
    },
    observedAt: new Date().toISOString()
  };
}

export async function discoverSnmpSwitch(ip: string, community = String(process.env.NETWORK_SNMP_COMMUNITY || "").trim(), options: { port?: number; timeoutMs?: number } = {}): Promise<SnmpSwitchDiscovery | null> {
  if (!community || community.length > 128) return null;
  const port = Number(options.port || 161);
  const timeoutMs = Math.max(50, Math.min(5000, Number(options.timeoutMs || 1300)));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const [sysName, sysDescr, sysObjectId] = await Promise.all([
    scalar(ip, community, OID.sysName, port, timeoutMs), scalar(ip, community, OID.sysDescr, port, timeoutMs), scalar(ip, community, OID.sysObjectId, port, timeoutMs)
  ]);
  if (!sysName && !sysDescr && !sysObjectId) return null;
  const [ifNames, ifDescrs, bridgePorts, bridgeFdb, vlanFdb, vlanFdbIds, vlanNames, lldpLocalPortDescriptions, lldpChassis, lldpNames, lldpPorts, lldpDescriptions, cdpNames, cdpPorts, cdpPlatforms] = await Promise.all([
    walk(ip, community, OID.ifName, 256, port, timeoutMs), walk(ip, community, OID.ifDescr, 256, port, timeoutMs),
    walk(ip, community, OID.bridgePortIfIndex, 256, port, timeoutMs), walk(ip, community, OID.bridgeFdbPort, 512, port, timeoutMs),
    walk(ip, community, OID.vlanFdbPort, 512, port, timeoutMs), walk(ip, community, OID.vlanFdbId, 128, port, timeoutMs), walk(ip, community, OID.vlanStaticName, 128, port, timeoutMs),
    walk(ip, community, OID.lldpLocalPortDescription, 128, port, timeoutMs), walk(ip, community, OID.lldpChassis, 128, port, timeoutMs), walk(ip, community, OID.lldpSystemName, 128, port, timeoutMs),
    walk(ip, community, OID.lldpPort, 128, port, timeoutMs), walk(ip, community, OID.lldpPortDescription, 128, port, timeoutMs),
    walk(ip, community, OID.cdpDeviceId, 128, port, timeoutMs), walk(ip, community, OID.cdpDevicePort, 128, port, timeoutMs),
    walk(ip, community, OID.cdpPlatform, 128, port, timeoutMs)
  ]);
  return parseSwitchTables({
    ip, sysName, sysDescr, sysObjectId, ifNames, ifDescrs, bridgePorts, bridgeFdb,
    vlanFdb, vlanFdbIds, vlanNames, lldpLocalPortDescriptions, lldpChassis, lldpNames, lldpPorts, lldpDescriptions,
    cdpNames, cdpPorts, cdpPlatforms
  });
}
