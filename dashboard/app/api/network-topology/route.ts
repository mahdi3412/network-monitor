import { NextResponse } from "next/server";
import { all, initDb } from "../../../lib/db";
import { detectDefaultGatewayIps, detectServerRanges } from "../../../lib/server-network";
import { getEffectiveScanConfig } from "../../../lib/scan-settings";
import { getLldpNeighbors } from "../../../lib/local-discovery";
import { classifyDevice, lookupMacVendor, stableMacIdentity } from "../../../lib/discovery-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type HostRow = {
  agent_id: string; ip: string; hostname: string | null; mac: string | null; subnet: string | null;
  device_type: string | null; device_vendor: string | null; detection_confidence: number | null;
  evidence_json: string | null; identity_diagnostics: string | null; services: string | null; method: string | null;
  last_seen: string; reachable: number; missed_scans?: number;
};
type TopologyNode = {
  id: string; kind: string; label: string; ip?: string; ips?: string[]; mac?: string;
  subnet?: string; vendor?: string; confidence: number; status?: string;
  services?: string[]; agentManaged?: boolean; lastSeen?: string; evidence: string[]; diagnostics?: Record<string,string>;
};
type TopologyEdge = {
  id: string; source: string; target: string; relation: string;
  confidence: number; evidence: string[]; physical: boolean;
};

function normalizeMacAddress(value: string) {
  const hex = String(value || "").replace(/[^a-f0-9]/gi, "").toLowerCase();
  if (hex.length !== 12) return "";
  return hex.match(/.{2}/g)?.join(":") || "";
}

function parseJson(value: string | null, fallback: any) {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
}
function faStatus(lastSeen: string, reachable: number, onlineMs: number, recentMs: number) {
  const age = Date.now() - new Date(lastSeen).getTime();
  return reachable && age <= onlineMs ? "online" : age <= recentMs ? "recent" : "offline";
}
function deviceLabel(type: string, hostname: string | null, ip: string) {
  const labels: Record<string,string> = {
    workstation: "Workstation", laptop: "Laptop", windows_server: "Windows Server",
    linux_server: "Linux Server", printer: "Printer", network_printer: "Network Printer",
    router: "Router / Gateway", switch: "Switch", firewall: "Firewall",
    access_point: "Access Point", ip_phone: "IP Phone", camera_nvr: "Camera / NVR",
    nas_storage: "NAS / Storage", virtual_machine: "Virtual Machine",
    mobile_device: "Mobile Device", unknown: "Unknown Device"
  };
  return hostname || labels[type] || ip;
}

