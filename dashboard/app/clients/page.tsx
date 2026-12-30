"use client";

import { useEffect, useState } from "react";

type ClientRow = {
  agent_id: string;
  ip?: string;
  mac?: string;
  hostname?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
  personnel_id?: string;
  os?: string;
  os_version?: string;
  manufacturer?: string;
  model?: string;
  serial_number?: string;
  status?: string;
  asset_id?: string;
  last_seen?: string;
};

const initialFilters = {
  q: "",
  status: "all",
  os: "",
  manufacturer: "",
  model: "",
  serial: "",
  cpu: "",
  minRamGb: "",
  maxRamGb: "",
  minDisk: "",
  ipRange: "",
  software: "",
  softwareVersion: ""
};

function dateText(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("fa-IR");
}

function statusText(status?: string) {
  if (status === "online") return "آنلاین";
  if (status === "recent") return "اخیراً دیده‌شده";
  return "آفلاین";
}

export default function ClientsPage() {
  const [filters, setFilters] = useState(initialFilters);
  const [sort, setSort] = useState("last_seen");
  const [direction, setDirection] = useState("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [rows, setRows] = useState<ClientRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  function updateFilter(key: keyof typeof initialFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
  }

  useEffect(() => {
    const initialQuery = new URLSearchParams(window.location.search).get("q");
    if (initialQuery) setFilters((current) => ({ ...current, q: initialQuery }));
  }, []);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({
      q: filters.q,
      status: filters.status,
      sort,
      dir: direction,
      page: String(page),
      pageSize: String(pageSize)
    });
    const values: Record<string, string> = {
      os: filters.os,
      manufacturer: filters.manufacturer,
      model: filters.model,
      serial: filters.serial,
      cpu: filters.cpu,
      minRam: filters.minRamGb ? String(Number(filters.minRamGb) * 1024) : "",
      maxRam: filters.maxRamGb ? String(Number(filters.maxRamGb) * 1024) : "",
      minDisk: filters.minDisk,
      ipRange: filters.ipRange,
      software: filters.software,
      softwareVersion: filters.softwareVersion
    };
    for (const [key, value] of Object.entries(values)) {
      if (value.trim()) params.set(key, value.trim());
    }

    setLoading(true);
    setError("");
    fetch("/api/clients/search?" + params.toString(), { cache: "no-store" })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("دریافت فهرست کلاینت‌ها ناموفق بود.")))
      .then((data) => {
        if (!active) return;
        setRows(Array.isArray(data.items) ? data.items : []);
        setTotal(Number(data.total || 0));
        setPageCount(Math.max(1, Number(data.pageCount || 1)));
      })
      .catch((reason) => {
        if (!active) return;
        setError(reason?.message || "خطا در جستجوی کلاینت‌ها");
        setRows([]);
        setTotal(0);
        setPageCount(1);
      })
      .finally(() => { if (active) setLoading(false); });

    return () => { active = false; };
  }, [filters, sort, direction, page, pageSize]);

  function resetFilters() {
    setFilters(initialFilters);
    setSort("last_seen");
    setDirection("desc");
    setPage(1);
  }

  return (
    <main className="shell">
      <div className="topbar">
        <div className="brand">
          <h1>فهرست کلاینت‌ها و Inventory</h1>
          <p>جست‌وجوی ترکیبی، فیلتر سخت‌افزار و نرم‌افزار و خروجی اطلاعات</p>
        </div>
        <div className="range-actions">
          <a className="refresh" href="/">بازگشت به داشبورد</a>
          <a className="refresh" href="/api/clients/export?format=zip">دریافت ZIP کامل</a>
        </div>
      </div>

      <section className="card">
        <input
          value={filters.q}
          onChange={(event) => updateFilter("q", event.target.value)}
          placeholder="جستجو: نام، IP، MAC، کاربر، پرسنلی، مدل، سریال یا CPU"
        />

        <div className="client-filter-panel">
          <details open>
            <summary>فیلترهای پیشرفته</summary>
            <div className="filters">
              <select value={filters.status} onChange={(event) => updateFilter("status", event.target.value)}>
                <option value="all">همه وضعیت‌ها</option>
                <option value="online">آنلاین</option>
                <option value="recent">اخیراً دیده‌شده</option>
                <option value="offline">آفلاین</option>
              </select>
              <input value={filters.os} onChange={(event) => updateFilter("os", event.target.value)} placeholder="سیستم‌عامل / نسخه" />
              <input value={filters.manufacturer} onChange={(event) => updateFilter("manufacturer", event.target.value)} placeholder="سازنده" />
              <input value={filters.model} onChange={(event) => updateFilter("model", event.target.value)} placeholder="مدل دستگاه / قطعه" />
              <input value={filters.serial} onChange={(event) => updateFilter("serial", event.target.value)} placeholder="شماره سریال" />
              <input value={filters.cpu} onChange={(event) => updateFilter("cpu", event.target.value)} placeholder="مدل CPU" />
              <input type="number" min="0" value={filters.minRamGb} onChange={(event) => updateFilter("minRamGb", event.target.value)} placeholder="حداقل RAM (GB)" />
              <input type="number" min="0" value={filters.maxRamGb} onChange={(event) => updateFilter("maxRamGb", event.target.value)} placeholder="حداکثر RAM (GB)" />
              <input type="number" min="0" value={filters.minDisk} onChange={(event) => updateFilter("minDisk", event.target.value)} placeholder="حداقل دیسک (GB)" />
              <input value={filters.ipRange} onChange={(event) => updateFilter("ipRange", event.target.value)} placeholder="رنج IP مثل 192.168.103.0/24" dir="ltr" />
              <input value={filters.software} onChange={(event) => updateFilter("software", event.target.value)} placeholder="نرم‌افزار نصب‌شده" />
              <input value={filters.softwareVersion} onChange={(event) => updateFilter("softwareVersion", event.target.value)} placeholder="نسخه نرم‌افزار" />
              <select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }}>
                <option value="last_seen">مرتب‌سازی: آخرین اتصال</option>
                <option value="hostname">نام کامپیوتر</option>
                <option value="ip">IP</option>
                <option value="ram">RAM</option>
                <option value="disk">ظرفیت دیسک</option>
                <option value="manufacturer">سازنده</option>
                <option value="model">مدل</option>
              </select>
              <select value={direction} onChange={(event) => { setDirection(event.target.value); setPage(1); }}>
                <option value="desc">نزولی</option>
                <option value="asc">صعودی</option>
              </select>
            </div>
          </details>
        </div>

        <div className="inventory-summary">
          <strong>{total.toLocaleString("fa-IR")} نتیجه</strong>
          <span>صفحه {page.toLocaleString("fa-IR")} از {pageCount.toLocaleString("fa-IR")}</span>
          <a className="refresh" href="/api/clients/export?format=clients">CSV کلاینت‌ها</a>
          <a className="refresh" href="/api/clients/export?format=hardware">CSV سخت‌افزار</a>
          <a className="refresh" href="/api/clients/export?format=software">CSV نرم‌افزار</a>
          <button className="refresh" onClick={resetFilters}>پاک کردن فیلترها</button>
        </div>

        {error && <p className="error">{error}</p>}
        {loading && <p className="muted">در حال جستجو...</p>}

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>وضعیت</th><th>IP</th><th>کامپیوتر</th><th>کاربر</th><th>پرسنلی</th>
                <th>سیستم‌عامل</th><th>سازنده / مدل</th><th>سریال</th><th>آخرین اتصال</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((client) => (
                <tr key={client.agent_id}>
                  <td><span className={"status " + (client.status || "offline")}>{statusText(client.status)}</span></td>
                  <td>{client.ip || "—"}</td>
                  <td><a className="link-button" href={"/clients/" + encodeURIComponent(client.agent_id)}>{client.hostname || client.agent_id}</a>{client.asset_id&&<div><a className="muted" href={"/assets/"+encodeURIComponent(client.asset_id)}>دفتر دارایی</a></div>}</td>
                  <td>{[client.first_name, client.last_name].filter(Boolean).join(" ") || client.username || "—"}</td>
                  <td>{client.personnel_id || "—"}</td>
                  <td>{[client.os, client.os_version].filter(Boolean).join(" ") || "—"}</td>
                  <td>{[client.manufacturer, client.model].filter(Boolean).join(" / ") || "—"}</td>
                  <td>{client.serial_number || "—"}</td>
                  <td>{dateText(client.last_seen)}</td>
                </tr>
              ))}
              {!rows.length && !loading && <tr><td colSpan={9} className="muted">کلاینتی با این فیلترها پیدا نشد.</td></tr>}
            </tbody>
          </table>
        </div>

        <div className="range-actions">
          <button className="refresh" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>صفحه قبل</button>
          <span className="muted">صفحه {page} از {pageCount}</span>
          <button className="refresh" disabled={page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>صفحه بعد</button>
          <select value={String(pageSize)} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1); }}>
            <option value="25">۲۵ ردیف</option>
            <option value="50">۵۰ ردیف</option>
            <option value="100">۱۰۰ ردیف</option>
            <option value="200">۲۰۰ ردیف</option>
          </select>
        </div>
      </section>
    </main>
  );
}
