import { NextResponse } from "next/server.js";
import { all, initDb } from "../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request: Request) {
  try {
    await initDb();
    const params = new URL(request.url).searchParams;
    const q = (params.get("q") || "").trim().slice(0, 160);
    const type = (params.get("type") || "").trim().slice(0, 48);
    const status = (params.get("status") || "").trim().slice(0, 32);
    const agent = params.get("agent");
    const limit = Math.max(1, Math.min(200, Math.floor(Number(params.get("limit") || 50) || 50)));
    const offset = Math.max(0, Math.min(1000000, Math.floor(Number(params.get("offset") || 0) || 0)));
    const where: string[] = [];
    const args: any[] = [];
    if (q) {
      where.push("(a.display_name LIKE ? ESCAPE '\\' OR a.asset_id LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM asset_identifiers ai WHERE ai.asset_id=a.asset_id AND (ai.identifier_value LIKE ? ESCAPE '\\' OR ai.normalized_value LIKE ? ESCAPE '\\')))");
      const term = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
      args.push(term, term, term, term);
    }
    if (type) { where.push("a.device_type=?"); args.push(type); }
    if (status) { where.push("a.lifecycle_status=?"); args.push(status); }
    if (agent === "yes") where.push("EXISTS (SELECT 1 FROM asset_agent_links al WHERE al.asset_id=a.asset_id)");
    if (agent === "no") where.push("NOT EXISTS (SELECT 1 FROM asset_agent_links al WHERE al.asset_id=a.asset_id)");
    const clause = where.length ? " WHERE " + where.join(" AND ") : "";
    const [items, count] = await Promise.all([
      all<any>(`SELECT a.asset_id,a.display_name,a.device_type,a.lifecycle_status,a.confidence,a.first_seen_at,a.last_seen_at,
        (SELECT group_concat(identifier_type || ':' || identifier_value,' | ') FROM asset_identifiers ai WHERE ai.asset_id=a.asset_id) AS identifiers,
        (SELECT group_concat(agent_id,', ') FROM asset_agent_links al WHERE al.asset_id=a.asset_id) AS agent_ids,
        EXISTS(SELECT 1 FROM asset_agent_links al WHERE al.asset_id=a.asset_id) AS has_agent
        FROM assets a${clause} ORDER BY a.last_seen_at DESC,a.display_name COLLATE NOCASE LIMIT ? OFFSET ?`, [...args, limit, offset]),
      all<any>("SELECT COUNT(*) AS total FROM assets a" + clause, args)
    ]);
    return NextResponse.json({ items, total: Number(count[0]?.total || 0), limit, offset }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("canonical asset list failed", error);
    return NextResponse.json({ error: "فهرست دارایی‌ها قابل دریافت نیست." }, { status: 500 });
  }
}
