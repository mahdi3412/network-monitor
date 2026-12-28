"use client";

import { useCallback, useEffect, useState } from "react";

type NetworkEvent = {
  id: number;
  event_type: string;
  severity: "info" | "warning" | "critical" | string;
  title: string;
  description: string | null;
  agent_id: string | null;
  ip: string | null;
  created_at: string;
  acknowledged_at: string | null;
};

function dateLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("fa-IR") : "—";
}

export default function EventsPage() {
  const [events, setEvents] = useState<NetworkEvent[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [filter, setFilter] = useState<"all" | "open">("all");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/network-events?limit=150" + (filter === "open" ? "&status=open" : ""), { cache: "no-store" });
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
  }, [filter]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  async function acknowledge(id: number) {
    setBusyId(id);
    try {
      const response = await fetch("/api/network-events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, action: "acknowledge" })
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error("acknowledge failed");
      await load();
    } catch {
      setMessage("ثبت تأیید رخداد ناموفق بود.");
    } finally {
      setBusyId(null);
    }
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
          <button className={filter === "all" ? "tab active" : "tab"} onClick={() => setFilter("all")}>همه رخدادها</button>
          <button className={filter === "open" ? "tab active" : "tab"} onClick={() => setFilter("open")}>فقط بازها</button>
        </div>
        <span className="muted">به‌روزرسانی خودکار هر ۱۵ ثانیه</span>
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
                  {event.ip && <span dir="ltr">{event.ip}</span>}
                  <span>{dateLabel(event.created_at)}</span>
                  {event.acknowledged_at && <span>تأییدشده · {dateLabel(event.acknowledged_at)}</span>}
                </div>
              </div>
              {!event.acknowledged_at && <button className="refresh event-ack" disabled={busyId === event.id} onClick={() => acknowledge(event.id)}>{busyId === event.id ? "در حال ثبت…" : "تأیید رخداد"}</button>}
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state">در این بازه رخدادی ثبت نشده است. این صفحه دادهٔ نمونه نمایش نمی‌دهد.</div>
      )}
    </main>
  );
}
