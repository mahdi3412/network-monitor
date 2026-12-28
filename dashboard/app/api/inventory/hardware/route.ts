import { NextResponse } from "next/server";
import { all } from "../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const allowedTypes = new Set([
  "system","cpu","baseboard","bios","memory","disk","partition","gpu","network",
  "monitor","battery","tpm","printer","keyboard","mouse","os"
]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = String(url.searchParams.get("q") || "").trim().slice(0, 120);
  const requestedTypes = String(url.searchParams.get("types") || "").split(",").map((item) => item.trim()).filter((item) => allowedTypes.has(item));
  const page = Math.max(1, Math.min(100000, Math.floor(Number(url.searchParams.get("page") || 1) || 1)));
  const pageSize = Math.max(10, Math.min(200, Math.floor(Number(url.searchParams.get("pageSize") || 50) || 50)));
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push("(h.name LIKE ? OR h.manufacturer LIKE ? OR h.model LIKE ? OR h.serial_number LIKE ? OR c.hostname LIKE ? OR c.ip LIKE ?)");
    const pattern = "%" + q + "%";
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }
  if (requestedTypes.length) {
    where.push("h.component_type IN (" + requestedTypes.map(() => "?").join(",") + ")");
    params.push(...requestedTypes);
  }
  const clause = where.length ? "WHERE " + where.join(" AND ") : "";
  const counts = await all<{ total: number }>(
    `SELECT COUNT(*) AS total FROM hardware_inventory h LEFT JOIN clients c ON c.agent_id=h.agent_id ${clause}`,
    params
  );
  const items = await all<any>(
    `SELECT h.id,h.agent_id,h.component_type,h.component_key,h.name,h.manufacturer,h.model,h.serial_number,h.version,h.capacity_bytes,h.details_json,h.updated_at,
      c.hostname,c.ip,c.username,c.last_seen
     FROM hardware_inventory h LEFT JOIN clients c ON c.agent_id=h.agent_id
     ${clause} ORDER BY h.component_type,lower(COALESCE(h.name,'')),h.agent_id LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  return NextResponse.json({ items, total: Number(counts[0]?.total || 0), page, pageSize }, {
    headers: { "Cache-Control": "no-store" }
  });
}
