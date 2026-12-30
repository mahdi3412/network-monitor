"use client";

import { useCallback, useEffect, useState } from "react";

type NetworkEvent = {
  id: number;
  event_type: string;
  severity: "info" | "warning" | "critical" | string;
  title: string;
  description: string | null;
  agent_id: string | null;
  asset_id?: string | null;
  ip: string | null;
  created_at: string;
  acknowledged_at: string | null;
  status: "New" | "Acknowledged" | "Resolved" | "Suppressed";
  occurrence_count: number;
  resolved_at: string | null;
  suppressed_until: string | null;
  updated_at: string | null;
  audit: {id:number;action:string;previous_status:string|null;new_status:string;actor:string;created_at:string}[];
};

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}

export default function EventsPage() {
  const [events, setEvents] = useState<NetworkEvent[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [filter, setFilter] = useState<"all" | "open" | "New" | "Acknowledged" | "Resolved" | "Suppressed">("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/network-events?limit=150" + (filter === "all" ? "" : "&status=" + encodeURIComponent(filter)) + (search.trim() ? "&q=" + encodeURIComponent(search.trim()) : ""), { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      setEvents(Array.isArray(data.events) ? data.events : []);
      setOpenCount(Number(data.open || 0));
      setMessage("");
    } catch {
      setMessage("دریافت رخدادها ناموفق بود؛ اتصال سرور را بررسی کنید.");
    } finally {
      setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  async function updateStatus(id: number, action: "acknowledge" | "resolve" | "suppress" | "reopen") {
    setBusyId(id);
    try {
      const response = await fetch("/api/network-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action, ...(action === "suppress" ? { minutes: 60 } : {}) })
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error("status update failed");
      await load();
    } catch {
      setMessage("ثبت وضعیت رخداد ناموفق بود.");
    } finally { setBusyId(null); }
  }

  return (
    <main className="page-shell events-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">NETWORK OPERATIONS</div>
          <h1>هشدارها و رخدادها</h1>
          <p className="muted">رخدادهای واقعی ثبت‌شده توسط موتور کشف شبکه؛ موارد جدید و دستگاه‌هایی که پس از غیبت دوباره دیده شده‌اند.</p>
        </div>
        <button className="refresh" onClick={() => { setLoading(true); void load(); }}>به‌روزرسانی</button>
      </div>

      <div className="events-summary">
        <div className="card"><span className="muted">رخدادهای باز</span><strong>{openCount.toLocaleString("fa-IR")}</strong></div>
        <div className="card"><span className="muted">نمایش فعلی</span><strong>{events.length.toLocaleString("fa-IR")}</strong></div>
      </div>

      <div className="events-toolbar">
        <div className="filters">
          <button className={filter === "all" ? "tab active" : "tab"} onClick={() => setFilter("all")}>همه</button>
          <button className={filter === "open" ? "tab active" : "tab"} onClick={() => setFilter("open")}>بازها</button>
          <button className={filter === "New" ? "tab active" : "tab"} onClick={() => setFilter("New")}>جدید</button>
          <button className={filter === "Acknowledged" ? "tab active" : "tab"} onClick={() => setFilter("Acknowledged")}>تأییدشده</button>
          <button className={filter === "Resolved" ? "tab active" : "tab"} onClick={() => setFilter("Resolved")}>رفع‌شده</button>
          <button className={filter === "Suppressed" ? "tab active" : "tab"} onClick={() => setFilter("Suppressed")}>نادیده‌گرفته‌شده</button>
        </div>
        <input aria-label="جستجوی رخدادها" value={search} onChange={event=>setSearch(event.target.value)} placeholder="جستجو در عنوان، شرح، IP، Agent ID و نوع رخداد…" />
        <span className="muted">جستجوی سمت سرور · به‌روزرسانی خودکار هر ۱۵ ثانیه</span>
      </div>

      {message && <p className="range-message">{message}</p>}
      {loading ? <div className="empty-state">در حال دریافت رخدادها…</div> : events.length ? (
        <div className="events-list">
          {events.map((event) => (
            <article className={"event-item " + event.severity} key={event.id}>
              <div className="event-severity" aria-hidden="true"><i /></div>
              <div className="event-content">
                <div className="event-title-row">
                  <strong>{event.title}</strong>
                  <span className={"event-badge " + event.severity}>{event.severity === "critical" ? "بحرانی" : event.severity === "warning" ? "هشدار" : "اطلاعات"}</span>
                </div>
                {event.description && <p>{event.description}</p>}
                <div className="event-meta">
                  {event.ip && <span dir="ltr">{event.ip}</span>}{event.agent_id && <span dir="ltr">Agent: {event.agent_id}</span>}{event.asset_id && <a className="link-button" href={"/assets/"+encodeURIComponent(event.asset_id)}>مشاهده دارایی</a>}
                  <span>{dateLabel(event.created_at)}</span>
                  {event.acknowledged_at && <span>تأییدشده · {dateLabel(event.acknowledged_at)}</span>}
                  <span>وضعیت: {event.status === "New" ? "جدید" : event.status === "Acknowledged" ? "تأییدشده" : event.status === "Resolved" ? "رفع‌شده" : "نادیده‌گرفته‌شده"}</span>
                  {event.occurrence_count > 1 && <span>تکرار: {event.occurrence_count}</span>}
                  {event.suppressed_until && <span>تا {dateLabel(event.suppressed_until)}</span>}
                </div>
                <details className="event-evidence"><summary>جزئیات و شواهد رخداد</summary><dl>
                  <div><dt>شناسه رخداد</dt><dd>{event.id}</dd></div>
                  <div><dt>نوع رخداد</dt><dd dir="ltr">{event.event_type}</dd></div>
                  <div><dt>Agent ID</dt><dd dir="ltr">{event.agent_id||"—"}</dd></div>
                  <div><dt>IP</dt><dd dir="ltr">{event.ip||"—"}</dd></div>
                  <div><dt>آخرین تغییر</dt><dd>{event.updated_at?dateLabel(event.updated_at):"—"}</dd></div>
                  <div><dt>زمان رفع</dt><dd>{event.resolved_at?dateLabel(event.resolved_at):"—"}</dd></div>
                </dl></details>
                {event.audit?.length>0 && <details className="event-audit"><summary>تاریخچه تغییر وضعیت ({event.audit.length})</summary><ul>{event.audit.map(entry=><li key={entry.id}>{({created:"ایجاد رخداد",acknowledge:"تأیید",resolve:"رفع",suppress:"نادیده‌گرفتن",reopen:"بازگشایی",auto_resolve:"رفع خودکار",suppression_expired:"پایان مهلت نادیده‌گرفتن",rule_changed:"تغییر قانون",rule_disabled:"غیرفعال‌سازی قانون"} as Record<string,string>)[entry.action]||entry.action} · {({New:"جدید",Acknowledged:"تأییدشده",Resolved:"رفع‌شده",Suppressed:"نادیده‌گرفته‌شده"} as Record<string,string>)[entry.previous_status||""]||entry.previous_status||"—"} ← {({New:"جدید",Acknowledged:"تأییدشده",Resolved:"رفع‌شده",Suppressed:"نادیده‌گرفته‌شده"} as Record<string,string>)[entry.new_status]||entry.new_status} · {entry.actor} · {dateLabel(entry.created_at)}</li>)}</ul></details>}
              </div>
              <div className="filters">
                {event.status === "New" && <button className="refresh event-ack" disabled={busyId === event.id} onClick={() => updateStatus(event.id,"acknowledge")}>تأیید</button>}
                {event.status !== "Resolved" && <button className="refresh event-ack" disabled={busyId === event.id} onClick={() => updateStatus(event.id,"resolve")}>رفع شد</button>}
                {event.status !== "Resolved" && event.status !== "Suppressed" && <button className="refresh event-ack" disabled={busyId === event.id} onClick={() => updateStatus(event.id,"suppress")}>نادیده‌گرفتن ۱ ساعت</button>}
                {event.status === "Resolved" && <button className="refresh event-ack" disabled={busyId === event.id} onClick={() => updateStatus(event.id,"reopen")}>بازگشایی</button>}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state">در این بازه رخدادی ثبت نشده است. این صفحه دادهٔ نمونه نمایش نمی‌دهد.</div>
      )}
    </main>
  );
}
