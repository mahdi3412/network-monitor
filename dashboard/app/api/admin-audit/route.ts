import { NextResponse } from "next/server";
import { all,initDb } from "../../../lib/db";
import { recordAdminAudit } from "../../../lib/admin-audit";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export async function GET(request:Request){
 try{
  await initDb();
  const p=new URL(request.url).searchParams;
  const auditActor=request.headers.get("x-network-monitor-user")||"admin";
  await recordAdminAudit({actor:auditActor,action:"admin_audit_view",resourceType:"admin_audit",details:{actorFilter:(p.get("actor")||"").slice(0,128),actionFilter:(p.get("action")||"").slice(0,120),since:(p.get("since")||"").slice(0,10)}});
  const limit=Math.max(1,Math.min(200,Math.floor(Number(p.get("limit")||100)||100)));
  const actor=(p.get("actor")||"").trim().slice(0,128);
  const action=(p.get("action")||"").trim().slice(0,120);
  const since=(p.get("since")||"").match(/^\d{4}-\d{2}-\d{2}$/)?.[0]||"";
  const where:string[]=[],args:any[]=[];
  if(actor){where.push("actor=?");args.push(actor);}
  if(action){where.push("action=?");args.push(action);}
  if(since){where.push("created_at>=?");args.push(since+"T00:00:00.000Z");}
  const rows=await all<any>("SELECT id,actor,action,resource_type,resource_id,details_json,source_ip,created_at FROM admin_audit_log "+(where.length?"WHERE "+where.join(" AND "):"")+" ORDER BY id DESC LIMIT ?",[...args,limit]);
  return NextResponse.json({items:rows,limit},{headers:{"Cache-Control":"no-store"}});
 }catch(error){console.error("admin audit read failed",error);return NextResponse.json({error:"گزارش عملیات مدیریتی قابل دریافت نیست."},{status:500});}
}
