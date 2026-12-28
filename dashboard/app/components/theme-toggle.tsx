"use client";

import { useEffect, useState } from "react";

type Theme = "dark" | "light";

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    let saved = "dark";
    try { saved = window.localStorage.getItem("network-monitor-theme") || "dark"; } catch {}
    const next: Theme = saved === "light" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
  }, []);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try { window.localStorage.setItem("network-monitor-theme", next); } catch {}
  }

  return (
    <button className="theme-toggle" type="button" onClick={toggle} aria-label={theme === "dark" ? "فعال‌کردن حالت روشن" : "فعال‌کردن حالت تیره"}>
      <span aria-hidden="true">{theme === "dark" ? "☼" : "◐"}</span>
      {theme === "dark" ? "حالت روشن" : "حالت تیره"}
    </button>
  );
}
