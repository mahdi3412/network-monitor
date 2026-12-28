import { NextResponse } from "next/server";
import { all, initDb, run } from "../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  await initDb();
  const url = new URL(request.url);
  const limit = Math.max(1, Math.min(200, Math.floor(Number(url.searchParams.get("limit") || 100) || 100)));
  const filter = url.searchParams.get("status") === "open" ? "WHERE acknowledged_at IS NULL" : "";
  const events = await all<any>(
    `SELECT id,event_type,severity,title,description,agent_id,ip,created_at,acknowledged_at
     FROM network_events ${filter} ORDER BY created_at DESC,id DESC LIMIT ?`,
    [limit]
  );
  const counts = await all<any>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN acknowledged_at IS NULL THEN 1 ELSE 0 END) AS open FROM network_events"
  );
  return json({ events, total: Number(counts[0]?.total || 0), open: Number(counts[0]?.open || 0) });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const id = Number(body?.id);
    const action = String(body?.action || "");
    if (!Number.isSafeInteger(id) || id <= 0 || action !== "acknowledge") {
      return json({ ok: false, error: "درخواست نامعتبر است." }, 400);
    }
    const existing = await all<{ acknowledged_at: string | null }>(
      "SELECT acknowledged_at FROM network_events WHERE id=? LIMIT 1",
      [id]
    );
    if (!existing.length) return json({ ok: false, error: "رخداد پیدا نشد." }, 404);
    if (existing[0].acknowledged_at) return json({ ok: true, changed: false });
    await run(
      "UPDATE network_events SET acknowledged_at=? WHERE id=? AND acknowledged_at IS NULL",
      [new Date().toISOString(), id]
    );
    return json({ ok: true, changed: true });
  } catch {
    return json({ ok: false, error: "ثبت وضعیت رخداد ناموفق بود." }, 500);
  }
}
