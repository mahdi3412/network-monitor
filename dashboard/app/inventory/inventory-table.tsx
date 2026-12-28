"use client";

import { useEffect, useMemo, useState } from "react";

type Mode = "software" | "hardware" | "peripherals";
type Asset = {
  id: number; agent_id: string; name: string | null; version?: string | null;
  publisher?: string | null; architecture?: string | null; install_date?: string | null;
  component_type?: string; manufacturer?: string | null; model?: string | null;
  serial_number?: string | null; capacity_bytes?: number | null; details_json?: string | null;
  hostname?: string | null; ip?: string | null; last_seen?: string | null; updated_at: string;
};

const typeLabels: Record<string, string> = {
  system: "سیستم", cpu: "پردازنده", baseboard: "مادربرد", bios: "BIOS",
  memory: "حافظه RAM", disk: "دیسک فیزیکی", partition: "درایو", gpu: "کارت گرافیک",
  network: "کارت شبکه", monitor: "مانیتور", battery: "باتری", tpm: "TPM",
  printer: "پرینتر", keyboard: "کیبورد", mouse: "ماوس", os: "سیستم‌عامل"
};
const peripheralTypes = ["monitor", "printer", "keyboard", "mouse"];

function dateLabel(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}
function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
function exportRows(filename: string, headers: string[], rows: unknown[][]) {
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function InventoryTable({ mode }: { mode: Mode }) {
  const [items, setItems] = useState<Asset[]>([]);
  const [query, setQuery] = useState("");
  const [publisher, setPublisher] = useState("");
  const [architecture, setArchitecture] = useState("all");
  const [type, setType] = useState("all");
  const [page, setPage] = useState(1);
  const [refreshKey, setRefreshKey] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const pageSize = 50;

  useEffect(() => {
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        if (query.trim()) params.set("q", query.trim());
        let endpoint = "/api/inventory/software";
        if (mode === "software") {
          if (publisher.trim()) params.set("publisher", publisher.trim());
          if (architecture !== "all") params.set("architecture", architecture);
        } else {
          endpoint = "/api/inventory/hardware";
          const selectedTypes = mode === "peripherals" ? (type === "all" ? peripheralTypes : [type]) : (type === "all" ? [] : [type]);
          if (selectedTypes.length) params.set("types", selectedTypes.join(","));
        }
        const response = await fetch(endpoint + "?" + params.toString(), { cache: "no-store" });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const data = await response.json();
        setItems(Array.isArray(data.items) ? data.items : []);
        setTotal(Number(data.total || 0));
        setError("");
      } catch {
        setError("دریافت موجودی ناموفق بود. اتصال سرور را بررسی کنید.");
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [mode, query, publisher, architecture, type, page, refreshKey]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const title = mode === "software" ? "موجودی نرم‌افزار" : mode === "hardware" ? "موجودی سخت‌افزار" : "تجهیزات جانبی";
  const subtitle = mode === "software"
    ? "فهرست متمرکز نرم‌افزارهای نصب‌شده روی Agentها، همراه نسخه، ناشر و معماری."
    : mode === "hardware"
      ? "قطعات و مشخصات سخت‌افزاری جمع‌آوری‌شده از تمام سیستم‌های تحت مدیریت."
      : "نمای متمرکز مانیتور، پرینتر، کیبورد و ماوس شناسایی‌شده روی سیستم‌ها.";

  const uniqueAgents = useMemo(() => new Set(items.map((item) => item.agent_id)).size, [items]);

  function exportCurrentPage() {
    if (mode === "software") {
      exportRows("software-inventory.csv", ["Software", "Version", "Publisher", "Architecture", "Hostname", "IP", "Install date", "Agent ID"],
        items.map((item) => [item.name, item.version, item.publisher, item.architecture, item.hostname, item.ip, item.install_date, item.agent_id]));
    } else {
      exportRows(mode === "peripherals" ? "peripherals-inventory.csv" : "hardware-inventory.csv",
        ["Type", "Name", "Manufacturer", "Model", "Serial", "Capacity bytes", "Hostname", "IP", "Agent ID"],
        items.map((item) => [item.component_type, item.name, item.manufacturer, item.model, item.serial_number, item.capacity_bytes, item.hostname, item.ip, item.agent_id]));
    }
  }

  return (
    <main className="page-shell global-inventory-page">
      <div className="page-heading">
        <div><div className="eyebrow">ASSET INVENTORY</div><h1>{title}</h1><p className="muted">{subtitle}</p></div>
        <button className="refresh" onClick={() => setRefreshKey((current) => current + 1)} disabled={loading}>به‌روزرسانی</button>
      </div>

      <div className="global-inventory-summary">
        <div className="card"><span className="muted">تعداد رکوردها</span><strong>{total.toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">Agentهای حاضر در صفحه</span><strong>{uniqueAgents.toLocaleString("fa-IR")}</strong></div>
      </div>

      <div className="global-inventory-filters">
        <input value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} placeholder="جستجوی نام، IP، دستگاه، مدل یا شناسه…" />
        {mode === "software" ? <>
          <input value={publisher} onChange={(event) => { setPage(1); setPublisher(event.target.value); }} placeholder="فیلتر ناشر نرم‌افزار" />
          <select value={architecture} onChange={(event) => { setPage(1); setArchitecture(event.target.value); }}>
            <option value="all">همه معماری‌ها</option><option value="x64-or-native">x64 / Native</option><option value="x86">x86</option>
          </select>
        </> : <select value={type} onChange={(event) => { setPage(1); setType(event.target.value); }}>
          <option value="all">{mode === "peripherals" ? "همه تجهیزات جانبی" : "همه قطعات"}</option>
          {(mode === "peripherals" ? peripheralTypes : Object.keys(typeLabels)).map((key) => <option key={key} value={key}>{typeLabels[key]}</option>)}
        </select>}
        <button className="refresh" onClick={exportCurrentPage} disabled={!items.length}>خروجی CSV صفحه</button>
      </div>

      {error && <p className="range-message">{error}</p>}
      {loading ? <div className="empty-state">در حال دریافت اطلاعات…</div> : items.length ? (
        <div className="table-wrap">
          <table className="table global-inventory-table">
            {mode === "software" ? <>
              <thead><tr><th>نام نرم‌افزار</th><th>نسخه</th><th>ناشر</th><th>معماری</th><th>سیستم</th><th>IP</th><th>تاریخ نصب</th></tr></thead>
              <tbody>{items.map((item) => <tr key={item.id}>
                <td>{item.name || "—"}</td><td>{item.version || "—"}</td><td>{item.publisher || "—"}</td><td>{item.architecture || "—"}</td>
                <td>{item.hostname || "—"}</td><td dir="ltr">{item.ip || "—"}</td><td>{dateLabel(item.install_date)}</td>
              </tr>)}</tbody>
            </> : <>
              <thead><tr><th>نوع</th><th>نام قطعه</th><th>سازنده</th><th>مدل</th><th>شماره سریال</th><th>ظرفیت</th><th>سیستم</th><th>IP</th></tr></thead>
              <tbody>{items.map((item) => <tr key={item.id}>
                <td><span className="service-chip">{typeLabels[item.component_type || ""] || item.component_type}</span></td>
                <td>{item.name || "—"}</td><td>{item.manufacturer || "—"}</td><td>{item.model || "—"}</td><td dir="ltr">{item.serial_number || "—"}</td>
                <td>{item.capacity_bytes ? (item.capacity_bytes / (1024 ** 3)).toFixed(1) + " GB" : "—"}</td>
                <td>{item.hostname || "—"}</td><td dir="ltr">{item.ip || "—"}</td>
              </tr>)}</tbody>
            </>}
          </table>
        </div>
      ) : <div className="empty-state">{mode === "software" ? "نرم‌افزاری برای این فیلتر پیدا نشد. وضعیت آخرین همگام‌سازی Agentها را بررسی کنید." : "قطعه‌ای برای این فیلتر ثبت نشده است. برای نمایش تجهیزات، Agent باید موجودی سخت‌افزار را ارسال کرده باشد."}</div>}

      <div className="global-inventory-pagination">
        <span>صفحه {page.toLocaleString("fa-IR")} از {pages.toLocaleString("fa-IR")} · {total.toLocaleString("fa-IR")} رکورد</span>
        <div><button className="refresh" disabled={page <= 1 || loading} onClick={() => setPage((current) => current - 1)}>قبلی</button><button className="refresh" disabled={page >= pages || loading} onClick={() => setPage((current) => current + 1)}>بعدی</button></div>
      </div>
    </main>
  );
}
