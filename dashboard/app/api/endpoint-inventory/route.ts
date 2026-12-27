import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { all, initDb, transaction } from "../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const cleanText = (value: unknown, max = 300): string | null => {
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

export function validAgentKey(supplied: string, storedHash: string) {
  if (!/^[a-f0-9]{48,128}$/i.test(supplied) || !/^[a-f0-9]{64}$/i.test(storedHash || "")) return false;
  const actual = crypto.createHash("sha256").update(supplied).digest();
  const expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export function normalizeHardware(items: unknown[], collectedAt: string) {
  const allowed = new Set(["system", "cpu", "baseboard", "bios", "memory", "disk", "partition", "gpu", "network", "monitor", "battery", "tpm", "os"]);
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

export async function POST(req: Request) {
  try {
    const length = Number(req.headers.get("content-length") || 0);
    if (length > 5 * 1024 * 1024) return NextResponse.json({ error: "payload too large" }, { status: 413 });

    await initDb();
    const body = await req.json();
    const agentId = cleanText(body?.agentId, 100);
    const type = body?.inventoryType === "hardware" || body?.inventoryType === "software" ? body.inventoryType : null;
    const items = Array.isArray(body?.items) ? body.items : null;
    if (!agentId || !type || !items) return NextResponse.json({ error: "agentId, inventoryType and items are required" }, { status: 400 });
    if ((type === "hardware" && items.length > 500) || (type === "software" && items.length > 3000)) {
      return NextResponse.json({ error: "too many inventory items" }, { status: 413 });
    }

    const suppliedKey = req.headers.get("x-agent-key") || "";
    const clients = await all<any>("SELECT api_key_hash FROM clients WHERE agent_id=? LIMIT 1", [agentId]);
    if (!clients.length || !validAgentKey(suppliedKey, String(clients[0].api_key_hash || ""))) {
      return NextResponse.json({ error: "invalid agent credentials" }, { status: 401 });
    }

    const parsedDate = body.collectedAt ? new Date(String(body.collectedAt)) : new Date();
    const collectedAt = Number.isNaN(parsedDate.getTime()) ? new Date().toISOString() : parsedDate.toISOString();
    const normalized = type === "hardware"
      ? normalizeHardware(items, collectedAt)
      : normalizeSoftware(items, collectedAt);

    const statements: Array<{ sql: string; params: any[] }> = type === "hardware"
      ? [
          { sql: "DELETE FROM hardware_inventory WHERE agent_id=?", params: [agentId] },
          ...normalized.map((item: any) => ({
            sql: "INSERT INTO hardware_inventory(agent_id,component_type,component_key,name,manufacturer,model,serial_number,version,capacity_bytes,details_json,collected_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            params: [agentId,item.type,item.key,item.name,item.manufacturer,item.model,item.serial,item.version,item.capacity,item.details,collectedAt,collectedAt]
          }))
        ]
      : [
          { sql: "DELETE FROM software_inventory WHERE agent_id=?", params: [agentId] },
          ...normalized.map((item: any) => ({
            sql: "INSERT INTO software_inventory(agent_id,software_key,name,version,publisher,install_date,architecture,install_location,source,collected_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            params: [agentId,item.key,item.name,item.version,item.publisher,item.installDate,item.architecture,item.installLocation,item.source,collectedAt,collectedAt]
          }))
        ];

    statements.push({
      sql: "INSERT INTO endpoint_inventory_syncs(agent_id,inventory_type,collected_at,item_count) VALUES(?,?,?,?) ON CONFLICT(agent_id,inventory_type) DO UPDATE SET collected_at=excluded.collected_at,item_count=excluded.item_count",
      params: [agentId,type,collectedAt,normalized.length]
    });
    await transaction(statements);

    return NextResponse.json({ ok: true, inventoryType: type, itemCount: normalized.length, collectedAt });
  } catch (error) {
    console.error("endpoint inventory ingest failed", error);
    return NextResponse.json({ error: "endpoint inventory ingest failed" }, { status: 500 });
  }
}
