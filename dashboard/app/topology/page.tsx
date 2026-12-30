"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Node = {
  id: string; kind: string; label: string; ip?: string; ips?: string[]; mac?: string;
  subnet?: string; vendor?: string; confidence: number; status?: string;
  services?: string[]; serviceDetails?: Array<{name:string;port:number;product:string;version:string;banner:string}>; agentManaged?: boolean; assetId?: string; lastSeen?: string; evidence: string[]; diagnostics?: Record<string,string>;
};
type Edge = { id: string; source: string; target: string; relation: string; confidence: number; evidence: string[]; physical: boolean };
type Topology = {
  generatedAt: string; nodes: Node[]; edges: Edge[];
  summary: { devices: number; subnets: number; gateways: number; agentManaged: number; switches: number; vlans: number; learnedMacs: number; switchLinks: number; snmpEnabled: boolean; snmpResponders: number; snmpNoResponse: number };
  limitations: string[];
};
type Positioned = Node & { x: number; y: number };

const typeLabels: Record<string,string> = {
  server: "سرور مرکزی", subnet: "Subnet", workstation: "Workstation", laptop: "Laptop",
  windows_server: "Windows Server", linux_server: "Linux Server", printer: "پرینتر",
  network_printer: "پرینتر شبکه", router: "Router / Gateway", switch: "Switch",
  firewall: "Firewall", access_point: "Access Point", ip_phone: "IP Phone",
  camera_nvr: "Camera / NVR", nas_storage: "NAS / Storage", virtual_machine: "VM",
  mobile_device: "Mobile", vlan: "VLAN", unknown: "دستگاه ناشناس"
};
const colors: Record<string,string> = {
  server: "#60a5fa", subnet: "#a78bfa", router: "#f59e0b", switch: "#f59e0b",
  firewall: "#f97316", access_point: "#f59e0b", printer: "#34d399",
  network_printer: "#34d399", windows_server: "#38bdf8", linux_server: "#38bdf8",
  workstation: "#22c55e", laptop: "#22c55e", camera_nvr: "#fb7185",
  nas_storage: "#c084fc", virtual_machine: "#818cf8", vlan: "#a78bfa", unknown: "#94a3b8"
};
function faDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}
function statusLabel(status?: string) {
  return status === "online" ? "آنلاین" : status === "recent" ? "اخیراً دیده‌شده" : status === "offline" ? "آفلاین" : "—";
}

