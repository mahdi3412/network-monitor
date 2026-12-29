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
  const query = String(url.searchParams.get("q") || "").replace(/[\\u0000-\\u001f\\u007f]/g," ").trim().slice(0,120);
  const allowedStatuses = new Set(["New","Acknowledged","Resolved","Suppressed"]);
  const filters:string[]=[];
  const params:any[]=[];
  if(requestedStatus==="open")filters.push("status<>'Resolved'");
  else if(allowedStatuses.has(requestedStatus)){filters.push("status=?");params.push(requestedStatus);}
  if(query){
    filters.push("(instr(lower(COALESCE(title,'')),lower(?))>0 OR instr(lower(COALESCE(description,'')),lower(?))>0 OR instr(lower(COALESCE(agent_id,'')),lower(?))>0 OR instr(lower(COALESCE(ip,'')),lower(?))>0 OR instr(lower(COALESCE(event_type,'')),lower(?))>0)");
    params.push(query,query,query,query,query);
  }
  const filter=filters.length?"WHERE "+filters.join(" AND "):"";
  const events = await all<any>(
    `SELECT id,event_type,severity,title,description,agent_id,ip,created_at,acknowledged_at,status,occurrence_count,resolved_at,suppressed_until,updated_at
     FROM network_events ${filter} ORDER BY created_at DESC,id DESC LIMIT ?`,
    [...params,limit]
  );
  const ids = events.map((event:any)=>Number(event.id));
  const auditRows = ids.length ? await all<any>(
    "SELECT id,event_id,action,previous_status,new_status,actor,details_json,created_at FROM network_event_audit WHERE event_id IN ("+ids.map(()=>"?").join(",")+") ORDER BY created_at DESC,id DESC",
    ids
  ) : [];
  const auditByEvent = new Map<number,any[]>();
  for(const row of auditRows){const key=Number(row.event_id);const list=auditByEvent.get(key)||[];list.push(row);auditByEvent.set(key,list);}
  const counts = await all<any>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN status<>'Resolved' THEN 1 ELSE 0 END) AS open FROM network_events"
  );
  return json({ events:events.map((event:any)=>({...event,audit:auditByEvent.get(Number(event.id))||[]})), query, total: Number(counts[0]?.total || 0), open: Number(counts[0]?.open || 0) });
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
    let newStatus = String(existing[0].status || "New");
    let details: Record<string,unknown> = {};
    if (action === "acknowledge") {
      newStatus = "Acknowledged";
      await run("UPDATE network_events SET status='Acknowledged',acknowledged_at=COALESCE(acknowledged_at,?),updated_at=? WHERE id=?", [now,now,id]);
    } else if (action === "resolve") {
      newStatus = "Resolved";
      await run("UPDATE network_events SET status='Resolved',resolved_at=?,updated_at=? WHERE id=?", [now,now,id]);
    } else if (action === "reopen") {
      newStatus = "New";
      await run("UPDATE network_events SET status='New',acknowledged_at=NULL,resolved_at=NULL,suppressed_until=NULL,updated_at=? WHERE id=?", [now,id]);
    } else {
      const minutes = Number(body?.minutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
        return json({ ok: false, error: "مدت Suppress باید بین ۱ تا ۱۰۰۸۰ دقیقه باشد." }, 400);
      }
      const until = new Date(Date.now() + minutes * 60 * 1000).toISOString();
      newStatus = "Suppressed";
      details = { minutes, until };
      await run("UPDATE network_events SET status='Suppressed',suppressed_until=?,updated_at=? WHERE id=?", [until,now,id]);
    }
    await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,details_json,created_at) VALUES(?,?,?,?,?,?,?)",
      [id,action,String(existing[0].status||"New"),newStatus,process.env.ADMIN_USERNAME||"admin",Object.keys(details).length?JSON.stringify(details):null,now]);
    return json({ ok: true, changed: true });
  } catch {
    return json({ ok: false, error: "ثبت وضعیت رخداد ناموفق بود." }, 500);
  }
}
