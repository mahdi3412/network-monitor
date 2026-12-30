import { NextResponse } from "next/server";
import { all, initDb } from "../../../lib/db";
import { detectDefaultGatewayIps, detectServerRanges } from "../../../lib/server-network";
import { getEffectiveScanConfig } from "../../../lib/scan-settings";
import { getLldpNeighbors } from "../../../lib/local-discovery";
import { classifyDevice, stableMacIdentity } from "../../../lib/discovery-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type HostRow = {
  agent_id: string; ip: string; hostname: string | null; mac: string | null; subnet: string | null;
  device_type: string | null; device_vendor: string | null; detection_confidence: number | null;
  evidence_json: string | null; identity_diagnostics: string | null; services: string | null; method: string | null;
  last_seen: string; reachable: number; missed_scans?: number;
};
type SwitchRow = { switch_ip: string; sys_name: string; sys_descr: string; sys_object_id: string; vendor: string; last_seen: string; evidence_json: string };
type SwitchPortRow = { switch_ip: string; mac: string; bridge_port: number; if_index: number | null; port_name: string; vlan_id: number; observed_at: string };
type VlanRow = { switch_ip: string; vlan_id: number; name: string; observed_at: string };
type SwitchNeighborRow = { switch_ip: string; local_port: string; protocol: string; remote_chassis_id: string; remote_system_name: string; remote_port_id: string; remote_port_description: string; observed_at: string };
type SnmpProbeRow = { ip: string; status: string; last_attempt: string; sys_name: string };
type TopologyNode = {
  id: string; kind: string; label: string; ip?: string; ips?: string[]; mac?: string;
  subnet?: string; vendor?: string; confidence: number; status?: string;
  services?: string[]; serviceDetails?: Array<{name:string;port:number;product:string;version:string;banner:string}>; agentManaged?: boolean; assetId?: string; lastSeen?: string; evidence: string[]; diagnostics?: Record<string,string>;
};
type TopologyEdge = {
  id: string; source: string; target: string; relation: string;
  confidence: number; evidence: string[]; physical: boolean;
};

