"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";

type Client = Record<string, any>;
type HardwareItem = Record<string, any>;
type SoftwareItem = Record<string, any>;

const TABS = [
  ["overview", "نمای کلی"],
  ["hardware", "سخت‌افزار"],
  ["peripherals", "اتصالات جانبی"],
  ["software", "نرم‌افزارها"],
  ["network", "شبکه"],
  ["history", "تاریخچه"]
] as const;

function dateText(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("fa-IR");
}
function bytesText(value?: number | null) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = n, index = 0;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index++; }
  return size.toFixed(index ? 1 : 0) + " " + units[index];
}
function detailsText(value: unknown) {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" ? JSON.stringify(parsed, null, 2) : "—";
  } catch { return "—"; }
}

export default function ClientDetailPage() {
  const params = useParams<{ agentId: string }>();
  const router = useRouter();
  const agentId = String(params?.agentId || "");
  const [client, setClient] = useState<Client | null>(null);
  const [hardware, setHardware] = useState<HardwareItem[]>([]);
  const [software, setSoftware] = useState<SoftwareItem[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [networkHosts, setNetworkHosts] = useState<any[]>([]);
  const [sync, setSync] = useState<Record<string, any>>({});
  const [tab, setTab] = useState<string>("overview");
  const [softwareQuery, setSoftwareQuery] = useState("");
  const [hardwareQuery, setHardwareQuery] = useState("");
  const [hardwareTypeFilter, setHardwareTypeFilter] = useState("all");
  const [peripheralTypeFilter, setPeripheralTypeFilter] = useState("all");
  const [hardwareManufacturerFilter, setHardwareManufacturerFilter] = useState("all");
  const [softwarePublisherFilter, setSoftwarePublisherFilter] = useState("all");
  const [softwareArchitectureFilter, setSoftwareArchitectureFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load() {
    if (!agentId) return;
    setLoading(true);
    setError("");
    try {
      const [clientResponse, inventoryResponse] = await Promise.all([
        fetch("/api/clients/" + encodeURIComponent(agentId), { cache: "no-store" }),
        fetch("/api/clients/" + encodeURIComponent(agentId) + "/inventory", { cache: "no-store" })
      ]);
      const clientData = await clientResponse.json();
      const inventoryData = await inventoryResponse.json();
      if (!clientResponse.ok) throw new Error(clientData?.error || "کلاینت پیدا نشد.");
      if (!inventoryResponse.ok) throw new Error(inventoryData?.error || "دریافت Inventory ناموفق بود.");
      setClient(clientData.client);
      setHistory(Array.isArray(clientData.history) ? clientData.history : []);
      setNetworkHosts(Array.isArray(clientData.networkHosts) ? clientData.networkHosts : []);
      setHardware(Array.isArray(inventoryData.hardware) ? inventoryData.hardware : []);
      setSoftware(Array.isArray(inventoryData.software) ? inventoryData.software : []);
      setSync(inventoryData.sync || {});
    } catch (e: any) {
      setError(e?.message || "خطا در دریافت اطلاعات کلاینت");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, [agentId]);

  const searchText = (value: unknown) => String(value ?? "").normalize("NFKC").toLocaleLowerCase();
  const matchesQuery = (values: unknown[], query: string) => {
    const terms = searchText(query).trim().split(/\\s+/).filter(Boolean);
    if (!terms.length) return true;
    const haystack = values.map(searchText).join(" ");
    return terms.every((term) => haystack.includes(term));
  };
  const hardwareManufacturers = useMemo(() => [...new Set(hardware.map((item) => String(item.manufacturer || "").trim()).filter(Boolean))].sort(), [hardware]);
  const softwarePublishers = useMemo(() => [...new Set(software.map((item) => String(item.publisher || "").trim()).filter(Boolean))].sort(), [software]);
  const softwareArchitectures = useMemo(() => [...new Set(software.map((item) => String(item.architecture || "").trim()).filter(Boolean))].sort(), [software]);
  const hardwareGroups = useMemo(() => hardware.reduce<Record<string, HardwareItem[]>>((acc, item) => {
    const key = String(item.component_type || "other");
    (acc[key] ||= []).push(item);
    return acc;
  }, {}), [hardware]);
  const peripheralTypes = new Set(["printer", "keyboard", "mouse"]);
  const peripheralGroups = useMemo(() => Object.fromEntries(
    Object.entries(hardwareGroups).filter(([key]) => peripheralTypes.has(key))
  ), [hardwareGroups]);
  const coreHardwareGroups = useMemo(() => Object.fromEntries(
    Object.entries(hardwareGroups).filter(([key]) => !peripheralTypes.has(key))
  ), [hardwareGroups]);
  const groupLabels: Record<string, string> = {
    system: "مشخصات دستگاه", cpu: "پردازنده", baseboard: "مادربرد", bios: "BIOS",
    memory: "حافظه RAM", disk: "دیسک‌ها", partition: "درایوها", gpu: "کارت گرافیک",
    network: "کارت‌های شبکه", monitor: "نمایشگر", battery: "باتری", tpm: "TPM",
    os: "سیستم‌عامل", printer: "پرینترها", keyboard: "کیبوردها", mouse: "ماوس‌ها"
  };
  const filteredCoreHardware = useMemo<Record<string, HardwareItem[]>>(() => Object.fromEntries(Object.entries(coreHardwareGroups).map(([group, items]) => [group, items.filter((item) => {
    if (hardwareTypeFilter !== "all" && group !== hardwareTypeFilter) return false;
    if (hardwareManufacturerFilter !== "all" && item.manufacturer !== hardwareManufacturerFilter) return false;
    return matchesQuery([item.component_type,item.name,item.manufacturer,item.model,item.serial_number,item.version,item.capacity_bytes,item.details_json], hardwareQuery);
  })]).filter(([, items]) => items.length > 0)), [coreHardwareGroups, hardwareQuery, hardwareTypeFilter, hardwareManufacturerFilter]);
  const filteredPeripheralGroups = useMemo<Record<string, HardwareItem[]>>(() => Object.fromEntries(Object.entries(peripheralGroups).map(([group, items]) => [group, items.filter((item) => {
    if (peripheralTypeFilter !== "all" && group !== peripheralTypeFilter) return false;
    if (hardwareManufacturerFilter !== "all" && item.manufacturer !== hardwareManufacturerFilter) return false;
    return matchesQuery([item.name,item.manufacturer,item.model,item.serial_number,item.version,item.details_json], hardwareQuery);
  })]).filter(([, items]) => items.length > 0)), [peripheralGroups, hardwareQuery, peripheralTypeFilter, hardwareManufacturerFilter]);
  const filteredSoftware = useMemo(() => {
    const q = softwareQuery.trim().toLocaleLowerCase();
    return software.filter((item) => {
      if (softwarePublisherFilter !== "all" && item.publisher !== softwarePublisherFilter) return false;
      if (softwareArchitectureFilter !== "all" && item.architecture !== softwareArchitectureFilter) return false;
      return matchesQuery([item.name,item.version,item.publisher,item.architecture,item.install_date,item.install_location,item.source], q);
    });
  }, [software, softwareQuery, softwarePublisherFilter, softwareArchitectureFilter]);

  if (loading && !client) return <main className="shell"><section className="card">در حال دریافت اطلاعات کلاینت...</section></main>;
  if (error && !client) return <main className="shell"><section className="card"><p>{error}</p><button className="refresh" onClick={() => router.push("/")}>بازگشت</button></section></main>;
  if (!client) return null;

  const statusLabel = client.status === "online" ? "آنلاین" : client.status === "recent" ? "اخیراً دیده‌شده" : "آفلاین";


  return (
    <main className="shell">
      <style>{`
        .inventory-group{border:1px solid var(--border,#d9deea);border-radius:10px;margin:10px 0;overflow:hidden}
        .inventory-group>summary{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 14px;cursor:pointer;list-style-position:inside}
        .inventory-group[open]>summary{border-bottom:1px solid var(--border,#d9deea)}
        .inventory-group>summary span{opacity:.7;font-size:12px}
        .inventory-extra{min-width:220px;padding:8px;display:grid;gap:6px}
        .inventory-extra pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:420px;max-height:220px;overflow:auto;font-size:11px}
        .inventory-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0;padding:12px;border:1px solid var(--border,#d9deea);border-radius:10px}
        .inventory-filters input,.inventory-filters select{min-width:170px;flex:1}
        .inventory-filter-count{font-size:12px;opacity:.7;white-space:nowrap}
      `}</style>
      <div className="topbar">
        <div className="brand">
          <h1>{client.hostname || "کلاینت"}</h1>
          <p>{client.ip || "—"} · {client.username || "—"} · {statusLabel}</p>
        </div>
        <div className="range-actions">
          <button className="refresh" onClick={() => router.push("/")}>بازگشت به داشبورد</button>
          <button className="refresh" onClick={load} disabled={loading}>{loading ? "در حال بروزرسانی..." : "بروزرسانی"}</button>
          <a className="refresh" href={"/api/clients/export?format=zip&agentId=" + encodeURIComponent(agentId)}>خروجی کامل ZIP</a>
        </div>
      </div>

      <section className="grid">
        <div className="card"><span className="muted">سخت‌افزار ثبت‌شده</span><div className="stat">{hardware.length}</div></div>
        <div className="card"><span className="muted">نرم‌افزار نصب‌شده</span><div className="stat">{software.length}</div></div>
        <div className="card"><span className="muted">اعضای شبکه مشاهده‌شده</span><div className="stat">{networkHosts.length}</div></div>
        <div className="card"><span className="muted">آخرین اتصال</span><div>{dateText(client.last_seen)}</div></div>
      </section>

      <section className="card">
        <div className="tabs">
          {TABS.map(([key,label]) => <button key={key} className={tab === key ? "tab active" : "tab"} onClick={() => setTab(key)}>{label}</button>)}
        </div>

        {tab === "overview" && (
          <>
            <h2>مشخصات سیستم</h2>
            <div className="detail-grid">
              <div><b>نام کامپیوتر</b><span>{client.hostname || "—"}</span></div>
              <div><b>IP</b><span>{client.ip || "—"}</span></div>
              <div><b>MAC</b><span>{client.mac || "—"}</span></div>
              <div><b>کاربر</b><span>{client.username || "—"}</span></div>
              <div><b>نام و نام خانوادگی</b><span>{[client.first_name,client.last_name].filter(Boolean).join(" ") || "—"}</span></div>
              <div><b>شماره پرسنلی</b><span>{client.personnel_id || "—"}</span></div>
              <div><b>سیستم‌عامل</b><span>{[client.os,client.os_version].filter(Boolean).join(" ") || "—"}</span></div>
              <div><b>CPU</b><span>{client.cpu || "—"}</span></div>
              <div><b>RAM</b><span>{client.ram_mb ? (client.ram_mb / 1024).toFixed(1) + " GB" : "—"}</span></div>
              <div><b>سازنده / مدل</b><span>{[client.manufacturer,client.model].filter(Boolean).join(" / ") || "—"}</span></div>
              <div><b>سریال</b><span>{client.serial_number || "—"}</span></div>
              <div><b>BIOS</b><span>{client.bios_version || "—"}</span></div>
              <div><b>آخرین بوت</b><span>{dateText(client.last_boot)}</span></div>
              <div><b>دیسک کل / آزاد</b><span>{client.disk_total_gb ?? "—"} / {client.disk_free_gb ?? "—"} GB</span></div>
              <div><b>دامنه</b><span>{client.domain || "—"}</span></div>
              <div><b>نسخه Agent</b><span>{client.agent_version || "—"}</span></div>
              <div><b>Gateway</b><span>{client.gateway || "—"}</span></div>
              <div><b>DNS</b><span>{client.dns || "—"}</span></div>
            </div>
            <h3>وضعیت به‌روزرسانی Inventory</h3>
            <div className="detail-grid compact">
              <div><b>آخرین جمع‌آوری سخت‌افزار</b><span>{dateText(sync.hardware?.collectedAt)} · {sync.hardware?.itemCount ?? 0} مورد</span></div>
              <div><b>آخرین جمع‌آوری نرم‌افزار</b><span>{dateText(sync.software?.collectedAt)} · {sync.software?.itemCount ?? 0} مورد</span></div>
            </div>
          </>
        )}

        {tab === "hardware" && (
          <>
            <div className="detail-head">
              <div><h2>سخت‌افزار اصلی ({Object.values(coreHardwareGroups).reduce((n, rows) => n + rows.length, 0)})</h2><p className="muted">آخرین جمع‌آوری: {dateText(sync.hardware?.collectedAt)}</p></div>
              <a className="refresh" href={"/api/clients/export?format=hardware&agentId=" + encodeURIComponent(agentId)}>CSV سخت‌افزار</a>
            </div>
            <div className="detail-grid compact">
              <div><b>پردازنده و مادربرد</b><span>{(coreHardwareGroups.cpu?.length || 0) + (coreHardwareGroups.baseboard?.length || 0)}</span></div>
              <div><b>حافظه و ذخیره‌سازی</b><span>{(coreHardwareGroups.memory?.length || 0) + (coreHardwareGroups.disk?.length || 0) + (coreHardwareGroups.partition?.length || 0)}</span></div>
              <div><b>شبکه و نمایشگر</b><span>{(coreHardwareGroups.network?.length || 0) + (coreHardwareGroups.monitor?.length || 0)}</span></div>
            </div>
            <div className="inventory-filters">
              <input value={hardwareQuery} onChange={(e) => setHardwareQuery(e.target.value)} placeholder="جستجو در نام، مدل، سازنده، سریال و جزئیات..." aria-label="جستجوی سخت‌افزار" />
              <select value={hardwareTypeFilter} onChange={(e) => setHardwareTypeFilter(e.target.value)}><option value="all">همه دسته‌ها</option>{Object.keys(coreHardwareGroups).sort().map((key) => <option key={key} value={key}>{groupLabels[key] || key}</option>)}</select>
              <select value={hardwareManufacturerFilter} onChange={(e) => setHardwareManufacturerFilter(e.target.value)}><option value="all">همه سازندگان</option>{hardwareManufacturers.map((name) => <option key={name} value={name}>{name}</option>)}</select>
              <button className="refresh" onClick={() => {setHardwareQuery("");setHardwareTypeFilter("all");setHardwareManufacturerFilter("all");}}>پاک‌کردن فیلترها</button>
              <span className="inventory-filter-count">{Object.values(filteredCoreHardware).reduce((n, rows) => n + rows.length, 0)} نتیجه</span>
            </div>
            {Object.entries(filteredCoreHardware).map(([group,items]) => (
              <details className="inventory-group" key={group}>
                <summary><b>{groupLabels[group] || group}</b><span>{items.length} مورد</span></summary>
                <div className="table-wrap"><table className="table">
                  <thead><tr><th>نام / مشخصات</th><th>سازنده</th><th>مدل</th><th>ظرفیت</th><th>اطلاعات تکمیلی</th></tr></thead>
                  <tbody>{items.map((item) => <tr key={item.component_key}>
                    <td>{item.name || "—"}</td><td>{item.manufacturer || "—"}</td><td>{item.model || "—"}</td><td>{bytesText(item.capacity_bytes)}</td>
                    <td><details><summary>جزئیات</summary><div className="inventory-extra"><span>سریال: {item.serial_number || "—"}</span><span>نسخه: {item.version || "—"}</span><pre dir="ltr">{detailsText(item.details_json)}</pre></div></details></td>
                  </tr>)}</tbody>
                </table></div>
              </details>
            ))}
            {!hardware.length && <p className="muted">هنوز اطلاعات سخت‌افزار از Agent دریافت نشده است.</p>}
          </>
        )}

        {tab === "peripherals" && (
          <>
            <div className="detail-head">
              <div><h2>اتصالات جانبی ({Object.values(peripheralGroups).reduce((n, rows) => n + rows.length, 0)})</h2><p className="muted">پرینتر، کیبورد و ماوس شناسایی‌شده در آخرین جمع‌آوری سخت‌افزار</p></div>
              <a className="refresh" href={"/api/clients/export?format=hardware&agentId=" + encodeURIComponent(agentId)}>CSV تجهیزات</a>
            </div>
            <div className="inventory-filters">
              <input value={hardwareQuery} onChange={(e) => setHardwareQuery(e.target.value)} placeholder="جستجو در نام، مدل، سازنده، درایور و پورت..." aria-label="جستجوی تجهیزات جانبی" />
              <select value={peripheralTypeFilter} onChange={(e) => setPeripheralTypeFilter(e.target.value)}><option value="all">همه تجهیزات</option><option value="printer">پرینتر</option><option value="keyboard">کیبورد</option><option value="mouse">ماوس</option></select>
              <select value={hardwareManufacturerFilter} onChange={(e) => setHardwareManufacturerFilter(e.target.value)}><option value="all">همه سازندگان</option>{hardwareManufacturers.map((name) => <option key={name} value={name}>{name}</option>)}</select>
              <button className="refresh" onClick={() => {setHardwareQuery("");setPeripheralTypeFilter("all");setHardwareManufacturerFilter("all");}}>پاک‌کردن فیلترها</button>
              <span className="inventory-filter-count">{Object.values(filteredPeripheralGroups).reduce((n, rows) => n + rows.length, 0)} نتیجه</span>
            </div>
            {Object.entries(filteredPeripheralGroups).map(([group,items]) => (
              <details className="inventory-group" key={group} open>
                <summary><b>{groupLabels[group] || group}</b><span>{items.length} مورد</span></summary>
                <div className="table-wrap"><table className="table">
                  <thead><tr><th>نام دستگاه</th><th>سازنده</th><th>مدل / درایور</th><th>وضعیت و پورت</th><th>جزئیات</th></tr></thead>
                  <tbody>{items.map((item) => {
                    let detail: Record<string, any> = {};
                    try { detail = JSON.parse(item.details_json || "{}"); } catch {}
                    return <tr key={item.component_key}>
                      <td>{item.name || "—"}</td><td>{item.manufacturer || "—"}</td><td>{item.model || "—"}</td>
                      <td>{detail.port || detail.status || "—"}</td>
                      <td><details><summary>مشخصات</summary><div className="inventory-extra"><span>سریال: {item.serial_number || "—"}</span><span>نسخه درایور: {item.version || "—"}</span><pre dir="ltr">{detailsText(item.details_json)}</pre></div></details></td>
                    </tr>;
                  })}</tbody>
                </table></div>
              </details>
            ))}
            {!Object.keys(peripheralGroups).length && <p className="muted">هنوز پرینتر، کیبورد یا ماوسی از Agent دریافت نشده است. پس از به‌روزرسانی Agent، جمع‌آوری انجام می‌شود.</p>}
          </>
        )}
        
        {tab === "software" && (
          <>
            <div className="detail-head">
              <div><h2>نرم‌افزارهای نصب‌شده ({filteredSoftware.length})</h2><p className="muted">آخرین جمع‌آوری: {dateText(sync.software?.collectedAt)}</p></div>
              <a className="refresh" href={"/api/clients/export?format=software&agentId=" + encodeURIComponent(agentId)}>CSV نرم‌افزارها</a>
            </div>
            <div className="inventory-filters">
              <input value={softwareQuery} onChange={(e) => setSoftwareQuery(e.target.value)} placeholder="جستجو در نام، نسخه، ناشر، محل نصب و معماری..." aria-label="جستجوی نرم‌افزار" />
              <select value={softwarePublisherFilter} onChange={(e) => setSoftwarePublisherFilter(e.target.value)}><option value="all">همه ناشران</option>{softwarePublishers.map((name) => <option key={name} value={name}>{name}</option>)}</select>
              <select value={softwareArchitectureFilter} onChange={(e) => setSoftwareArchitectureFilter(e.target.value)}><option value="all">همه معماری‌ها</option>{softwareArchitectures.map((name) => <option key={name} value={name}>{name}</option>)}</select>
              <button className="refresh" onClick={() => {setSoftwareQuery("");setSoftwarePublisherFilter("all");setSoftwareArchitectureFilter("all");}}>پاک‌کردن فیلترها</button>
              <span className="inventory-filter-count">{filteredSoftware.length} نتیجه از {software.length}</span>
            </div>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>نام نرم‌افزار</th><th>نسخه</th><th>ناشر</th><th>تاریخ نصب</th><th>معماری</th><th>محل نصب</th></tr></thead>
              <tbody>{filteredSoftware.map((item) => <tr key={item.software_key}>
                <td>{item.name}</td><td>{item.version || "—"}</td><td>{item.publisher || "—"}</td><td>{item.install_date || "—"}</td><td>{item.architecture || "—"}</td><td>{item.install_location || "—"}</td>
              </tr>)}
              {!filteredSoftware.length && <tr><td colSpan={6} className="muted">نرم‌افزاری با این جستجو پیدا نشد.</td></tr>}</tbody>
            </table></div>
            <p className="muted">برنامه‌های قابل‌حمل (Portable) و مواردی که در Registry ثبت نشده‌اند ممکن است شناسایی نشوند.</p>
          </>
        )}

        {tab === "network" && (
          <>
            <h2>اطلاعات شبکه</h2>
            <div className="detail-grid">
              <div><b>کارت اصلی</b><span>{client.adapter || "—"}</span></div>
              <div><b>Gateway</b><span>{client.gateway || "—"}</span></div>
              <div><b>DNS</b><span>{client.dns || "—"}</span></div>
            </div>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>IP</th><th>MAC</th><th>نام</th><th>Subnet</th><th>Interface</th><th>روش</th><th>آخرین مشاهده</th></tr></thead>
              <tbody>{networkHosts.map((item) => <tr key={item.ip}>
                <td>{item.ip}</td><td>{item.mac || "—"}</td><td>{item.hostname || "—"}</td><td>{item.subnet || "—"}</td><td>{item.adapter || "—"}</td><td>{item.method || "—"}</td><td>{dateText(item.last_seen)}</td>
              </tr>)}
              {!networkHosts.length && <tr><td colSpan={7} className="muted">رکورد شبکه‌ای ثبت نشده است.</td></tr>}</tbody>
            </table></div>
          </>
        )}

        {tab === "history" && (
          <>
            <h2>تاریخچه اتصال و Heartbeat</h2>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>زمان</th><th>IP</th><th>نام میزبان</th><th>کاربر</th><th>Latency</th></tr></thead>
              <tbody>{history.map((item) => <tr key={item.received_at}>
                <td>{dateText(item.received_at)}</td><td>{item.ip || "—"}</td><td>{item.hostname || "—"}</td><td>{item.username || "—"}</td><td>{item.latency_ms == null ? "—" : item.latency_ms + " ms"}</td>
              </tr>)}
              {!history.length && <tr><td colSpan={5} className="muted">تاریخچه‌ای ثبت نشده است.</td></tr>}</tbody>
            </table></div>
          </>
        )}
      </section>
    </main>
  );
}
