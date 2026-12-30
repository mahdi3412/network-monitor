import { execFile } from "node:child_process";
import path from "node:path";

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


  const port = Number(process.env.PORT || 3000);

  // این هدرها برای عبور درخواست‌های داخلی از middleware احراز هویت لازم‌اند.
  const adminUser = process.env.ADMIN_USERNAME || "";
  const adminPassword = process.env.ADMIN_PASSWORD || "";
  const adminHeaders =
    adminUser && adminPassword
      ? {
          authorization: `Basic ${Buffer.from(
            `${adminUser}:${adminPassword}`
          ).toString("base64")}`,
          ...(process.env.TRUST_PROXY_HEADERS === "true" && (process.env.REQUIRE_HTTPS === "true" || (process.env.NODE_ENV === "production" && process.env.REQUIRE_HTTPS !== "false")) ? { "x-forwarded-proto": "https" } : {}),
          ...(process.env.ADMIN_INTERNAL_API_TOKEN && process.env.ADMIN_INTERNAL_API_TOKEN.length >= 32 ? { "x-network-monitor-internal-token": process.env.ADMIN_INTERNAL_API_TOKEN } : {})
        }
      : {};

  let alertEvaluationTimer: ReturnType<typeof setTimeout> | null = null;
  const triggerAlertEvaluation = async (): Promise<void> => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/alert-evaluation`, {
        method: "POST",
        headers: adminHeaders,
        cache: "no-store"
      });
      if (!response.ok) console.error(`[network-monitor] Alert evaluation failed: HTTP ${response.status}`);
    } catch (error) {
      console.error("[network-monitor] Alert evaluation scheduler failed:", error);
    } finally {
      alertEvaluationTimer = setTimeout(triggerAlertEvaluation, 30_000);
    }
  };
  console.log("[network-monitor] Alert evaluator scheduled every 30 seconds.");
  alertEvaluationTimer = setTimeout(triggerAlertEvaluation, 30_000);


  // زمان‌بند هر ۳۰ ثانیه تنظیمات پایدار را بررسی می‌کند؛ تغییر فعال/غیرفعال بدون restart اعمال می‌شود.
  let nextScanAt = Date.now() + 60_000;
  let lastIntervalSeconds = 0;
  const triggerScan = async (): Promise<void> => {
    try {
      const settingsResponse = await fetch(
        `http://127.0.0.1:${port}/api/scan-settings`,
        { headers: adminHeaders, cache: "no-store" }
      );
      if (!settingsResponse.ok) throw new Error(`settings HTTP ${settingsResponse.status}`);
      const settingsData = await settingsResponse.json() as { settings?: { enabled?: boolean; intervalSeconds?: number } };
      const scan = settingsData.settings;
      if (!scan) throw new Error("scan settings response is empty");
      if (!scan.enabled) {
        nextScanAt = Date.now() + 30_000;
        lastIntervalSeconds = Number(scan.intervalSeconds || 900);
      } else {
        const intervalSeconds = Math.max(300, Number(scan.intervalSeconds || 900));
        if (lastIntervalSeconds && lastIntervalSeconds !== intervalSeconds) {
          nextScanAt = Math.min(nextScanAt, Date.now() + intervalSeconds * 1000);
        }
        lastIntervalSeconds = intervalSeconds;
        if (Date.now() >= nextScanAt) {
          const response = await fetch(
            `http://127.0.0.1:${port}/api/network-scan`,
            {
              method: "POST",
              headers: { "content-type": "application/json", ...adminHeaders },
              body: JSON.stringify({ scope: "all" }),
              cache: "no-store"
            }
          );
          if (!response.ok) {
            console.error(`[network-monitor] Automatic network scan failed: HTTP ${response.status}`);
            nextScanAt = Date.now() + 30_000;
          } else {
            nextScanAt = Date.now() + intervalSeconds * 1000;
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

  // Retention cleanup is daily and uses conservative, configurable age limits.
  const triggerRetention = async (): Promise<void> => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/maintenance/retention`, {
        method: "POST", headers: adminHeaders, cache: "no-store"
      });
      if (!response.ok) console.error(`[network-monitor] Retention cleanup failed: HTTP ${response.status}`);
      else console.log("[network-monitor] Retention cleanup completed.");
    } catch (error) {
      console.error("[network-monitor] Retention cleanup scheduler failed:", error);
    } finally {
      const hours = Math.max(6, Math.min(168, Number(process.env.RETENTION_INTERVAL_HOURS || 24)));
      setTimeout(triggerRetention, hours * 60 * 60 * 1000);
    }
  };
  setTimeout(triggerRetention, 90_000);

  // Optional daily SQLite backup. Keep it disabled until the operator configures a durable backup volume.
  if (isTrue(process.env.BACKUP_ENABLED)) {
    const triggerBackup = (): void => {
      const script = path.join(process.cwd(), "dashboard", "scripts", "backup.mjs");
      execFile(process.execPath, [script], { cwd: process.cwd(), env: process.env }, (error, stdout, stderr) => {
        if (error) console.error("[network-monitor] Scheduled backup failed:", stderr || error.message);
        else console.log("[network-monitor] Scheduled backup completed:", String(stdout).trim());
      });
      const hours = Math.max(1, Math.min(168, Number(process.env.BACKUP_INTERVAL_HOURS || 24)));
      setTimeout(triggerBackup, hours * 60 * 60 * 1000);
    };
    setTimeout(triggerBackup, 120_000);
  }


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