function normalizeUnicastMac(value: string): string {
  const normalized = String(value || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  if (normalized.length !== 12 || /^0+$/.test(normalized) || /^f+$/.test(normalized)) return "";
  const first = parseInt(normalized.slice(0, 2), 16);
  if (first & 1) return "";
  return normalized.match(/.{2}/g)!.join(":");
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
  const [hosts, clients, assetIdentifiers, assetAgentLinks, ranges, detected, gateways, config, lldpNeighbors, switches, switchPorts, vlans, switchNeighbors, snmpProbes] = await Promise.all([
    all<HostRow>(`SELECT agent_id,ip,hostname,mac,subnet,device_type,device_vendor,detection_confidence,evidence_json,identity_diagnostics,services,method,last_seen,reachable,missed_scans
      FROM network_hosts ORDER BY last_seen DESC`),
    all<any>("SELECT agent_id,ip,mac,hostname,os,os_version,last_seen FROM clients ORDER BY last_seen DESC"),
    all<any>("SELECT asset_id,normalized_value FROM asset_identifiers WHERE identifier_type='mac' AND length(normalized_value)=12"),
    all<any>("SELECT asset_id,agent_id FROM asset_agent_links"),
    all<any>("SELECT subnet,source,last_seen FROM network_ranges WHERE agent_id<>'__server_config__' ORDER BY subnet"),
    detectServerRanges(),
    detectDefaultGatewayIps(),
    getEffectiveScanConfig(),
    getLldpNeighbors(),
    all<SwitchRow>("SELECT switch_ip,sys_name,sys_descr,sys_object_id,vendor,last_seen,evidence_json FROM network_switches ORDER BY last_seen DESC"),
    all<SwitchPortRow>("SELECT switch_ip,mac,bridge_port,if_index,port_name,vlan_id,observed_at FROM network_switch_ports ORDER BY switch_ip,vlan_id,port_name"),
    all<VlanRow>("SELECT switch_ip,vlan_id,name,observed_at FROM network_vlans ORDER BY switch_ip,vlan_id"),
    all<SwitchNeighborRow>("SELECT switch_ip,local_port,protocol,remote_chassis_id,remote_system_name,remote_port_id,remote_port_description,observed_at FROM network_switch_neighbors ORDER BY switch_ip,local_port"),
    all<SnmpProbeRow>("SELECT ip,status,last_attempt,sys_name FROM network_snmp_probes ORDER BY last_attempt DESC")
  ]);

  const onlineMs = Math.max(10 * 60 * 1000, config.intervalSeconds * 2000);
  const recentMs = Math.max(30 * 60 * 1000, config.intervalSeconds * 4000);
  const gatewaySet = new Set(gateways);
  const assetByMacCandidates=new Map<string,Set<string>>();
  for(const row of assetIdentifiers){
    const mac=String(row.normalized_value||"").toLowerCase().replace(/[^0-9a-f]/g,"");
    if(mac.length!==12)continue;
    const set=assetByMacCandidates.get(mac)||new Set<string>();set.add(String(row.asset_id));assetByMacCandidates.set(mac,set);
  }
  const assetByMac=new Map<string,string>();
  for(const [mac,ids] of assetByMacCandidates)if(ids.size===1)assetByMac.set(mac,Array.from(ids)[0]);
  const assetByAgent=new Map<string,string>();
  for(const row of assetAgentLinks)assetByAgent.set(String(row.agent_id),String(row.asset_id));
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

  const snmpProbeByIp = new Map<string, SnmpProbeRow>();
  for (const probe of snmpProbes) if (!snmpProbeByIp.has(probe.ip)) snmpProbeByIp.set(probe.ip, probe);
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
    const serviceDetails = Array.from(new Map(group.flatMap((item) => {
      const parsed = parseJson(item.evidence_json, {});
      return Array.isArray(parsed.serviceDetails) ? parsed.serviceDetails : [];
    }).map((item: any) => [`${item.name}:${item.port}`, item])).values());
    const diagnostics = group.reduce<Record<string,string>>((acc,item) => {
      const parsed = parseJson(item.evidence_json, {});
      const values = parsed.diagnostics && typeof parsed.diagnostics === "object" ? parsed.diagnostics : parseJson(item.identity_diagnostics || null, {});
      for (const [key,value] of Object.entries(values || {})) {
        const next = String(value);
        if (!acc[key] || next === "success" || next === "high-confidence") acc[key] = next;
      }
      return acc;
    }, {});
    for (const item of group) {
      const probe = snmpProbeByIp.get(item.ip);
      if (probe) diagnostics.snmpSwitch = probe.status === "switch" ? "success" : probe.status === "no-response" ? "no-response" : "snmp-responsive-not-switch";
    }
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
      status, services, serviceDetails, agentManaged,
      assetId: (agentClient?.agent_id ? assetByAgent.get(String(agentClient.agent_id)) : undefined) || (stableMac ? assetByMac.get(stableMac.replace(/[^0-9a-f]/gi,"").toLowerCase()) : undefined),
      lastSeen, evidence, diagnostics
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

  // SNMP switch tables provide learned forwarding paths and VLAN membership.
  const nodeByIp = new Map<string, string>();
  const nodeByMac = new Map<string, string>();
  const nodeByName = new Map<string, string>();
  for (const node of nodes) {
    if (node.kind === "server" || node.kind === "subnet") continue;
    for (const ip of [node.ip, ...(node.ips || [])]) if (ip) nodeByIp.set(ip, node.id);
    const mac = normalizeUnicastMac(node.mac || "");
    if (mac) nodeByMac.set(mac, node.id);
    if (node.label) nodeByName.set(node.label.trim().toLowerCase(), node.id);
  }
  const switchNodeByIp = new Map<string, string>();
  for (const item of switches) {
    let nodeId = nodeByIp.get(item.switch_ip);
    if (!nodeId) {
      nodeId = "snmp-switch:" + item.switch_ip;
      nodes.push({
        id: nodeId, kind: "switch", label: item.sys_name || item.switch_ip, ip: item.switch_ip,
        vendor: item.vendor || undefined, confidence: 0.94, status: faStatus(item.last_seen, 1, onlineMs, recentMs),
        lastSeen: item.last_seen, evidence: ["snmp-system-description", "snmp-bridge-mib"],
        diagnostics: parseJson(item.evidence_json, {}).diagnostics || {}
      });
      nodeByIp.set(item.switch_ip, nodeId);
    } else {
      const current = nodes.find((node) => node.id === nodeId);
      if (current && current.kind !== "router") current.kind = "switch";
    }
    switchNodeByIp.set(item.switch_ip, nodeId);
    if (item.sys_name) nodeByName.set(item.sys_name.trim().toLowerCase(), nodeId);
  }

  const vlanNodeBySwitchAndId = new Map<string, string>();
  for (const vlan of vlans) {
    const switchNode = switchNodeByIp.get(vlan.switch_ip);
    if (!switchNode) continue;
    const vlanId = Number(vlan.vlan_id);
    const id = "vlan:" + vlan.switch_ip + ":" + vlanId;
    vlanNodeBySwitchAndId.set(vlan.switch_ip + ":" + vlanId, id);
    nodes.push({
      id, kind: "vlan", label: vlan.name ? "VLAN " + vlanId + " · " + vlan.name : "VLAN " + vlanId,
      confidence: 0.98, lastSeen: vlan.observed_at,
      evidence: ["snmp-q-bridge-vlan-table", "switch:" + vlan.switch_ip]
    });
    edges.push({
      id: "switch-vlan:" + vlan.switch_ip + ":" + vlanId, source: switchNode, target: id,
      relation: "vlan-present-on-switch", confidence: 0.98,
      evidence: ["SNMP Q-BRIDGE-MIB", "VLAN ID " + vlanId], physical: false
    });
  }

  for (const port of switchPorts) {
    const switchNode = switchNodeByIp.get(port.switch_ip);
    if (!switchNode) continue;
    const stableMac = normalizeUnicastMac(port.mac || "");
    if (!stableMac) continue;
    let endpointNode = nodeByMac.get(stableMac);
    if (!endpointNode) {
      endpointNode = "fdb-device:" + stableMac;
      nodes.push({
        id: endpointNode, kind: "unknown", label: "MAC " + port.mac, mac: port.mac,
        assetId: assetByMac.get(stableMac.replace(/[^0-9a-f]/gi,"").toLowerCase()),
        confidence: 0.38, evidence: ["snmp-bridge-forwarding-database", "endpoint-not-yet-correlated"],
        diagnostics: { macLearning: "success", ipIdentity: "not-yet-correlated" }
      });
      nodeByMac.set(stableMac, endpointNode);
    }
    const portLabel = port.port_name || "Bridge port " + port.bridge_port;
    const evidence = ["SNMP FDB", "port:" + portLabel, "bridge-port:" + port.bridge_port, "observedAt:" + port.observed_at];
    if (port.if_index !== null) evidence.push("ifIndex:" + port.if_index);
    if (port.vlan_id > 0) evidence.push("vlan:" + port.vlan_id);
    edges.push({
      id: "switch-fdb:" + port.switch_ip + ":" + port.vlan_id + ":" + stableMac,
      source: switchNode, target: endpointNode, relation: "mac-learned-on-port",
      confidence: 0.94, evidence, physical: false
    });
    const vlanNode = port.vlan_id > 0 ? vlanNodeBySwitchAndId.get(port.switch_ip + ":" + port.vlan_id) : "";
    if (vlanNode) edges.push({
      id: "mac-vlan:" + port.switch_ip + ":" + port.vlan_id + ":" + stableMac,
      source: endpointNode, target: vlanNode, relation: "vlan-learned-membership",
      confidence: 0.9, evidence: ["SNMP Q-BRIDGE FDB", "mac:" + port.mac, "port:" + portLabel], physical: false
    });
  }

  const neighborNodeByIdentity = new Map<string, string>();
  for (const neighbor of switchNeighbors) {
    const source = switchNodeByIp.get(neighbor.switch_ip);
    if (!source) continue;
    const chassisMac = normalizeUnicastMac(neighbor.remote_chassis_id);
    const normalizedName = neighbor.remote_system_name.trim().toLowerCase();
    let target = (chassisMac && nodeByMac.get(chassisMac)) || (normalizedName && nodeByName.get(normalizedName)) || "";
    const identity = chassisMac || normalizedName || [neighbor.switch_ip, neighbor.protocol, neighbor.local_port, neighbor.remote_port_id].join(":");
    if (!target) target = neighborNodeByIdentity.get(identity) || "";
    if (!target) {
      target = "snmp-neighbor:" + identity;
      const name = neighbor.remote_system_name || neighbor.remote_chassis_id || neighbor.remote_port_id || "Neighbor on " + neighbor.switch_ip;
      const kind = /switch|catalyst|nexus|procurve|aruba/i.test(name) ? "switch" : /router|gateway/i.test(name) ? "router" : /access[- ]?point|(^|[-_.])ap([-_.]|$)/i.test(name) ? "access_point" : "unknown";
      nodes.push({
        id: target, kind, label: name, confidence: 0.88,
        assetId: chassisMac ? assetByMac.get(chassisMac.replace(/[^0-9a-f]/gi,"").toLowerCase()) : undefined,
        evidence: [neighbor.protocol.toLowerCase() + "-remote-neighbor", "local-switch:" + neighbor.switch_ip],
        diagnostics: { [neighbor.protocol.toLowerCase()]: "success" }
      });
      neighborNodeByIdentity.set(identity, target);
      if (normalizedName) nodeByName.set(normalizedName, target);
      if (chassisMac) nodeByMac.set(chassisMac, target);
    }
    if (target === source) continue;
    const protocol = neighbor.protocol.toUpperCase() === "CDP" ? "cdp" : "lldp";
    edges.push({
      id: "snmp-adjacency:" + neighbor.switch_ip + ":" + protocol + ":" + neighbor.local_port + ":" + target,
      source, target, relation: protocol + "-adjacency", confidence: 0.98,
      evidence: [
        neighbor.protocol + "-neighbor-advertisement",
        "local-port:" + neighbor.local_port,
        "remote-port:" + neighbor.remote_port_id,
        "remote-port-description:" + neighbor.remote_port_description,
        "chassis:" + neighbor.remote_chassis_id
      ].filter((value) => !value.endsWith(":")), physical: true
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
      agentManaged: true, assetId: assetByAgent.get(String(client.agent_id)), lastSeen: client.last_seen,
      evidence: ["authenticated-agent-heartbeat", client.os || "", client.os_version || "", ...classification.evidence].filter(Boolean),
      diagnostics: { agentHeartbeat: "success", networkDiscovery: "not-yet-correlated" }
    });
  }

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    nodes, edges,
    summary: {
      devices: nodes.filter((node) => !["server", "subnet", "vlan"].includes(node.kind)).length,
      subnets: nodes.filter((node) => node.kind === "subnet").length,
      gateways: nodes.filter((node) => node.kind === "router").length,
      agentManaged: nodes.filter((node) => node.agentManaged).length,
      switches: switches.length,
      vlans: vlans.length,
      learnedMacs: switchPorts.length,
      switchLinks: switchNeighbors.length,
      snmpEnabled: Boolean(String(process.env.NETWORK_SNMP_COMMUNITY || "").trim()),
      snmpResponders: snmpProbes.filter((item) => item.status !== "no-response").length,
      snmpNoResponse: snmpProbes.filter((item) => item.status === "no-response").length
    },
    limitations: [
      "اتصال هر دستگاه به Subnet فقط عضویت منطقی در شبکه را نشان می‌دهد، نه اتصال فیزیکی به یک سوئیچ مشخص.",
      "همسایه مستقیم LLDP/CDP در صورت گزارش lldpd ثبت می‌شود؛ اتصال فیزیکی بقیه دستگاه‌ها فقط پس از داده معتبر LLDP/CDP یا جدول MAC سوئیچ از SNMP قابل نمایش است.",
      "جدول MAC و VLAN فقط از سوئیچ‌هایی نمایش داده می‌شود که SNMPv2c خواندنی برای آن‌ها پاسخ داده و جدول معتبر ارائه کرده باشد.",
      "رکورد FDB نشان می‌دهد MAC از کدام پورت سوئیچ یاد گرفته شده است؛ این الزاماً اتصال مستقیم کابل به همان دستگاه نیست و به‌صورت مسیر یادگیری، نه اتصال فیزیکی قطعی، نمایش داده می‌شود.",
      "همسایگی LLDP/CDP سوئیچ به‌عنوان اتصال مستقیم فقط بر اساس اعلان خود پروتکل ثبت می‌شود؛ دستگاه‌های ناشناس تا زمان تطبیق هویت با MAC یا نام جداگانه باقی می‌مانند.",
      "درجه اطمینان نوع دستگاه از شواهد موجود محاسبه شده و ممکن است با داده‌های بیشتر تغییر کند."
    ]
  }, { headers: { "Cache-Control": "no-store" } });
}
