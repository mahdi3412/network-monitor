import { all, initDb, run } from "./db";
import { scanConfig, type ScanConfig } from "./scan-config";

const SETTING_KEY = "network_scan";

export function normalizeScanSettings(input: unknown, env: Record<string, string | undefined> = process.env): ScanConfig {
  const value = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const merged: Record<string, string | undefined> = { ...env };
  const assign = (key: string, envKey: string, convert: (value: unknown) => string) => {
    if (Object.prototype.hasOwnProperty.call(value, key)) merged[envKey] = convert(value[key]);
  };

  assign("enabled", "NETWORK_SCAN_ENABLED", (item) => String(item === true));
  assign("profile", "NETWORK_SCAN_PROFILE", (item) => String(item ?? ""));
  assign("maxHostsPerRange", "NETWORK_SCAN_MAX_HOSTS_PER_RANGE", (item) => String(item));
  assign("maxTotalHosts", "NETWORK_SCAN_MAX_TOTAL_HOSTS", (item) => String(item));
  assign("parallelPings", "NETWORK_SCAN_PARALLEL", (item) => String(item));
  assign("batchDelayMs", "NETWORK_SCAN_BATCH_DELAY_MS", (item) => String(item));
  assign("includeRouted", "NETWORK_SCAN_INCLUDE_ROUTED", (item) => String(item === true));
  assign("maxMinutes", "NETWORK_SCAN_MAX_MINUTES", (item) => String(item));
  assign("intervalSeconds", "NETWORK_SCAN_INTERVAL_SECONDS", (item) => String(item));

  return scanConfig(merged);
}

export async function getEffectiveScanConfig(): Promise<ScanConfig> {
  await initDb();
  const rows = await all<{ setting_value: string }>(
    "SELECT setting_value FROM app_settings WHERE setting_key=? LIMIT 1",
    [SETTING_KEY]
  );
  if (!rows.length) return scanConfig();

  try {
    return normalizeScanSettings(JSON.parse(rows[0].setting_value));
  } catch {
    return scanConfig();
  }
}

export async function saveScanSettings(input: unknown): Promise<ScanConfig> {
  await initDb();
  const config = normalizeScanSettings(input);
  await run(
    "INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at",
    [SETTING_KEY, JSON.stringify(config), new Date().toISOString()]
  );
  return config;
}
