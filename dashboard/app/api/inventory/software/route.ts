import { NextResponse } from "next/server";
import { all } from "../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = String(url.searchParams.get("q") || "").trim().slice(0, 120);
  const publisher = String(url.searchParams.get("publisher") || "").trim().slice(0, 120);
  const architecture = String(url.searchParams.get("architecture") || "").trim().slice(0, 40);
  const page = Math.max(1, Math.min(100000, Math.floor(Number(url.searchParams.get("page") || 1) || 1)));
  const pageSize = Math.max(10, Math.min(200, Math.floor(Number(url.searchParams.get("pageSize") || 50) || 50)));
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    where.push("(s.name LIKE ? OR s.version LIKE ? OR s.publisher LIKE ? OR c.hostname LIKE ? OR c.ip LIKE ?)");
    const pattern = "%" + q + "%";
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  if (publisher) { where.push("s.publisher LIKE ?"); params.push("%" + publisher + "%"); }
  if (architecture) { where.push("s.architecture=?"); params.push(architecture); }
  const clause = where.length ? "WHERE " + where.join(" AND ") : "";
  const counts = await all<{ total: number }>(
    `SELECT COUNT(*) AS total FROM software_inventory s LEFT JOIN clients c ON c.agent_id=s.agent_id ${clause}`,
    params
  );
  const items = await all<any>(
    `SELECT s.id,s.agent_id,s.name,s.version,s.publisher,s.install_date,s.architecture,s.install_location,s.source,s.updated_at,
      c.hostname,c.ip,c.username,c.last_seen
     FROM software_inventory s LEFT JOIN clients c ON c.agent_id=s.agent_id
     ${clause} ORDER BY lower(s.name),s.version,s.agent_id LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  return NextResponse.json({ items, total: Number(counts[0]?.total || 0), page, pageSize }, {
    headers: { "Cache-Control": "no-store" }
  });
}
