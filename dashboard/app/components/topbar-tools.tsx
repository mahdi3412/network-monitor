"use client";

import { FormEvent, useEffect, useState } from "react";

export default function TopbarTools() {
  const [query, setQuery] = useState("");
  const [health, setHealth] = useState<"loading" | "ok" | "degraded" | "error">("loading");

  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        const data = response.ok ? await response.json() : null;
        if (active) setHealth(data?.status === "ok" ? "ok" : data?.status === "degraded" ? "degraded" : "error");
      } catch {
        if (active) setHealth("error");
      }
    };
    check();
    const timer = window.setInterval(check, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = query.trim();
    if (value) window.location.assign("/clients?q=" + encodeURIComponent(value));
  }

  const labels = {
    loading: "در حال بررسی",
    ok: "سرور سالم",
    degraded: "نیازمند بررسی",
    error: "عدم دسترسی به سرور"
  };

  return (
    <div className="topbar-tools">
      <form className="global-search" onSubmit={search} role="search">
        <span aria-hidden="true">⌕</span>
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="جستجوی IP، نام سیستم، کاربر..." aria-label="جستجوی سراسری کلاینت‌ها" />
        <button type="submit" disabled={!query.trim()}>جستجو</button>
      </form>
      <span className={"server-health server-health-" + health}>
        <i aria-hidden="true" />
        {labels[health]}
      </span>
    </div>
  );
}
