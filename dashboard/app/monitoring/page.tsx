"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Client = { agent_id: string; hostname: string | null; ip: string | null; last_seen: string };
type Sample = {
  collected_at: string; cpu_percent: number | null; memory_total_bytes: number | null; memory_used_bytes: number | null;
  disk_total_bytes: number | null; disk_free_bytes: number | null; disk_health: string | null; net_rx_bytes_sec: number | null; net_tx_bytes_sec: number | null;
  latency_ms: number | null; packet_loss_percent: number | null; service_status_json: string | null;
};
function percent(used: number | null, total: number | null) {
  return used == null || total == null || total <= 0 ? null : Math.max(0, Math.min(100, used / total * 100));
}
function label(value: number | null, suffix = "%") { return value == null ? "—" : value.toFixed(1) + suffix; }
function bytesText(value: number | null) {
  if (value == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"]; let n = value, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toFixed(1) + " " + units[i];
}
function rate(value: number | null) {
  if (value == null) return "—";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"]; let n = value, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toFixed(1) + " " + units[i];
}
function dateLabel(value: string) { const d = new Date(value); return Number.isFinite(d.getTime()) ? d.toLocaleString("fa-IR") : "—"; }
function serviceRows(value:string|null){try{const rows=JSON.parse(value||"[]");return Array.isArray(rows)?rows:[];}catch{return [];}}
function LineChart({ samples, metric, title, color }: { samples: Sample[]; metric: (s: Sample) => number | null; title: string; color: string }) {
  const values = samples.map(metric).filter((v): v is number => v != null && Number.isFinite(v));
  if (values.length < 2) return <div className="card"><h3>{title}</h3><p className="muted">برای رسم نمودار حداقل دو نمونه معتبر لازم است.</p></div>;
  const min = Math.min(0, ...values), max = Math.max(...values), range = Math.max(1, max - min);
  const coords = samples.map((s, i) => { const v = metric(s); return v == null ? null : [24 + i * 652 / Math.max(1, samples.length - 1), 142 - (v - min) / range * 118] as const; });
  const segments: string[] = []; let current: string[] = [];
  for (const point of coords) { if (!point) { if (current.length) segments.push(current.join(" ")); current = []; } else current.push(point.join(",")); }
  if (current.length) segments.push(current.join(" "));
  return <div className="card"><h3>{title}</h3><svg viewBox="0 0 700 170" role="img" aria-label={title} style={{width:"100%",height:"auto"}}>
    {[24,83,142].map(y => <line key={y} x1="24" x2="676" y1={y} y2={y} stroke="var(--border)" strokeDasharray="4 4" />)}
    {segments.map((points,i) => <polyline key={i} points={points} fill="none" stroke={color} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />)}
  </svg><div className="muted" style={{display:"flex",justifyContent:"space-between"}}><span>{dateLabel(samples[0].collected_at)}</span><span>{dateLabel(samples[samples.length-1].collected_at)}</span></div></div>;
}

export default function MonitoringPage() {
  const [clients, setClients] = useState<Client[]>([]);
  const [agentId, setAgentId] = useState("");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [hours, setHours] = useState(24);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadClients = useCallback(async () => {
    const response = await fetch("/api/inventory?page=1&pageSize=200&sort=hostname&dir=asc", { cache: "no-store" });
    if (!response.ok) throw new Error("دریافت فهرست سیستم‌ها ناموفق بود.");
    const data = await response.json();
    const rows = Array.isArray(data.items) ? data.items : [];
    setClients(rows);
    if (!agentId && rows.length) setAgentId(rows[0].agent_id);
  }, [agentId]);

  const loadSamples = useCallback(async () => {
    if (!agentId) { setSamples([]); return; }
    const response = await fetch("/api/clients/" + encodeURIComponent(agentId) + "/telemetry?hours=" + hours, { cache: "no-store" });
    if (!response.ok) throw new Error("دریافت شاخص‌های پایش ناموفق بود.");
    const data = await response.json();
    setSamples(Array.isArray(data.samples) ? data.samples : []);
  }, [agentId, hours]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try { await loadClients(); if (!cancelled) setError(""); }
      catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : "خطا"); }
      finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [loadClients]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => { try { await loadSamples(); if (!cancelled) setError(""); } catch(e) { if (!cancelled) setError(e instanceof Error ? e.message : "خطا"); } };
    void run();
    const timer = setInterval(run, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [loadSamples]);

  const latest = samples[samples.length - 1];
  const metrics = useMemo(() => ({
    cpu: latest?.cpu_percent ?? null,
    memory: percent(latest?.memory_used_bytes ?? null, latest?.memory_total_bytes ?? null),
    disk: percent(latest?.disk_total_bytes != null && latest.disk_free_bytes != null ? latest.disk_total_bytes - latest.disk_free_bytes : null, latest?.disk_total_bytes ?? null)
  }), [latest]);

  return <main className="page-shell">
    <div className="page-heading"><div><div className="eyebrow">LIVE TELEMETRY</div><h1>مرکز پایش زنده</h1><p className="muted">شاخص‌های واقعی دریافت‌شده از Agent؛ مقادیر فاقد نمونه به‌صورت ناموجود نمایش داده می‌شوند.</p></div>
      <select value={hours} onChange={e => setHours(Number(e.target.value))}><option value={1}>۱ ساعت</option><option value={6}>۶ ساعت</option><option value={24}>۲۴ ساعت</option><option value={72}>۳ روز</option><option value={168}>۷ روز</option></select>
    </div>
    <section className="card">
      <label htmlFor="monitor-agent">سیستم تحت پایش</label>
      <select id="monitor-agent" value={agentId} onChange={e => setAgentId(e.target.value)} style={{width:"100%",marginTop:8}}>
        {clients.map(c => <option key={c.agent_id} value={c.agent_id}>{c.hostname || c.agent_id} · {c.ip || "بدون IP"}</option>)}
      </select>
      {error && <p className="range-message">{error}</p>}
      {loading && <p className="muted">در حال بارگذاری…</p>}
      {!loading && !clients.length && <p className="muted">هنوز Agent ثبت‌شده‌ای وجود ندارد.</p>}
    </section>
    <section className="grid">
      <div className="card"><span className="muted">CPU</span><div className="stat">{label(metrics.cpu)}</div></div>
      <div className="card"><span className="muted">مصرف RAM</span><div className="stat">{label(metrics.memory)}</div></div>
      <div className="card"><span className="muted">مصرف دیسک سیستم</span><div className="stat">{label(metrics.disk)}</div></div>
      <div className="card"><span className="muted">Latency آخرین Heartbeat</span><div className="stat">{latest?.latency_ms == null ? "—" : label(latest.latency_ms," ms")}</div></div>
      <div className="card"><span className="muted">سلامت دیسک</span><div className="stat">{latest?.disk_health || "نامشخص / پشتیبانی‌نشده"}</div></div>
      <div className="card"><span className="muted">دریافت شبکه</span><div className="stat">{rate(latest?.net_rx_bytes_sec ?? null)}</div></div>
      <div className="card"><span className="muted">ارسال شبکه</span><div className="stat">{rate(latest?.net_tx_bytes_sec ?? null)}</div></div>
    </section>
    {latest && <section className="card"><h3>وضعیت سرویس‌های منتخب Windows</h3><div className="table-wrap"><table className="table"><thead><tr><th>سرویس</th><th>نام فنی</th><th>وضعیت</th><th>نوع شروع</th></tr></thead><tbody>
      {serviceRows(latest.service_status_json).map((service:any)=><tr key={service.name}><td>{service.displayName||service.name}</td><td dir="ltr">{service.name}</td><td><span className={"event-badge "+(service.state==="Running"?"info":"warning")}>{service.state==="Running"?"در حال اجرا":service.state==="Stopped"?"متوقف":service.state==="Paused"?"مکث":"نامشخص"}</span></td><td>{service.startMode==="Auto"?"خودکار":service.startMode==="Manual"?"دستی":service.startMode==="Disabled"?"غیرفعال":service.startMode}</td></tr>)}
      {!serviceRows(latest.service_status_json).length&&<tr><td colSpan={4} className="muted">Agent هنوز اطلاعات سرویس‌ها را گزارش نکرده است.</td></tr>}
    </tbody></table></div><p className="muted">{latest.service_status_json ? "سرویس‌های Automatic متوقف یا Pause شده به‌صورت خودکار رخداد هشدار ایجاد می‌کنند." : "برای دریافت این اطلاعات، Agent نسخه 2.2.4 یا جدیدتر لازم است."}</p></section>}
    {samples.length ? <>
      <LineChart samples={samples} metric={s => s.cpu_percent} title="مصرف CPU (%)" color="#4d8df7" />
      <LineChart samples={samples} metric={s => percent(s.memory_used_bytes,s.memory_total_bytes)} title="مصرف RAM (%)" color="#13a88a" />
      <LineChart samples={samples} metric={s => percent(s.disk_total_bytes != null && s.disk_free_bytes != null ? s.disk_total_bytes-s.disk_free_bytes : null,s.disk_total_bytes)} title="مصرف دیسک (%)" color="#d58a32" />
      <LineChart samples={samples} metric={s => s.net_rx_bytes_sec == null ? null : s.net_rx_bytes_sec/1024} title="دریافت شبکه (KB/s)" color="#7b67c7" />
      <LineChart samples={samples} metric={s => s.net_tx_bytes_sec == null ? null : s.net_tx_bytes_sec/1024} title="ارسال شبکه (KB/s)" color="#b45c83" />
      <section className="card"><h3>آخرین نمونه‌ها</h3><div className="table-wrap"><table className="table"><thead><tr><th>زمان</th><th>CPU</th><th>RAM</th><th>دیسک آزاد</th><th>سلامت دیسک</th><th>دریافت</th><th>ارسال</th></tr></thead><tbody>
        {[...samples].reverse().slice(0,30).map((s,i)=><tr key={s.collected_at+i}><td>{dateLabel(s.collected_at)}</td><td>{label(s.cpu_percent)}</td><td>{label(percent(s.memory_used_bytes,s.memory_total_bytes))}</td><td>{bytesText(s.disk_free_bytes)}</td><td>{s.disk_health||"—"}</td><td>{rate(s.net_rx_bytes_sec)}</td><td>{rate(s.net_tx_bytes_sec)}</td></tr>)}
      </tbody></table></div></section>
    </> : <section className="card"><p className="muted">برای این سیستم هنوز نمونه Telemetry دریافت نشده است. پس از نصب نسخه Agent دارای Telemetry و دریافت Heartbeat بعدی، شاخص‌ها در این صفحه ظاهر می‌شوند.</p></section>}
  </main>;
}
