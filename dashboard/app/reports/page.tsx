"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Host = {
  agent_id: string; ip: string; hostname: string | null; mac: string | null;
  subnet: string | null; device_type: string | null; status: string;
  last_seen: string; services: string | string[] | null;
};
type Event = {
  id: number; event_type: string; severity: string; title: string;
  description: string | null; ip: string | null; created_at: string;
  acknowledged_at: string | null;
};
type ScanRun = {
  id: number; started_at: string; finished_at: string | null; status: string;
  scanned_ranges: number; discovered_hosts: number; skipped_ranges: number;
};

function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function dateLabel(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}

export default function ReportsPage() {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [runs, setRuns] = useState<ScanRun[]>([]);
  const [openEventCount, setOpenEventCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [hostResponse, eventResponse, scanResponse] = await Promise.all([
        fetch("/api/network-hosts", { cache: "no-store" }),
        fetch("/api/network-events?limit=200", { cache: "no-store" }),
        fetch("/api/network-scan", { cache: "no-store" })
      ]);
      if (!hostResponse.ok || !eventResponse.ok || !scanResponse.ok) throw new Error("report source failed");
      const [hostData, eventData, scanData] = await Promise.all([
        hostResponse.json(), eventResponse.json(), scanResponse.json()
      ]);
      setHosts(Array.isArray(hostData) ? hostData : []);
      setEvents(Array.isArray(eventData.events) ? eventData.events : []);
      setOpenEventCount(Number(eventData.open || 0));
      setRuns(Array.isArray(scanData.recentRuns) ? scanData.recentRuns : []);
      setError("");
    } catch {
      setError("دریافت داده‌های گزارش ناموفق بود. دسترسی API و وضعیت سرور را بررسی کنید.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const servicesCount = useMemo(() => hosts.reduce((sum, host) => {
    if (Array.isArray(host.services)) return sum + host.services.length;
    if (typeof host.services === "string") {
      try { const parsed = JSON.parse(host.services); return sum + (Array.isArray(parsed) ? parsed.length : 0); } catch { return sum; }
    }
    return sum;
  }, 0), [hosts]);

  const online = hosts.filter((host) => host.status === "online").length;
  const openEvents = openEventCount;
  const lastRun = runs[0];

  function exportHosts() {
    downloadCsv("network-devices.csv",
      ["IP", "Hostname", "MAC", "Subnet", "Device type", "Status", "Last seen", "Services"],
      hosts.map((host) => {
        let services = host.services;
        if (typeof services === "string") { try { services = JSON.parse(services); } catch {} }
        return [host.ip, host.hostname, host.mac, host.subnet, host.device_type, host.status, host.last_seen, Array.isArray(services) ? services.join("; ") : services];
      })
    );
  }

  function exportEvents() {
    downloadCsv("network-events.csv",
      ["ID", "Type", "Severity", "Title", "Description", "IP", "Created at", "Acknowledged at"],
      events.map((event) => [event.id, event.event_type, event.severity, event.title, event.description, event.ip, event.created_at, event.acknowledged_at])
    );
  }

  return (
    <main className="page-shell reports-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">NETWORK OPERATIONS REPORTS</div>
          <h1>گزارش‌ها</h1>
          <p className="muted">گزارش‌های عملیاتی بر پایه اطلاعات واقعی موجودی شبکه، رخدادها و تاریخچه اسکن.</p>
        </div>
        <button className="refresh" onClick={() => { setLoading(true); void load(); }}>به‌روزرسانی</button>
      </div>

      {error && <p className="range-message">{error}</p>}
      {loading ? <div className="empty-state">در حال آماده‌سازی گزارش‌ها…</div> : (
        <>
          <div className="reports-summary">
            <div className="card"><span className="muted">دستگاه‌های کشف‌شده</span><strong>{hosts.length.toLocaleString("fa-IR")}</strong></div>
            <div className="card"><span className="muted">دستگاه‌های آنلاین</span><strong>{online.toLocaleString("fa-IR")}</strong></div>
            <div className="card"><span className="muted">سرویس‌های ثبت‌شده</span><strong>{servicesCount.toLocaleString("fa-IR")}</strong></div>
            <div className="card"><span className="muted">رخدادهای باز</span><strong>{openEvents.toLocaleString("fa-IR")}</strong></div>
          </div>

          <section className="report-card">
            <div className="report-heading"><div><h2>گزارش موجودی شبکه</h2><p className="muted">خروجی CSV از دستگاه‌ها و سرویس‌های ثبت‌شده در پایگاه داده.</p></div><button className="refresh" onClick={exportHosts} disabled={!hosts.length}>خروجی CSV دستگاه‌ها</button></div>
            <div className="report-meta"><span>تعداد دستگاه‌ها: {hosts.length.toLocaleString("fa-IR")}</span><span>سرویس‌ها: {servicesCount.toLocaleString("fa-IR")}</span></div>
          </section>

          <section className="report-card">
            <div className="report-heading"><div><h2>گزارش رخدادها</h2><p className="muted">خروجی رخدادهای ثبت‌شده، شامل وضعیت تأیید و زمان وقوع.</p></div><button className="refresh" onClick={exportEvents} disabled={!events.length}>خروجی CSV رخدادها</button></div>
            <div className="report-meta"><span>رخدادهای بارگذاری‌شده: {events.length.toLocaleString("fa-IR")}</span><span>رخدادهای باز: {openEvents.toLocaleString("fa-IR")}</span></div>
          </section>

          <section className="report-card">
            <div className="report-heading"><div><h2>تاریخچه اسکن شبکه</h2><p className="muted">آخرین اسکن‌های ثبت‌شده در SQLite.</p></div><span className="report-count">{runs.length.toLocaleString("fa-IR")} اسکن اخیر</span></div>
            {lastRun && <div className="report-latest">آخرین اسکن: {lastRun.status === "success" ? "موفق" : lastRun.status === "partial" ? "ناقص" : lastRun.status === "running" ? "در حال اجرا" : "خطا"} · {lastRun.discovered_hosts} دستگاه کشف‌شده · {dateLabel(lastRun.started_at)}</div>}
            {runs.length ? <div className="table-wrap"><table className="table">
              <thead><tr><th>شروع</th><th>وضعیت</th><th>Subnetها</th><th>دستگاه کشف‌شده</th><th>رنج حذف‌شده</th><th>پایان</th></tr></thead>
              <tbody>{runs.map((run) => <tr key={run.id}>
                <td>{dateLabel(run.started_at)}</td>
                <td>{run.status === "success" ? "موفق" : run.status === "partial" ? "ناقص" : run.status === "running" ? "در حال اجرا" : run.status === "cancelled" ? "لغوشده" : "خطا"}</td>
                <td>{run.scanned_ranges}</td><td>{run.discovered_hosts}</td><td>{run.skipped_ranges}</td><td>{dateLabel(run.finished_at)}</td>
              </tr>)}</tbody>
            </table></div> : <div className="empty-state">هنوز اجرای اسکن ثبت نشده است.</div>}
          </section>
          <p className="settings-help">گزارش‌ها فقط داده‌های موجود را صادر می‌کنند. برای خروجی کامل‌تر، ابتدا محدوده‌های شبکه را تعریف و اسکن را اجرا کنید. فایل CSV با UTF-8 و BOM برای سازگاری بهتر با Excel تولید می‌شود.</p>
        </>
      )}
    </main>
  );
}