export default function TopologyPage() {
  const [data, setData] = useState<Topology | null>(null);
  const [selected, setSelected] = useState<Node | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [deviceType, setDeviceType] = useState("all");
  const [management, setManagement] = useState("all");
  const [confidence, setConfidence] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/network-topology", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const result = await response.json();
      setData(result);
      setError("");
    } catch {
      setError("دریافت توپولوژی شبکه ناموفق بود.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 20000);
    return () => clearInterval(timer);
  }, [load]);

  const subnets = useMemo(() => (data?.nodes || []).filter((node) => (node.kind === "subnet" || node.kind === "vlan") && [node.label,node.ip,node.vendor].join(" ").toLowerCase().includes(query.toLowerCase())), [data, query]);
  const devices = useMemo(() => (data?.nodes || []).filter((node) => !["server", "subnet", "vlan"].includes(node.kind)), [data]);
  const filtered = useMemo(() => devices.filter((node) => {
    const text = [node.label,node.ip,node.ips?.join(" "),node.mac,node.vendor,node.subnet,typeLabels[node.kind],node.services?.join(" "),node.serviceDetails?.map((item)=>[item.product,item.version,item.banner].join(" ")).join(" ")].join(" ").toLowerCase();
    const confidenceMatch = confidence === "all" || (confidence === "high" ? node.confidence >= 0.75 : confidence === "medium" ? node.confidence >= 0.5 && node.confidence < 0.75 : node.confidence < 0.5);
    const managementMatch = management === "all" || (management === "agent" ? Boolean(node.agentManaged) : !node.agentManaged);
    return text.includes(query.toLowerCase()) && (status === "all" || node.status === status) && (deviceType === "all" || node.kind === deviceType) && managementMatch && confidenceMatch;
  }), [devices, query, status, deviceType, management, confidence]);
  const unmappedDevices = useMemo(() => {
    const mapped = new Set((data?.edges || []).filter((edge) => edge.relation === "subnet-membership").map((edge) => edge.source));
    return filtered.filter((node) => !mapped.has(node.id));
  }, [data, filtered]);

  const positioned = useMemo(() => {
    if (!data) return { width: 1100, height: 500, nodes: [] as Positioned[], edges: [] as Edge[] };
    const visibleIds = new Set(filtered.map((node) => node.id));
    const groupWidth = Math.max(280, Math.ceil(1100 / Math.max(1, subnets.length)));
    const width = Math.max(1100, groupWidth * Math.max(1, subnets.length));
    const server: Positioned = { ...data.nodes.find((node) => node.kind === "server")!, x: width / 2, y: 58 };
    const nodes: Positioned[] = [server];
    const positions = new Map<string,{x:number;y:number}>([[server.id,{x:server.x,y:server.y}]]);
    let maxRows = 0;
    subnets.forEach((subnet,index) => {
      const center = groupWidth * (index + 0.5);
      const item: Positioned = { ...subnet, x: center, y: 180 };
      nodes.push(item); positions.set(item.id,{x:item.x,y:item.y});
      const connected = data.edges.filter((edge) => edge.target === subnet.id && edge.relation === "subnet-membership")
        .map((edge) => data.nodes.find((node) => node.id === edge.source))
        .filter((node): node is Node => Boolean(node && visibleIds.has(node.id)))
        .sort((a,b) => (a.status === "online" ? 0 : a.status === "recent" ? 1 : 2) - (b.status === "online" ? 0 : b.status === "recent" ? 1 : 2));
      const shown = connected;
      shown.forEach((node,i) => {
        const col = i % 3, row = Math.floor(i / 3);
        const x = center - 82 + col * 82;
        const y = 315 + row * 86;
        nodes.push({ ...node, x, y }); positions.set(node.id,{x,y});
      });
      maxRows = Math.max(maxRows, Math.ceil(shown.length / 3));
    });
    const mappedIds = new Set(data.edges.filter((edge) => edge.relation === "subnet-membership").map((edge) => edge.source));
    const unassigned = filtered.filter((node) => !mappedIds.has(node.id));
    unassigned.forEach((node,index) => {
      const col = index % 6, row = Math.floor(index / 6);
      const x = (width / 7) * (col + 1);
      const y = 330 + maxRows * 86 + 65 + row * 78;
      nodes.push({ ...node, x, y }); positions.set(node.id,{x,y});
    });
    const edges = data.edges.filter((edge) => positions.has(edge.source) && positions.has(edge.target));
    return { width, height: Math.max(440, 330 + maxRows * 86 + (unassigned.length ? 105 + Math.ceil(unassigned.length / 6) * 78 : 0)), nodes, edges };
  }, [data, filtered, subnets]);

  const selectedEdges = useMemo(() => data?.edges.filter((edge) => edge.source === selected?.id || edge.target === selected?.id) || [], [data, selected]);

  return (
    <main className="page-shell topology-page">
      <div className="page-heading">
        <div><div className="eyebrow">LIVE NETWORK TOPOLOGY</div><h1>نقشه زنده شبکه</h1><p className="muted">نمای Subnet، VLAN، جدول MAC سوئیچ‌ها و همسایگی‌های معتبر LLDP/CDP؛ مسیر یادگیری MAC با اتصال فیزیکی مستقیم اشتباه گرفته نمی‌شود.</p></div>
        <button className="refresh" onClick={() => { setLoading(true); void load(); }} disabled={loading}>به‌روزرسانی</button>
      </div>

      {error && <p className="range-message">{error}</p>}
      <div className="topology-summary">
        <div className="card"><span className="muted">دستگاه‌ها</span><strong>{(data?.summary.devices || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">Subnetها</span><strong>{(data?.summary.subnets || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">Gatewayها</span><strong>{(data?.summary.gateways || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">دارای Agent</span><strong>{(data?.summary.agentManaged || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">سوئیچ‌های SNMP</span><strong>{(data?.summary.switches || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">VLANهای کشف‌شده</span><strong>{(data?.summary.vlans || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">MACهای یادگرفته‌شده</span><strong>{(data?.summary.learnedMacs || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">همسایگی LLDP/CDP</span><strong>{(data?.summary.switchLinks || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">وضعیت SNMP</span><strong>{data?.summary.snmpEnabled ? "فعال" : "تنظیم نشده"}</strong></div>
        <div className="card"><span className="muted">پاسخ‌گوی SNMP</span><strong>{(data?.summary.snmpResponders || 0).toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">بدون پاسخ SNMP</span><strong>{(data?.summary.snmpNoResponse || 0).toLocaleString("fa-IR")}</strong></div>
      </div>

      <div className="topology-toolbar">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="جستجوی نام، IP، MAC، سازنده یا سرویس…" />
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="all">همه وضعیت‌ها</option><option value="online">آنلاین</option><option value="recent">اخیراً دیده‌شده</option><option value="offline">آفلاین</option>
        </select>
        <select value={deviceType} onChange={(event)=>setDeviceType(event.target.value)}><option value="all">همه انواع دستگاه</option>{Object.entries(typeLabels).filter(([key])=>!["server","subnet","vlan"].includes(key)).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
        <select value={management} onChange={(event)=>setManagement(event.target.value)}><option value="all">همه وضعیت‌های Agent</option><option value="agent">دارای Agent</option><option value="unmanaged">بدون Agent</option></select>
        <select value={confidence} onChange={(event)=>setConfidence(event.target.value)}><option value="all">همه درجات اطمینان</option><option value="high">اطمینان بالا (۷۵٪+)</option><option value="medium">اطمینان متوسط (۵۰–۷۴٪)</option><option value="low">اطمینان پایین (زیر ۵۰٪)</option></select>
        <span className="muted">{filtered.length.toLocaleString("fa-IR")} دستگاه مطابق فیلتر</span>
      </div>

      <section className="topology-canvas-card">
        <div className="topology-section-heading"><div><h2>نمای ارتباطات منطقی</h2><p className="muted">خط سبز اتصال مستقیم اعلام‌شده با LLDP/CDP است؛ خط بنفش مسیر یادگیری MAC در جدول FDB را نشان می‌دهد و الزاماً کابل مستقیم نیست.</p></div><span className="muted">به‌روزرسانی: {faDate(data?.generatedAt)}</span></div>
        {loading && !data ? <div className="empty-state">در حال ساخت نقشه شبکه…</div> : (subnets.length || unmappedDevices.length) ? (
          <div className="topology-scroll">
            <svg viewBox={`0 0 ${positioned.width} ${positioned.height}`} role="img" aria-label="Network topology map" className="topology-svg">
              <defs><filter id="node-shadow"><feDropShadow dx="0" dy="2" stdDeviation="3" floodOpacity=".18" /></filter></defs>
              {positioned.edges.map((edge) => {
                const source = positioned.nodes.find((node) => node.id === edge.source);
                const target = positioned.nodes.find((node) => node.id === edge.target);
                if (!source || !target) return null;
                return <g key={edge.id}><line x1={source.x} y1={source.y + 18} x2={target.x} y2={target.y - 18} className={edge.physical ? "topology-edge-physical" : edge.relation === "mac-learned-on-port" ? "topology-edge-learning" : edge.relation === "subnet-membership" ? "topology-edge-device" : "topology-edge-network"} /><title>{edge.relation} · {edge.physical ? "verified LLDP/CDP adjacency" : edge.relation === "mac-learned-on-port" ? "SNMP forwarding-table path; not necessarily a direct cable" : "logical relationship"} · confidence {Math.round(edge.confidence * 100)}%</title></g>;
              })}
              {positioned.nodes.map((node) => {
                const isSubnet = node.kind === "subnet" || node.kind === "vlan";
                const isVlan = node.kind === "vlan";
                const isServer = node.kind === "server";
                const active = selected?.id === node.id;
                const radius = isServer ? 25 : isSubnet ? 20 : 16;
                return <g key={node.id} className="topology-node" onClick={() => setSelected(node)} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setSelected(node); }}>
                  <circle cx={node.x} cy={node.y} r={radius + (active ? 4 : 0)} fill={colors[node.kind] || colors.unknown} className="topology-node-circle" />
                  <text x={node.x} y={node.y + 4} textAnchor="middle" className="topology-node-icon">{isServer ? "N" : isVlan ? "V" : isSubnet ? "⌘" : node.kind === "printer" ? "P" : node.kind === "router" ? "R" : node.kind === "switch" ? "S" : "•"}</text>
                  <text x={node.x} y={node.y + radius + 17} textAnchor="middle" className="topology-node-label">{node.label.length > 22 ? node.label.slice(0,20) + "…" : node.label}</text>
                  {!isSubnet && !isServer && <text x={node.x} y={node.y + radius + 30} textAnchor="middle" className="topology-node-ip">{node.ip || ""}</text>}
                  {node.status && <circle cx={node.x + radius - 2} cy={node.y - radius + 2} r="4" className={`topology-status topology-status-${node.status}`} />}
                </g>;
              })}
            </svg>
          </div>
        ) : <div className="empty-state">هنوز Subnet یا دستگاهی برای نمایش ثبت نشده است. ابتدا Preview محدوده‌ها را بررسی و اسکن شبکه را اجرا کنید.</div>}
        <div className="topology-legend">
          {["server","subnet","vlan","router","switch","workstation","windows_server","printer","unknown"].map((kind) => <span key={kind}><i style={{background:colors[kind]}} />{typeLabels[kind]}</span>)}
        </div>
      </section>

      {!!unmappedDevices.length && (
        <section className="topology-detail">
          <div className="topology-section-heading"><div><h2>دستگاه‌های بدون نگاشت Subnet</h2><p className="muted">این دستگاه‌ها از Heartbeat یا شواهد دیگر شناخته شده‌اند، اما عضویت شبکه‌ای قابل اتکا ندارند.</p></div><span className="muted">{unmappedDevices.length} دستگاه</span></div>
          <div className="topology-unmapped-list">{unmappedDevices.map((node) => <button key={node.id} className="topology-unmapped-item" onClick={() => setSelected(node)}><b>{node.label}</b><span dir="ltr">{node.ip || "—"}</span><small>{typeLabels[node.kind] || node.kind} · {statusLabel(node.status)}</small></button>)}</div>
        </section>
      )}

      {selected && (
        <section className="topology-detail">
          <div className="topology-section-heading"><div><h2>{selected.label}</h2><p className="muted">{typeLabels[selected.kind] || selected.kind}</p></div><button className="refresh" onClick={() => setSelected(null)}>بستن</button></div>
          <div className="topology-detail-grid">
            <div><span>IP</span><strong dir="ltr">{(selected.ips || [selected.ip]).filter(Boolean).join(", ") || "—"}</strong></div>
            <div><span>MAC</span><strong dir="ltr">{selected.mac || "—"}</strong></div>
            <div><span>سازنده</span><strong>{selected.vendor || "—"}</strong></div>
            <div><span>Subnet</span><strong dir="ltr">{selected.subnet || "—"}</strong></div>
            <div><span>وضعیت</span><strong>{statusLabel(selected.status)}</strong></div>
            <div><span>اطمینان تشخیص</span><strong>{Math.round(selected.confidence * 100)}٪</strong></div>
            <div><span>مدیریت Agent</span><strong>{selected.agentManaged ? "دارد" : "بدون Agent"}</strong></div>
            <div><span>شناسه دارایی</span><strong>{selected.assetId ? <a className="link-button" href={"/assets/"+encodeURIComponent(selected.assetId)}>مشاهده دارایی</a> : "هنوز تطبیق قطعی نشده"}</strong></div>
            <div><span>آخرین مشاهده</span><strong>{faDate(selected.lastSeen)}</strong></div>
          </div>
          {selected.services?.length ? <p>سرویس‌ها: {selected.services.join("، ")}</p> : null}
          {selected.serviceDetails?.length ? <div><b>نسخه و بنر سرویس‌ها</b>{selected.serviceDetails.map((item)=><p className="muted" key={item.name+item.port}>{item.name} ({item.port}) · {item.product||"نامشخص"} {item.version||""} {item.banner ? "· "+item.banner : ""}</p>)}</div> : null}
          <div><b>شواهد تشخیص</b><p className="muted">{selected.evidence.join(" · ") || "شواهدی ثبت نشده است."}</p></div>
          <div><b>وضعیت روش‌های کشف</b><p className="muted">{Object.entries(selected.diagnostics || {}).map(([method,result]) => method + ": " + result).join(" · ") || "وضعیت روش‌ها ثبت نشده است."}</p></div>
          <div><b>ارتباطات ثبت‌شده</b><p className="muted">{selectedEdges.map((edge) => edge.relation + " (" + Math.round(edge.confidence * 100) + "%) · " + edge.evidence.join(", ")).join(" · ") || "ارتباطی ثبت نشده است."}</p></div>
        </section>
      )}

      <section className="topology-limitations">
        <b>محدودیت دقت توپولوژی</b>
        {(data?.limitations || []).map((item) => <p key={item}>{item}</p>)}
      </section>
    </main>
  );
}