export async function GET() {
  await initDb();
  const [hosts, clients, ranges, detected, gateways, config, lldpNeighbors, fdbRows] = await Promise.all([
    all<HostRow>(`SELECT agent_id,ip,hostname,mac,subnet,device_type,device_vendor,detection_confidence,evidence_json,identity_diagnostics,services,method,last_seen,reachable,missed_scans
      FROM network_hosts ORDER BY last_seen DESC`),
    all<any>("SELECT agent_id,ip,mac,hostname,os,os_version,last_seen FROM clients ORDER BY last_seen DESC"),
    all<any>("SELECT subnet,source,last_seen FROM network_ranges WHERE agent_id<>'__server_config__' ORDER BY subnet"),
    detectServerRanges(),
    detectDefaultGatewayIps(),
    getEffectiveScanConfig(),
    getLldpNeighbors(),
    all<any>("SELECT switch_ip,switch_hostname,switch_mac,endpoint_mac,bridge_port,vlan_id,source,observed_at FROM network_switch_fdb WHERE run_id=(SELECT MAX(f.run_id) FROM network_switch_fdb f JOIN network_scan_runs r ON r.id=f.run_id WHERE r.status='success')")
  ]);

  const onlineMs = Math.max(10 * 60 * 1000, config.intervalSeconds * 2000);
  const recentMs = Math.max(30 * 60 * 1000, config.intervalSeconds * 4000);
  const gatewaySet = new Set(gateways);
  const hostByIp = new Map<string, HostRow>();
  for (const host of hosts) if (!hostByIp.has(host.ip)) hostByIp.set(host.ip, host);

  const nodes: TopologyNode[] = [{
    id: "server:central", kind: "server", label: "سرور مرکزی Networ-Monitor",
    confidence: 1, evidence: ["dashboard-server"]
  }];
  const edges: TopologyEdge[] = [];
  const subnetSources = new Map<string,string>();
  for (const range of detected.onLink) subnetSources.set(range, "server-interface");
  for (const range of detected.routed) if (!subnetSources.has(range)) subnetSources.set(range, "routing-table");
  for (const range of ranges) subnetSources.set(String(range.subnet), String(range.source || "observed"));

  for (const [subnet, source] of subnetSources) {
    const id = "subnet:" + subnet;
    nodes.push({ id, kind: "subnet", label: subnet, subnet, confidence: 1, evidence: [source] });
    edges.push({
      id: "server-subnet:" + subnet, source: "server:central", target: id,
      relation: source === "routing-table" || source === "server-route" ? "routed-network" : "server-network",
      confidence: source === "routing-table" ? 0.98 : 0.95, evidence: [source], physical: false
    });
  }

  const identityGroups = new Map<string, HostRow[]>();
  for (const host of hosts) {
    const mac = stableMacIdentity(host.mac || "");
    const key = mac ? "mac:" + mac : "ip:" + host.ip;
    const group = identityGroups.get(key) || [];
    group.push(host);
    identityGroups.set(key, group);
  }

  const representedAgentIds = new Set<string>();
  for (const [identity, group] of identityGroups) {
    const primary = group[0];
    const ips = Array.from(new Set(group.map((item) => item.ip)));
    const mac = String(primary.mac || "");
    const stableMac = identity.startsWith("mac:") ? identity.slice(4) : "";
    const matchingClients = clients.filter((client) =>
      ips.includes(String(client.ip || "")) || Boolean(stableMac && stableMacIdentity(client.mac || "") === stableMac)
    );
    const agentClient = matchingClients.slice().sort((a,b) => Date.parse(String(b.last_seen || "")) - Date.parse(String(a.last_seen || "")))[0];
    const clientIps = matchingClients.map((client) => String(client.ip || "")).filter(Boolean);
    const allIps = Array.from(new Set([...ips, ...clientIps]));
    const isGateway = allIps.some((ip) => gatewaySet.has(ip));
    const agentManaged = matchingClients.length > 0 || group.some((item) => item.agent_id !== "__server__");
    const agentClassification = agentClient ? classifyDevice({ directoryOperatingSystem: String(agentClient.os || ""), hostname: String(agentClient.hostname || ""), mac: String(agentClient.mac || "") }) : null;
    const storedType = String(primary.device_type || "unknown");
    const normalizedType = storedType === "gateway" ? "router" : storedType === "windows" ? "workstation" : storedType === "linux-or-network" ? "unknown" : storedType;
    const type = isGateway ? "router" : normalizedType !== "unknown" ? normalizedType : agentClassification?.deviceType || "unknown";
    const services = Array.from(new Set(group.flatMap((item) => parseJson(item.services, []))));
    const diagnostics = group.reduce<Record<string,string>>((acc,item) => {
      const parsed = parseJson(item.evidence_json, {});
      const values = parsed.diagnostics && typeof parsed.diagnostics === "object" ? parsed.diagnostics : parseJson(item.identity_diagnostics || null, {});
      for (const [key,value] of Object.entries(values || {})) {
        const next = String(value);
        if (!acc[key] || next === "success" || next === "high-confidence") acc[key] = next;
      }
      return acc;
    }, {});
    const evidence = Array.from(new Set([
      ...group.flatMap((item) => {
        const parsed = parseJson(item.evidence_json, {});
        return [...(Array.isArray(parsed.evidence) ? parsed.evidence : []), ...(Array.isArray(parsed.methods) ? parsed.methods : []), String(item.method || "")].filter(Boolean);
      }),
      ...matchingClients.map(() => "authenticated-agent-heartbeat")
    ]));
    const id = "device:" + identity;
    const lastSeen = [primary.last_seen, ...matchingClients.map((client) => String(client.last_seen || ""))].sort((a,b) => Date.parse(b) - Date.parse(a))[0] || primary.last_seen;
    const status = faStatus(lastSeen, primary.reachable || matchingClients.length > 0 ? 1 : 0, onlineMs, recentMs);
    nodes.push({
      id, kind: type, label: deviceLabel(type, primary.hostname || agentClient?.hostname || null, primary.ip || agentClient?.ip || ""),
      ip: primary.ip || agentClient?.ip, ips: allIps, mac: mac || agentClient?.mac || undefined, subnet: primary.subnet || undefined,
      vendor: primary.device_vendor || undefined,
      confidence: Math.max(...group.map((item) => Number(item.detection_confidence || 0.1)), Number(agentClassification?.confidence || 0)),
      status, services, agentManaged, lastSeen, evidence, diagnostics
    });
    for (const item of group) if (item.agent_id !== "__server__") representedAgentIds.add(item.agent_id);
    for (const client of matchingClients) representedAgentIds.add(String(client.agent_id));
    const memberships = Array.from(new Set(group.map((item) => item.subnet).filter(Boolean) as string[]));
    for (const subnet of memberships) {
      if (!subnetSources.has(subnet)) {
        subnetSources.set(subnet, "observed");
        const subnetId = "subnet:" + subnet;
        nodes.push({ id: subnetId, kind: "subnet", label: subnet, subnet, confidence: 0.9, evidence: ["observed-host-subnet"] });
        edges.push({ id: "server-subnet:" + subnet, source: "server:central", target: subnetId, relation: "observed-network", confidence: 0.75, evidence: ["host-subnet-field"], physical: false });
      }
      edges.push({
        id: id + "@" + subnet, source: id, target: "subnet:" + subnet,
        relation: "subnet-membership", confidence: 0.99,
        evidence: ["discovery-result-subnet"], physical: false
      });
    }
    for (const ip of ips.filter((value) => gatewaySet.has(value))) {
      edges.push({ id: "gateway-route:" + ip, source: "server:central", target: id, relation: "default-gateway", confidence: 1, evidence: ["operating-system-default-route"], physical: false });
    }
  }

  // SNMP bridge FDB rows are direct Layer-2 forwarding evidence, not IP/subnet inference.
  for (const row of fdbRows) {
    const switchIp = String(row.switch_ip || "");
    if (!switchIp) continue;
    let switchNode = nodes.find((node) => node.ip === switchIp || node.ips?.includes(switchIp));
    if (!switchNode) {
      const id = "snmp-switch:" + switchIp;
      switchNode = { id, kind: "switch", label: String(row.switch_hostname || "SNMP switch"), ip: switchIp, mac: row.switch_mac || undefined, vendor: lookupMacVendor(String(row.switch_mac || "")) || undefined, confidence: 0.82, status: "unknown", agentManaged: false, evidence: ["snmp-bridge-forwarding-table"], diagnostics: { snmpFdb: "success" } };
      nodes.push(switchNode);
    } else {
      if (switchNode.kind === "unknown") switchNode.kind = "switch";
      if (!switchNode.mac && row.switch_mac) switchNode.mac = String(row.switch_mac);
      switchNode.confidence = Math.max(switchNode.confidence, 0.9);
      switchNode.evidence = Array.from(new Set([...switchNode.evidence, "snmp-bridge-forwarding-table"]));
    }
    const endpointMac = normalizeMacAddress(String(row.endpoint_mac || ""));
    if (!endpointMac) continue;
    const vlanId = Number(row.vlan_id || 0);
    const stableEndpointMac = stableMacIdentity(endpointMac);
    let endpointNode = stableEndpointMac ? nodes.find((node) => stableMacIdentity(node.mac || "") === stableEndpointMac) : undefined;
    if (!endpointNode) {
      const id = stableEndpointMac ? "device:mac:" + stableEndpointMac : "device:fdb:" + switchIp + ":" + vlanId + ":" + endpointMac;
      const vendor = lookupMacVendor(endpointMac);
      const classification = classifyDevice({ mac: endpointMac, vendor });
      endpointNode = { id, kind: classification.deviceType, label: "Unmanaged " + endpointMac, mac: endpointMac, vendor: vendor || undefined, confidence: classification.confidence, status: "unknown", agentManaged: false, evidence: ["snmp-fdb-learned-mac", ...classification.evidence], diagnostics: { snmpFdb: "success" } };
      nodes.push(endpointNode);
    } else {
      endpointNode.evidence = Array.from(new Set([...endpointNode.evidence, "snmp-fdb-learned-mac"]));
    }
    const observedAt = String(row.observed_at || "");
    const fresh = observedAt ? Date.now() - Date.parse(observedAt) <= Math.max(60 * 60 * 1000, config.intervalSeconds * 4000) : false;
    edges.push({
      id: "snmp-fdb:" + switchIp + ":" + endpointMac + ":" + Number(row.bridge_port || 0) + ":" + vlanId,
      source: switchNode.id, target: endpointNode.id, relation: "snmp-fdb-port", confidence: fresh ? 0.92 : 0.65,
      evidence: ["bridge-port:" + row.bridge_port, row.source, ...(vlanId > 0 ? ["vlan:" + vlanId] : [])],
      physical: true, vlanId: vlanId > 0 ? vlanId : null, observedAt
    });
  }
  // LLDP supplies a direct-neighbor fact for the Dashboard host; unlike subnet membership this is a real adjacency observation.
  for (const neighbor of lldpNeighbors) {
    const stable = neighbor.chassisId || neighbor.systemName || neighbor.portId;
    if (!stable) continue;
    const id = "lldp:" + stable;
    if (!nodes.some((node) => node.id === id)) {
      nodes.push({
        id, kind: /switch|bridge/i.test(neighbor.systemName) ? "switch" : /router|gateway/i.test(neighbor.systemName) ? "router" : /access[- ]?point|wireless|(^|[-_.])ap([-_.]|$)/i.test(neighbor.systemName) ? "access_point" : "unknown", label: neighbor.systemName || stable,
        confidence: 0.95, evidence: ["lldp-direct-neighbor", "interface:" + neighbor.interfaceName, "port:" + neighbor.portId],
        diagnostics: { [neighbor.protocol.toLowerCase()]: "success" }
      });
    }
    edges.push({
      id: "lldp-edge:" + id, source: "server:central", target: id,
      relation: /cdp/i.test(neighbor.protocol) ? "cdp-adjacency" : "lldp-adjacency", confidence: 0.95,
      evidence: [neighbor.protocol + "-neighbor-advertisement", neighbor.interfaceName, neighbor.portId].filter(Boolean),
      physical: true
    });
  }

  // Agent heartbeats can supply managed endpoint identities even before a discovery scan.
  for (const client of clients) {
    if (!client.ip || representedAgentIds.has(client.agent_id)) continue;
    const id = "agent:" + client.agent_id;
    const ip = String(client.ip);
    const mac = String(client.mac || "");
    const classification = classifyDevice({
      hostname: String(client.hostname || ""), mac,
      directoryOperatingSystem: String(client.os || "")
    });
    nodes.push({
      id, kind: classification.deviceType,
      label: String(client.hostname || ip), ip, mac: mac || undefined,
      confidence: classification.confidence, status: faStatus(client.last_seen, 1, onlineMs, recentMs),
      agentManaged: true, lastSeen: client.last_seen,
      evidence: ["authenticated-agent-heartbeat", client.os || "", client.os_version || "", ...classification.evidence].filter(Boolean),
      diagnostics: { agentHeartbeat: "success", networkDiscovery: "not-yet-correlated" }
    });
  }

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    nodes, edges,
    summary: {
      devices: nodes.filter((node) => node.kind !== "server" && node.kind !== "subnet").length,
      subnets: nodes.filter((node) => node.kind === "subnet").length,
      gateways: nodes.filter((node) => node.kind === "router").length,
      agentManaged: nodes.filter((node) => node.agentManaged).length
    },
    limitations: [
      "اتصال هر دستگاه به Subnet فقط عضویت منطقی در شبکه را نشان می‌دهد، نه اتصال فیزیکی به یک سوئیچ مشخص.",
      "همسایه مستقیم LLDP/CDP در صورت گزارش lldpd ثبت می‌شود؛ اتصال فیزیکی بقیه دستگاه‌ها فقط پس از داده معتبر LLDP/CDP یا جدول MAC سوئیچ از SNMP قابل نمایش است.",
      "VLAN ID فقط در صورت پشتیبانی سوئیچ از Q-BRIDGE-MIB ثبت می‌شود؛ دستگاه‌های بدون پاسخ SNMP یا بدون جدول FDB همچنان فقط با روابط منطقی نمایش داده می‌شوند.",
      "درجه اطمینان نوع دستگاه از شواهد موجود محاسبه شده و ممکن است با داده‌های بیشتر تغییر کند."
    ]
  }, { headers: { "Cache-Control": "no-store" } });
}
