import test from "node:test";
import assert from "node:assert/strict";
import { classifyDevice, lookupMacVendor, mergeHostIdentity, mergeProbeResultsWithArp, parseServiceBanner, preserveServiceVersionEvidence } from "../lib/discovery-utils";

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

test("service banner parsing extracts SSH and HTTP product versions without assuming unknown banners", () => {
  const ssh = parseServiceBanner("SSH", 22, "SSH-2.0-OpenSSH_9.6p1 Ubuntu-3");
  assert.equal(ssh.product, "OpenSSH");
  assert.equal(ssh.version, "9.6p1");
  const windowsSsh = parseServiceBanner("SSH", 22, "SSH-2.0-OpenSSH_for_Windows_9.5");
  assert.equal(windowsSsh.product, "OpenSSH for Windows");
  assert.equal(windowsSsh.version, "9.5");
  const http = parseServiceBanner("HTTP", 80, "HTTP/1.1 200 OK\r\nServer: nginx/1.24.0\r\nContent-Length: 0");
  assert.equal(http.product, "nginx");
  assert.equal(http.version, "1.24.0");
  const unknown = parseServiceBanner("HTTP", 80, "HTTP/1.1 200 OK\r\n");
  assert.equal(unknown.product, "");
  assert.equal(unknown.version, "");
});

test("service banner parser extracts versions from FTP, SMTP, MySQL and Redis greetings", () => {
  const ftp = parseServiceBanner("FTP", 21, "220 ProFTPD 1.3.8 Server ready");
  assert.equal(ftp.product, "ProFTPD");
  assert.equal(ftp.version, "1.3.8");
  const smtp = parseServiceBanner("SMTP", 25, "220 mx.example ESMTP Postfix 3.8.6");
  assert.equal(smtp.product, "Postfix");
  assert.equal(smtp.version, "3.8.6");
  const mysql = parseServiceBanner("MYSQL", 3306, "8.0.36-log");
  assert.equal(mysql.product, "MySQL-compatible");
  assert.equal(mysql.version, "8.0.36-log");
  const redis = parseServiceBanner("REDIS", 6379, "# Server\\r\\nredis_version:7.2.4\\r\\n");
  assert.equal(redis.product, "Redis");
  assert.equal(redis.version, "7.2.4");
  const tls = parseServiceBanner("HTTPS", 443, "TLSv1.3 subjectCN=portal.example.local issuerCN=Example CA");
  assert.equal(tls.product, "TLS");
  assert.equal(tls.version, "1.3");
  const sip = parseServiceBanner("SIP", 5060, "SIP/2.0 200 OK\\r\\nServer: Asterisk/20.5.1\\r\\nContent-Length: 0");
  assert.equal(sip.product, "Asterisk");
  assert.equal(sip.version, "20.5.1");
  const imap = parseServiceBanner("IMAP", 143, "* OK Dovecot ready");
  assert.equal(imap.product, "Dovecot");
});

test("service version evidence survives non-Full scans and refreshes on Full scans", () => {
  const previous = [parseServiceBanner("SSH", 22, "SSH-2.0-OpenSSH_9.6p1")];
  assert.deepEqual(preserveServiceVersionEvidence(previous, [], false), previous);
  assert.deepEqual(preserveServiceVersionEvidence(previous, [], true), []);
  const current = [parseServiceBanner("HTTP", 80, "HTTP/1.1 200 OK\\r\\nServer: nginx/1.24.0")];
  assert.deepEqual(preserveServiceVersionEvidence(previous, current, true), current);
});
