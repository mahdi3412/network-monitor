import crypto from "node:crypto";

export const cleanText = (value: unknown, max = 300): string | null => {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  return text || null;
};

const safeJson = (value: unknown, max = 16_384) => {
  try {
    const text = JSON.stringify(value && typeof value === "object" ? value : {});
    return text.length <= max ? text : "{}";
  } catch {
    return "{}";
  }
};

export function normalizeCollectedAt(value: unknown, now = Date.now()) {
  const parsed = value ? new Date(String(value)).getTime() : NaN;
  // Agent clocks can be ahead; future timestamps must not make stale inventory look fresh.
  return new Date(Number.isFinite(parsed) ? Math.min(parsed, now) : now).toISOString();
}

export function validAgentKey(supplied: string, storedHash: string) {
  if (!/^[a-f0-9]{48,128}$/i.test(supplied) || !/^[a-f0-9]{64}$/i.test(storedHash || "")) return false;
  const actual = crypto.createHash("sha256").update(supplied).digest();
  const expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function normalizeHardware(items: unknown[], collectedAt: string) {
  const allowed = new Set(["system", "cpu", "baseboard", "bios", "memory", "disk", "partition", "gpu", "network", "monitor", "battery", "tpm", "os", "printer", "keyboard", "mouse"]);
  return items.slice(0, 500).flatMap((raw: any) => {
    if (!raw || typeof raw !== "object") return [];
    const type = cleanText(raw.componentType, 40)?.toLowerCase() || "";
    if (!allowed.has(type)) return [];
    const name = cleanText(raw.name, 300);
    const key = cleanText(raw.componentKey, 500) || [type, name || "unknown", cleanText(raw.model, 120) || ""].join(":");
    const hasCapacity = raw.capacityBytes !== null && raw.capacityBytes !== undefined && raw.capacityBytes !== "";
    const capacity = hasCapacity ? Number(raw.capacityBytes) : NaN;
    return [{
      type,
      key,
      name,
      manufacturer: cleanText(raw.manufacturer),
      model: cleanText(raw.model),
      serial: cleanText(raw.serialNumber, 160),
      version: cleanText(raw.version, 160),
      capacity: Number.isFinite(capacity) && capacity >= 0 ? Math.min(Math.round(capacity), Number.MAX_SAFE_INTEGER) : null,
      details: safeJson(raw.details),
      collectedAt
    }];
  });
}

export function normalizeSoftware(items: unknown[], collectedAt: string) {
  return items.slice(0, 3000).flatMap((raw: any) => {
    if (!raw || typeof raw !== "object") return [];
    const name = cleanText(raw.name, 300);
    if (!name) return [];
    const version = cleanText(raw.version, 120);
    const publisher = cleanText(raw.publisher, 200);
    const architecture = cleanText(raw.architecture, 40);
    const key = cleanText(raw.softwareKey, 500) || [name, version || "", publisher || "", architecture || ""].join("|");
    return [{
      key,
      name,
      version,
      publisher,
      installDate: cleanText(raw.installDate, 40),
      architecture,
      installLocation: cleanText(raw.installLocation, 500),
      source: cleanText(raw.source, 80),
      collectedAt
    }];
  });
}

export function hasUsableInventory(items: unknown[]) {
  return Array.isArray(items) && items.length > 0;
}
