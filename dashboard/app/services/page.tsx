"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Host = {
  agent_id: string;
  ip: string;
  hostname: string | null;
  subnet: string | null;
  services: string | string[] | null;
  device_type: string | null;
  status: "online" | "recent" | "offline";
  last_seen: string;
};

type ServiceRow = Host & { service: string };

function parseServices(value: Host["services"]): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function dateLabel(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}

export default function ServicesPage() {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [query, setQuery] = useState("");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/network-hosts", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      setHosts(Array.isArray(data) ? data : []);
      setError("");
    } catch {
      setError("دریافت اطلاعات سرویس‌ها ناموفق بود.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  const rows = useMemo<ServiceRow[]>(() => hosts.flatMap((host) =>
    parseServices(host.services).map((service) => ({ ...host, service }))
  ), [hosts]);

  const serviceNames = useMemo(() => Array.from(new Set(rows.map((row) => row.service))).sort(), [rows]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) =>
      (serviceFilter === "all" || row.service === serviceFilter) &&
      (statusFilter === "all" || row.status === statusFilter) &&
      [row.service, row.ip, row.hostname, row.subnet, row.device_type].join(" ").toLowerCase().includes(q)
    );
  }, [rows, query, serviceFilter, statusFilter]);

  const onlineCount = rows.filter((row) => row.status === "online").length;
  const uniqueHosts = new Set(rows.map((row) => row.agent_id + ":" + row.ip)).size;

  return (
    <main className="page-shell services-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">NETWORK SERVICES</div>
          <h1>سرورها و سرویس‌های کشف‌شده</h1>
          <p className="muted">خدمات شبکه‌ای که در آخرین اسکن Full روی دستگاه‌ها پاسخ داده‌اند. این فهرست مشاهدهٔ آخرین نتیجهٔ اسکن است، نه مانیتورینگ دائمی پورت‌ها.</p>
        </div>
        <button className="refresh" onClick={() => { setLoading(true); void load(); }}>به‌روزرسانی</button>
      </div>

      <div className="services-summary">
        <div className="card"><span className="muted">سرویس‌های کشف‌شده</span><strong>{rows.length.toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">دستگاه‌های دارای سرویس</span><strong>{uniqueHosts.toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">موارد روی دستگاه آنلاین</span><strong>{onlineCount.toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">انواع سرویس</span><strong>{serviceNames.length.toLocaleString("fa-IR")}</strong></div>
      </div>

      <div className="services-note">
        <b>نکته:</b> برای تکمیل این فهرست، پروفایل اسکن را روی Full قرار دهید. اسکن Full فقط پورت‌های مشخص و محدود پروژه را بررسی می‌کند و اسکن گستردهٔ همهٔ پورت‌ها انجام نمی‌دهد.
      </div>

      <div className="inventory-filters">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="جستجو بر اساس سرویس، IP، نام دستگاه یا Subnet" />
        <select value={serviceFilter} onChange={(event) => setServiceFilter(event.target.value)}>
          <option value="all">همه سرویس‌ها</option>
          {serviceNames.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
          <option value="all">همه وضعیت‌ها</option>
          <option value="online">آنلاین</option>
          <option value="recent">اخیراً دیده‌شده</option>
          <option value="offline">آفلاین</option>
        </select>
        <span className="inventory-filter-count">{filtered.length.toLocaleString("fa-IR")} نتیجه</span>
      </div>

      {error && <p className="range-message">{error}</p>}
      {loading ? <div className="empty-state">در حال دریافت سرویس‌ها…</div> : filtered.length ? (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>سرویس</th><th>وضعیت دستگاه</th><th>IP</th><th>نام دستگاه</th><th>نوع دستگاه</th><th>Subnet</th><th>آخرین مشاهده</th></tr></thead>
            <tbody>{filtered.map((row) => (
              <tr key={row.agent_id + ":" + row.ip + ":" + row.service}>
                <td><span className="service-chip">{row.service}</span></td>
                <td><span className={"status " + row.status}>{row.status === "online" ? "آنلاین" : row.status === "recent" ? "اخیراً دیده‌شده" : "آفلاین"}</span></td>
                <td dir="ltr">{row.ip}</td>
                <td>{row.hostname || "—"}</td>
                <td>{row.device_type || "unknown"}</td>
                <td dir="ltr">{row.subnet || "—"}</td>
                <td>{dateLabel(row.last_seen)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <div className="empty-state">{rows.length ? "با فیلترهای فعلی سرویسی پیدا نشد." : "هنوز سرویسی ثبت نشده است. برای کشف سرویس‌ها اسکن Full را اجرا کنید."}</div>
      )}
    </main>
  );
}
