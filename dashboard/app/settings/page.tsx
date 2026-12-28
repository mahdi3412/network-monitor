"use client";

import { useEffect, useState } from "react";

type Settings = {
  enabled: boolean;
  profile: "passive" | "light" | "full";
  maxHostsPerRange: number;
  maxTotalHosts: number;
  parallelPings: number;
  batchDelayMs: number;
  includeRouted: boolean;
  maxMinutes: number;
  intervalSeconds: number;
};

const defaults: Settings = {
  enabled: false,
  profile: "light",
  maxHostsPerRange: 1022,
  maxTotalHosts: 4096,
  parallelPings: 8,
  batchDelayMs: 250,
  includeRouted: false,
  maxMinutes: 20,
  intervalSeconds: 900
};

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings>(defaults);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    fetch("/api/scan-settings", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error("load failed");
        setSettings({ ...defaults, ...data.settings });
      })
      .catch(() => setMessage("خواندن تنظیمات ناموفق بود."))
      .finally(() => setLoading(false));
  }, []);

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  async function save() {
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/scan-settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ settings })
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error("save failed");
      setSettings({ ...defaults, ...data.settings });
      setMessage("تنظیمات ذخیره شد و زمان‌بند حداکثر طی ۳۰ ثانیه تنظیمات جدید را اعمال می‌کند.");
    } catch {
      setMessage("ذخیره تنظیمات ناموفق بود.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="page-shell settings-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">SYSTEM CONFIGURATION</div>
          <h1>تنظیمات اسکن شبکه</h1>
          <p className="muted">پروفایل، زمان‌بندی و سقف‌های ایمنی اسکن را از داشبورد مدیریت کنید؛ برای اعمال تغییرات نیازی به راه‌اندازی مجدد سرور نیست.</p>
        </div>
      </div>

      {loading ? <div className="empty-state">در حال بارگذاری تنظیمات…</div> : (
        <>
          <section className="settings-card">
            <div className="settings-card-heading"><h2>زمان‌بندی اسکن</h2><span className={settings.enabled ? "settings-state enabled" : "settings-state"}>{settings.enabled ? "اسکن خودکار فعال" : "اسکن خودکار غیرفعال"}</span></div>
            <label className="settings-toggle">
              <input type="checkbox" checked={settings.enabled} onChange={(event) => update("enabled", event.target.checked)} />
              <span><b>فعال‌سازی اسکن خودکار</b><small>اولین اجرا یک دقیقه پس از شروع سرور و سپس طبق فاصله زمانی تنظیم‌شده انجام می‌شود.</small></span>
            </label>
            <div className="settings-grid">
              <label><span>فاصله بین اسکن‌ها (دقیقه)</span><input type="number" min={5} max={1440} value={Math.round(settings.intervalSeconds / 60)} onChange={(event) => update("intervalSeconds", Number(event.target.value) * 60)} /></label>
              <label><span>حداکثر زمان هر اسکن (دقیقه)</span><input type="number" min={1} max={240} value={settings.maxMinutes} onChange={(event) => update("maxMinutes", Number(event.target.value))} /></label>
            </div>
          </section>

          <section className="settings-card">
            <div className="settings-card-heading"><h2>روش کشف دستگاه‌ها</h2></div>
            <label className="settings-field"><span>پروفایل اسکن</span>
              <select value={settings.profile} onChange={(event) => update("profile", event.target.value as Settings["profile"])}>
                <option value="passive">Passive — فقط جدول ARP، بدون ارسال بسته</option>
                <option value="light">Light — Ping، DNS و NetBIOS با نرخ کنترل‌شده</option>
                <option value="full">Full — Light به‌علاوه بررسی پورت‌های منتخب و SNMP اختیاری</option>
              </select>
            </label>
            <label className="settings-toggle">
              <input type="checkbox" checked={settings.includeRouted} onChange={(event) => update("includeRouted", event.target.checked)} />
              <span><b>اسکن شبکه‌های پشت روتر</b><small>به‌صورت پیش‌فرض خاموش است؛ فقط در صورت داشتن مجوز و نیاز واقعی فعال کنید.</small></span>
            </label>
          </section>

          <section className="settings-card">
            <div className="settings-card-heading"><h2>محدودیت‌های ایمنی و کارایی</h2></div>
            <div className="settings-grid">
              <label><span>حداکثر IP در هر Subnet</span><input type="number" min={2} max={8190} value={settings.maxHostsPerRange} onChange={(event) => update("maxHostsPerRange", Number(event.target.value))} /></label>
              <label><span>حداکثر IP در هر اسکن</span><input type="number" min={2} max={65534} value={settings.maxTotalHosts} onChange={(event) => update("maxTotalHosts", Number(event.target.value))} /></label>
              <label><span>تعداد Ping هم‌زمان</span><input type="number" min={1} max={64} value={settings.parallelPings} onChange={(event) => update("parallelPings", Number(event.target.value))} /></label>
              <label><span>مکث بین دسته‌ها (میلی‌ثانیه)</span><input type="number" min={0} max={5000} value={settings.batchDelayMs} onChange={(event) => update("batchDelayMs", Number(event.target.value))} /></label>
            </div>
            <p className="settings-help">مقادیر خارج از محدودهٔ مجاز هنگام ذخیره به سقف ایمن نزدیک‌سازی می‌شوند. افزایش تعداد IP یا هم‌زمانی می‌تواند بار شبکه و سرور را بیشتر کند.</p>
          </section>

          {message && <p className="range-message">{message}</p>}
          <div className="settings-actions"><button className="refresh" onClick={save} disabled={saving}>{saving ? "در حال ذخیره…" : "ذخیره تنظیمات"}</button></div>
        </>
      )}
    </main>
  );
}
