import { NextResponse } from "next/server";
import { all, initDb } from "../../../lib/db";
import { transitionNetworkEvent, type NetworkEventAction } from "../../../lib/network-event-actions";
import { recordAdminAudit } from "../../../lib/admin-audit";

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
  const query = String(url.searchParams.get("q") || "").replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,120);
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
    `SELECT id,event_type,severity,title,description,agent_id,ip,(SELECT al.asset_id FROM asset_agent_links al WHERE al.agent_id=network_events.agent_id LIMIT 1) AS asset_id,created_at,acknowledged_at,status,occurrence_count,resolved_at,suppressed_until,updated_at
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
    const body = await request.json();
    const action = String(body?.action || "");
    const result = await transitionNetworkEvent({
      id:Number(body?.id),
      action:action as NetworkEventAction,
      actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",
      minutes:body?.minutes
    });
    if(!result.ok)return json({ok:false,error:result.error},result.status);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"network_event_"+action,resourceType:"network_event",resourceId:String(body?.id||""),details:{newStatus:result.newStatus},sourceIp:request.headers.get("x-real-ip")});

    return json({ok:true,changed:true,status:result.newStatus});
  } catch {
    return json({ ok: false, error: "ثبت وضعیت رخداد ناموفق بود." }, 500);
  }
}
