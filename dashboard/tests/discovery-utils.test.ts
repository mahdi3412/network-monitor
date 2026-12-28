import test from "node:test";
import assert from "node:assert/strict";
import { classifyDevice, lookupMacVendor, mergeHostIdentity, mergeProbeResultsWithArp } from "../lib/discovery-utils";
import { decodeSnmpOid } from "../lib/local-discovery";

test("ARP fallback includes probed hosts that block ICMP without including unrelated cached neighbours", () => {
  const results = [
    { ip: "192.0.2.10", latencyMs: 4 },
    { ip: "192.0.2.11", latencyMs: null },
    { ip: "192.0.2.12", latencyMs: null }
  ];
  const arp = new Map([
    ["192.0.2.11", "00:11:22:33:44:55"],
    ["192.0.2.99", "00:11:22:33:44:99"]
  ]);
  assert.deepEqual(mergeProbeResultsWithArp(results, arp), [
    { ip: "192.0.2.10", latencyMs: 4 },
    { ip: "192.0.2.11", latencyMs: null }
  ]);
});

test("device classification uses confidence and evidence instead of a single open port", () => {
  const printer = classifyDevice({ services: ["Printer"], mac: "00:1e:8c:11:22:33" });
  assert.equal(printer.deviceType, "printer");
  assert.equal(printer.confidence, 0.9);
  assert.equal(printer.vendor, "Hewlett Packard");
  assert.ok(printer.evidence.includes("printer-service"));
  const weak = classifyDevice({ services: [], mac: "02:00:00:11:22:33" });
  assert.equal(weak.deviceType, "unknown");
  assert.ok(weak.confidence < 0.3);
});

test("IPP and LPD service evidence identifies network printers", () => {
  assert.equal(classifyDevice({ services: ["IPP"] }).deviceType, "network_printer");
});

test("device signatures cover cameras, phones, NAS and network equipment", () => {
  assert.equal(classifyDevice({ services: ["RTSP"] }).deviceType, "camera_nvr");
  assert.equal(classifyDevice({ services: ["SIP"] }).deviceType, "ip_phone");
  assert.equal(classifyDevice({ services: ["NAS"] }).deviceType, "nas_storage");
  assert.equal(classifyDevice({ services: ["SNMP"], vendor: "Cisco" }).deviceType, "switch");
  assert.equal(classifyDevice({ hostname: "ap-office" }).deviceType, "access_point");
  assert.equal(classifyDevice({ hostname: "edge-firewall" }).deviceType, "firewall");
});

test("NetBIOS identity contributes moderate workstation confidence", () => {
  const result = classifyDevice({ method: "icmp+netbios", hostname: "PC-01" });
  assert.equal(result.deviceType, "workstation");
  assert.equal(result.confidence, 0.62);
});

test("gateway and Active Directory OS evidence outrank generic port signatures", () => {
  assert.equal(classifyDevice({ gateway: true, services: ["SMB"] }).deviceType, "router");
  const server = classifyDevice({ directoryOperatingSystem: "Windows Server 2022", services: ["RDP"] });
  assert.equal(server.deviceType, "windows_server");
  assert.ok(server.confidence >= 0.95);
});

test("MAC vendor lookup ignores separators and rejects randomized or malformed addresses", () => {
  assert.equal(lookupMacVendor("00-1E-8C-11-22-33"), "Hewlett Packard");
  assert.equal(lookupMacVendor("02:00:00:11:22:33"), "");
  assert.equal(lookupMacVendor("not-a-mac"), "");
});

test("host identity correlation prefers a stable MAC over changing IP addresses", () => {
  const rows = [
    { ip: "192.0.2.10", mac: "00:11:22:33:44:55", last_seen: "2026-12-28T10:00:00Z" },
    { ip: "192.0.2.20", mac: "00:11:22:33:44:55", last_seen: "2026-12-28T11:00:00Z" },
    { ip: "192.0.2.30", mac: "", last_seen: "2026-12-28T11:00:00Z" }
  ];
  const merged = mergeHostIdentity(rows);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((row) => row.mac)?.ip, "192.0.2.20");
});

test("locally administered and multicast MACs are not used as stable device identities", () => {
  const rows = [
    { ip: "192.0.2.40", mac: "02:11:22:33:44:55", last_seen: "2026-12-28T10:00:00Z" },
    { ip: "192.0.2.41", mac: "02:11:22:33:44:55", last_seen: "2026-12-28T11:00:00Z" }
  ];
  assert.equal(mergeHostIdentity(rows).length, 2);
});

test("SNMP BER OID decoder preserves bridge FDB and MAC index arcs", () => {
  const encoded = Buffer.from([43, 6, 1, 2, 1, 17, 4, 3, 1, 2, 0, 17, 34, 51, 68, 85]);
  assert.deepEqual(decodeSnmpOid(encoded), [1, 3, 6, 1, 2, 1, 17, 4, 3, 1, 2, 0, 17, 34, 51, 68, 85]);
});

test("SNMP BER OID decoder handles multi-byte base-128 subidentifiers", () => {
  assert.deepEqual(decodeSnmpOid(Buffer.from([43, 6, 1, 4, 1, 0xbf, 0x08])), [1, 3, 6, 1, 4, 8072]);
});
