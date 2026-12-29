import { NextResponse } from "next/server";
import { all, initDb, transaction } from "../../../lib/db";
import { cleanText, diffHardwareInventory, diffSoftwareInventory, hasUsableInventory, normalizeCollectedAt, normalizeHardware, normalizeSoftware, validAgentKey } from "../../../lib/endpoint-inventory";
import { isOutdatedVersion, softwareCatalogKey } from "../../../lib/software-version";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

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

    const collectedAt = normalizeCollectedAt(body.collectedAt);
    const normalized = type === "hardware"
      ? normalizeHardware(items, collectedAt)
      : normalizeSoftware(items, collectedAt);

    // Never replace a known-good inventory snapshot with an empty/fully-invalid collection.
    if (!hasUsableInventory(normalized)) {
      return NextResponse.json({ error: "empty inventory snapshot rejected; existing inventory was preserved" }, { status: 422 });
    }

    const previousInventory = type === "hardware"
      ? await all<any>("SELECT component_type,component_key,name,manufacturer,model,serial_number,version,capacity_bytes,details_json FROM hardware_inventory WHERE agent_id=?", [agentId])
      : await all<any>("SELECT name,version,publisher,architecture,install_location AS installLocation,source FROM software_inventory WHERE agent_id=?", [agentId]);
    const changes = type === "hardware"
      ? diffHardwareInventory(previousInventory, normalized)
      : diffSoftwareInventory(previousInventory, normalized);

    const catalogRows = type === "software"
      ? await all<any>("SELECT name_key,publisher_key,latest_version FROM software_version_catalog")
      : [];
    const latestVersions = new Map<string,string>(catalogRows.map((row:any) => [
      softwareCatalogKey(row.name_key,row.publisher_key), String(row.latest_version)
    ]));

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
          ...normalized.map((item: any) => {
            const latestVersion = latestVersions.get(softwareCatalogKey(item.name,item.publisher)) || null;
            const comparison = latestVersion ? isOutdatedVersion(item.version,latestVersion) : null;
            const outdated = comparison === null ? -1 : comparison ? 1 : 0;
            return {
              sql: "INSERT INTO software_inventory(agent_id,software_key,name,version,publisher,install_date,architecture,install_location,source,latest_version,is_outdated,collected_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
              params: [agentId,item.key,item.name,item.version,item.publisher,item.installDate,item.architecture,item.installLocation,item.source,latestVersion,outdated,collectedAt,collectedAt]
            };
          })
        ];

    if (type === "hardware") {
      for (const change of changes) statements.push({
        sql: "INSERT INTO hardware_change_history(agent_id,component_type,component_key,change_type,old_value_json,new_value_json,detected_at) VALUES(?,?,?,?,?,?,?)",
        params: [agentId,change.type,change.key,change.changeType,change.oldValue?JSON.stringify(change.oldValue):null,change.newValue?JSON.stringify(change.newValue):null,collectedAt]
      });
    } else {
      for (const change of changes) statements.push({
        sql: "INSERT INTO software_change_history(agent_id,software_identity,change_type,software_name,old_version,new_version,old_value_json,new_value_json,detected_at) VALUES(?,?,?,?,?,?,?,?,?)",
        params: [agentId,change.key,change.changeType,change.name,change.oldVersion,change.newVersion,change.oldValue?JSON.stringify(change.oldValue):null,change.newValue?JSON.stringify(change.newValue):null,collectedAt]
      });
    }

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
