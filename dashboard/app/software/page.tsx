"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type SoftwareRow = {
  agent_id: string; hostname: string | null; ip: string | null; os_version: string | null;
  ram_mb: number | null; name: string; version: string | null; latest_version: string | null; is_outdated: number; publisher: string | null;
  architecture: string | null; install_date: string | null; install_location: string | null;
  source: string | null; collected_at: string; publisher_status:"unknown"|"verified"|"unverified";
};
type Result = { items: SoftwareRow[]; total: number; page: number; pageSize: number; pages: number };

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}

export default function SoftwareInventoryPage() {
  const [query, setQuery] = useState("");
  const [publisher, setPublisher] = useState("");
  const [agentId,setAgentId]=useState("");
  const [publisherStatus,setPublisherStatus]=useState("");
  const [architecture, setArchitecture] = useState("");
  const [os, setOs] = useState("");
  const [subnet, setSubnet] = useState("");
  const [version, setVersion] = useState("");
  const [minRamGb, setMinRamGb] = useState("");
  const [outdated, setOutdated] = useState(false);
  const [installDateFrom,setInstallDateFrom] = useState("");
  const [installDateTo,setInstallDateTo] = useState("");
  const [collectedFrom,setCollectedFrom]=useState("");
  const [collectedTo,setCollectedTo]=useState("");
  const [sort,setSort]=useState("name");
  const [direction,setDirection]=useState("asc");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const params = useMemo(() => {
    const p = new URLSearchParams();
    if (query.trim()) p.set("q", query.trim());
    if (publisher) p.set("publisher", publisher);
    if(agentId.trim())p.set("agentId",agentId.trim());
    if (publisherStatus) p.set("publisherStatus",publisherStatus);
    if (architecture) p.set("architecture", architecture);
    if (os.trim()) p.set("os", os.trim());
    if (subnet.trim()) p.set("subnet", subnet.trim());
    if (version.trim()) p.set("version", version.trim());
    if (minRamGb.trim()) p.set("minRamGb", minRamGb);
    if (outdated) p.set("outdated", "1");
    if (installDateFrom) p.set("installDateFrom",installDateFrom);
    if (installDateTo) p.set("installDateTo",installDateTo);
    if (collectedFrom) p.set("collectedFrom",collectedFrom);
    if (collectedTo) p.set("collectedTo",collectedTo);
    p.set("sort",sort);p.set("direction",direction);
    p.set("page", String(page));
    p.set("pageSize", "50");
    return p;
  }, [query, publisher, agentId, publisherStatus, architecture, os, subnet, version, minRamGb, outdated, installDateFrom, installDateTo, collectedFrom, collectedTo, sort, direction, page]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/software?" + params.toString(), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "دریافت موجودی نرم‌افزار ناموفق بود.");
      setResult(data);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "خطای نامشخص");
    } finally { setLoading(false); }
  }, [params]);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 250);
    return () => clearTimeout(timer);
  }, [load]);

  function reset() {
    setQuery(""); setPublisher(""); setAgentId(""); setPublisherStatus(""); setArchitecture(""); setOs(""); setSubnet(""); setVersion(""); setMinRamGb(""); setOutdated(false); setInstallDateFrom(""); setInstallDateTo(""); setCollectedFrom(""); setCollectedTo(""); setSort("name"); setDirection("asc"); setPage(1);
  }
  const exportParams = new URLSearchParams(params);
  exportParams.set("format", "csv");

  return (
    <main className="page-shell">
      <div className="page-heading">
        <div><div className="eyebrow">ASSET MANAGEMENT</div><h1>موجودی نرم‌افزار سازمان</h1>
          <p className="muted">جستجو و فیلتر روی دیتابیس سرور انجام می‌شود؛ تمام اطلاعات Endpoint به مرورگر منتقل نمی‌شود.</p></div>
        <div className="filters"><a className="refresh" href="/software/publishers">ناشران معتبر</a><a className="refresh" href="/software/catalog">کاتالوگ نسخه‌ها</a><div className="filters"><a className="refresh" href="/software/common">نرم‌افزارهای مشترک</a><a className="refresh" href={"/api/software?" + exportParams.toString()}>خروجی CSV</a></div></div>
      </div>
      <section className="card">
        <div className="inventory-filters">
          <input value={query} onChange={e => {setQuery(e.target.value);setPage(1);}} placeholder="نام نرم‌افزار، نسخه، ناشر، نام سیستم یا IP" aria-label="جستجوی نرم‌افزار" />
          <input value={version} onChange={e => {setVersion(e.target.value);setPage(1);}} placeholder="نسخه شامل..." aria-label="فیلتر نسخه" />
          <input value={publisher} onChange={e => {setPublisher(e.target.value);setPage(1);}} placeholder="ناشر دقیق" aria-label="فیلتر ناشر" />
          <input value={agentId} onChange={e=>{setAgentId(e.target.value);setPage(1);}} placeholder="Agent ID دقیق" aria-label="فیلتر Agent ID"/>
          <select value={publisherStatus} onChange={e=>{setPublisherStatus(e.target.value);setPage(1);}}><option value="">همه وضعیت ناشرها</option><option value="unknown">ناشر نامشخص</option><option value="verified">ناشر تأییدشده</option><option value="unverified">ناشر تأییدنشده</option></select>
          <select value={architecture} onChange={e => {setArchitecture(e.target.value);setPage(1);}}>
            <option value="">همه معماری‌ها</option><option value="x64-or-native">x64 / Native</option><option value="x86">x86</option><option value="arm64">ARM64</option>
          </select>
          <input value={os} onChange={e => {setOs(e.target.value);setPage(1);}} placeholder="سیستم‌عامل شامل..." aria-label="فیلتر سیستم‌عامل" />
          <input value={minRamGb} onChange={e => {setMinRamGb(e.target.value);setPage(1);}} type="number" min="0" max="4096" placeholder="حداقل RAM (GB)" aria-label="حداقل RAM" />
          <label><input type="checkbox" checked={outdated} onChange={e=>{setOutdated(e.target.checked);setPage(1);}}/> فقط نسخه‌های قدیمی</label>
          <input value={subnet} onChange={e => {setSubnet(e.target.value);setPage(1);}} placeholder="Subnet دقیق، مانند 192.168.1.0/24" aria-label="فیلتر Subnet" />
          <label>نصب از <input type="date" value={installDateFrom} onChange={e=>{setInstallDateFrom(e.target.value);setPage(1);}} /></label>
          <label>نصب تا <input type="date" value={installDateTo} onChange={e=>{setInstallDateTo(e.target.value);setPage(1);}} /></label>
          <label>مشاهده از <input type="date" value={collectedFrom} onChange={e=>{setCollectedFrom(e.target.value);setPage(1);}} /></label>
          <label>مشاهده تا <input type="date" value={collectedTo} onChange={e=>{setCollectedTo(e.target.value);setPage(1);}} /></label>
          <select value={sort} onChange={e=>{setSort(e.target.value);setPage(1);}}><option value="name">مرتب‌سازی: نام</option><option value="version">نسخه</option><option value="publisher">ناشر</option><option value="endpoint">سیستم</option><option value="install_date">تاریخ نصب</option><option value="collected_at">آخرین مشاهده</option></select>
          <select value={direction} onChange={e=>{setDirection(e.target.value);setPage(1);}}><option value="asc">صعودی</option><option value="desc">نزولی</option></select>
          <button className="refresh" onClick={reset}>پاک‌کردن فیلترها</button>
        </div>
        <div className="events-toolbar"><strong>{(result?.total ?? 0).toLocaleString("fa-IR")} نتیجه</strong><span className="muted">{loading ? "در حال جستجو…" : "فیلتر سمت سرور فعال است"}</span></div>
        {error && <p className="range-message">{error}</p>}
        <div className="table-wrap"><table className="table">
          <thead><tr><th>نرم‌افزار</th><th>نسخه نصب‌شده</th><th>آخرین نسخه</th><th>وضعیت</th><th>ناشر</th><th>وضعیت ناشر</th><th>سیستم</th><th>IP</th><th>سیستم‌عامل</th><th>RAM</th><th>معماری</th><th>تاریخ نصب</th><th>آخرین جمع‌آوری</th></tr></thead>
          <tbody>{(result?.items || []).map((row, i) => <tr key={row.agent_id + "|" + row.name + "|" + i}>
            <td>{row.name}</td><td>{row.version || "—"}</td><td>{row.latest_version || "—"}</td><td>{row.is_outdated === 1 ? <strong>قدیمی</strong> : row.is_outdated === 0 && row.latest_version ? "به‌روز" : "نامشخص"}</td><td>{row.publisher || <span className="muted">نامشخص</span>}</td><td>{row.publisher_status==="verified"?"تأییدشده":row.publisher_status==="unverified"?"تأییدنشده":"نامشخص"}</td>
            <td><a href={"/clients/" + encodeURIComponent(row.agent_id)}>{row.hostname || row.agent_id}</a></td><td dir="ltr">{row.ip || "—"}</td>
            <td>{row.os_version || "—"}</td><td>{row.ram_mb == null ? "—" : (row.ram_mb / 1024).toFixed(1) + " GB"}</td>
            <td>{row.architecture || "—"}</td><td>{row.install_date || "—"}</td><td>{dateLabel(row.collected_at)}</td>
          </tr>)}
          {!result?.items?.length && <tr><td colSpan={13} className="muted">{loading ? "در حال بارگذاری…" : "موردی پیدا نشد."}</td></tr>}</tbody>
        </table></div>
        <div className="events-toolbar">
          <span className="muted">صفحه {page} از {result?.pages ?? 1}</span>
          <div className="filters"><button className="tab" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>قبلی</button>
            <button className="tab" disabled={page >= (result?.pages ?? 1)} onClick={() => setPage(p => p + 1)}>بعدی</button></div>
        </div>
      </section>
    </main>
  );
}
