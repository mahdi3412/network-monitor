"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";

type Client = Record<string, any>;
type HardwareItem = Record<string, any>;
type SoftwareItem = Record<string, any>;

const TABS = [
  ["overview", "نمای کلی"],
  ["hardware", "سخت‌افزار"],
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

  const filteredSoftware = useMemo(() => {
    const q = softwareQuery.trim().toLowerCase();
    if (!q) return software;
    return software.filter((item) =>
      [item.name,item.version,item.publisher,item.architecture].join(" ").toLowerCase().includes(q)
    );
  }, [software, softwareQuery]);

  if (loading && !client) return <main className="shell"><section className="card">در حال دریافت اطلاعات کلاینت...</section></main>;
  if (error && !client) return <main className="shell"><section className="card"><p>{error}</p><button className="refresh" onClick={() => router.push("/")}>بازگشت</button></section></main>;
  if (!client) return null;

  const statusLabel = client.status === "online" ? "آنلاین" : client.status === "recent" ? "اخیراً دیده‌شده" : "آفلاین";
  const hardwareGroups = hardware.reduce<Record<string, HardwareItem[]>>((acc, item) => {
    const key = String(item.component_type || "other");
    (acc[key] ||= []).push(item);
    return acc;
  }, {});

  return (
    <main className="shell">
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
              <div><h2>Inventory سخت‌افزار</h2><p className="muted">آخرین جمع‌آوری: {dateText(sync.hardware?.collectedAt)}</p></div>
              <a className="refresh" href={"/api/clients/export?format=hardware&agentId=" + encodeURIComponent(agentId)}>CSV سخت‌افزار</a>
            </div>
            {Object.entries(hardwareGroups).map(([group,items]) => (
              <div key={group}>
                <h3>{group.toUpperCase()} ({items.length})</h3>
                <div className="table-wrap"><table className="table">
                  <thead><tr><th>نام</th><th>سازنده</th><th>مدل</th><th>سریال</th><th>نسخه</th><th>ظرفیت</th><th>جزئیات</th></tr></thead>
                  <tbody>{items.map((item) => <tr key={item.component_key}>
                    <td>{item.name || "—"}</td><td>{item.manufacturer || "—"}</td><td>{item.model || "—"}</td><td>{item.serial_number || "—"}</td><td>{item.version || "—"}</td><td>{bytesText(item.capacity_bytes)}</td><td><details><summary>نمایش</summary><pre dir="ltr">{detailsText(item.details_json)}</pre></details></td>
                  </tr>)}</tbody>
                </table></div>
              </div>
            ))}
            {!hardware.length && <p className="muted">هنوز اطلاعات سخت‌افزار از Agent دریافت نشده است. Agent جدید باید اجرا شود.</p>}
          </>
        )}

        {tab === "software" && (
          <>
            <div className="detail-head">
              <div><h2>نرم‌افزارهای نصب‌شده ({filteredSoftware.length})</h2><p className="muted">آخرین جمع‌آوری: {dateText(sync.software?.collectedAt)}</p></div>
              <a className="refresh" href={"/api/clients/export?format=software&agentId=" + encodeURIComponent(agentId)}>CSV نرم‌افزارها</a>
            </div>
            <input value={softwareQuery} onChange={(e) => setSoftwareQuery(e.target.value)} placeholder="جستجوی نام، نسخه، ناشر یا معماری..." />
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
