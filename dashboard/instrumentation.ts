function isTrue(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes(
    String(value || "").toLowerCase()
  );
}

export async function register(): Promise<void> {
  // فقط در محیط Node.js اجرا شود.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // هنگام build هیچ اسکن یا زمان‌بندی پس‌زمینه‌ای اجرا نشود.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const state = globalThis as typeof globalThis & {
    __networkMonitorServerScanStarted?: boolean;
  };

  // جلوگیری از راه‌اندازی چندباره زمان‌بندها در یک process.
  if (state.__networkMonitorServerScanStarted) return;
  state.__networkMonitorServerScanStarted = true;

  // محدودکننده DNS باید پیش از شروع کارهای شبکه نصب شود.
  try {
    const { installDnsLimiter } = await import("./lib/dns-limiter");
    installDnsLimiter();
  } catch (error) {
    console.error(
      "[network-monitor] Failed to install DNS limiter; DNS concurrency is not protected:",
      error
    );
  }

  const { getEffectiveScanConfig } = await import("./lib/scan-settings");
  const port = Number(process.env.PORT || 3000);

  // این هدرها برای عبور درخواست‌های داخلی از middleware احراز هویت لازم‌اند.
  const adminUser = process.env.ADMIN_USERNAME || "";
  const adminPassword = process.env.ADMIN_PASSWORD || "";
  const adminHeaders =
    adminUser && adminPassword
      ? {
          authorization: `Basic ${Buffer.from(
            `${adminUser}:${adminPassword}`
          ).toString("base64")}`
        }
      : {};

  // زمان‌بند هر ۳۰ ثانیه تنظیمات پایدار را بررسی می‌کند؛ تغییر فعال/غیرفعال بدون restart اعمال می‌شود.
  let nextScanAt = Date.now() + 60_000;
  let lastIntervalSeconds = 0;
  const triggerScan = async (): Promise<void> => {
    try {
      const scan = await getEffectiveScanConfig();
      if (!scan.enabled) {
        nextScanAt = Date.now() + 30_000;
        lastIntervalSeconds = scan.intervalSeconds;
      } else {
        if (lastIntervalSeconds && lastIntervalSeconds !== scan.intervalSeconds) {
          nextScanAt = Math.min(nextScanAt, Date.now() + scan.intervalSeconds * 1000);
        }
        lastIntervalSeconds = scan.intervalSeconds;
        if (Date.now() >= nextScanAt) {
          const response = await fetch(
            `http://127.0.0.1:${port}/api/network-scan`,
            { method: "POST", headers: adminHeaders, cache: "no-store" }
          );
          if (!response.ok) {
            console.error(`[network-monitor] Automatic network scan failed: HTTP ${response.status}`);
            nextScanAt = Date.now() + 30_000;
          } else {
            nextScanAt = Date.now() + scan.intervalSeconds * 1000;
          }
        }
      }
    } catch (error) {
      console.error("[network-monitor] Automatic network scan scheduler failed:", error);
      nextScanAt = Date.now() + 30_000;
    } finally {
      setTimeout(triggerScan, 30_000);
    }
  };

  console.log("[network-monitor] Scan scheduler started; persisted settings are checked every 30 seconds.");
  setTimeout(triggerScan, 60_000);

  // همگام‌سازی دوره‌ای کاربران و در صورت درخواست، کامپیوترهای Active Directory.
  if (isTrue(process.env.AD_ENABLED)) {
    const adIntervalMs =
      Math.max(10, Number(process.env.AD_SYNC_INTERVAL_MINUTES || 60)) *
      60 *
      1000;

    const actions = [
      "sync-users",
      ...(isTrue(process.env.AD_SYNC_COMPUTERS) ? ["sync-computers"] : [])
    ];

    const triggerAdSync = async (): Promise<void> => {
      try {
        for (const action of actions) {
          const response = await fetch(
            `http://127.0.0.1:${port}/api/directory`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...adminHeaders
              },
              body: JSON.stringify({ action }),
              cache: "no-store"
            }
          );

          if (!response.ok) {
            console.error(
              `[network-monitor] AD ${action} failed: HTTP ${response.status}`
            );
          } else {
            console.log(
              `[network-monitor] AD ${action} completed successfully`
            );
          }
        }
      } catch (error) {
        console.error(
          "[network-monitor] Active Directory synchronization failed:",
          error
        );
      } finally {
        setTimeout(triggerAdSync, adIntervalMs);
      }
    };

    console.log(
      `[network-monitor] Active Directory synchronization enabled. Interval: ${adIntervalMs / 60_000} minutes`
    );

    // اولین همگام‌سازی ۱۵ ثانیه بعد از راه‌اندازی.
    setTimeout(triggerAdSync, 15_000);
  }
}
