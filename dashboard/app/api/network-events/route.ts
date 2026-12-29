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
  const requestedStatus = url.searchParams.get("status") || "all";
  const allowedStatuses = new Set(["New","Acknowledged","Resolved","Suppressed"]);
  const filter = requestedStatus === "open" ? "WHERE status<>'Resolved'"
    : allowedStatuses.has(requestedStatus) ? "WHERE status='" + requestedStatus + "'" : "";
  const events = await all<any>(
    `SELECT id,event_type,severity,title,description,agent_id,ip,created_at,acknowledged_at,status,occurrence_count,resolved_at,suppressed_until
     FROM network_events ${filter} ORDER BY created_at DESC,id DESC LIMIT ?`,
    [limit]
  );
  const counts = await all<any>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN status<>'Resolved' THEN 1 ELSE 0 END) AS open FROM network_events"
  );
  return json({ events, total: Number(counts[0]?.total || 0), open: Number(counts[0]?.open || 0) });
}

export async function POST(request: Request) {
  try {
    await initDb();
    const body = await request.json();
    const id = Number(body?.id);
    const action = String(body?.action || "");
    if (!Number.isSafeInteger(id) || id <= 0 || !["acknowledge","resolve","suppress","reopen"].includes(action)) {
      return json({ ok: false, error: "درخواست نامعتبر است." }, 400);
    }
    const existing = await all<any>("SELECT id,status FROM network_events WHERE id=? LIMIT 1", [id]);
    if (!existing.length) return json({ ok: false, error: "رخداد پیدا نشد." }, 404);
    const now = new Date().toISOString();
    if (action === "acknowledge") {
      await run("UPDATE network_events SET status='Acknowledged',acknowledged_at=COALESCE(acknowledged_at,?),updated_at=? WHERE id=?", [now,now,id]);
    } else if (action === "resolve") {
      await run("UPDATE network_events SET status='Resolved',resolved_at=?,updated_at=? WHERE id=?", [now,now,id]);
    } else if (action === "reopen") {
      await run("UPDATE network_events SET status='New',acknowledged_at=NULL,resolved_at=NULL,suppressed_until=NULL,updated_at=? WHERE id=?", [now,id]);
    } else {
      const minutes = Number(body?.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
        return json({ ok: false, error: "مدت Suppress باید بین ۱ تا ۱۰۰۸۰ دقیقه باشد." }, 400);
      }
      const until = new Date(Date.now() + minutes * 60 * 1000).toISOString();
      await run("UPDATE network_events SET status='Suppressed',suppressed_until=?,updated_at=? WHERE id=?", [until,now,id]);
    }
    return json({ ok: true, changed: true });
  } catch {
    return json({ ok: false, error: "ثبت وضعیت رخداد ناموفق بود." }, 500);
  }
}
