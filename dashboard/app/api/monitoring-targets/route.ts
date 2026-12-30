import net from "node:net";
import {NextResponse} from "next/server";
import {all,initDb,run,runWithId} from "../../../lib/db";
import {recordAdminAudit} from "../../../lib/admin-audit";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
const clean=(v:unknown,max=255)=>String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);
function validHost(host:string){return net.isIP(host)>0||/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(host);}
function validate(body:any){
 const name=clean(body?.name,120),kind=clean(body?.kind,12),host=clean(body?.host,255);
 const port=body?.port==null||body.port===""?null:Number(body.port);
 const queryName=clean(body?.queryName||"example.com",253);
 const interval=Number(body?.intervalSeconds??60),timeout=Number(body?.timeoutMs??3000);
 if(!name||!["tcp","icmp","dns"].includes(kind)||!validHost(host))return null;
 if(kind==="tcp"&&(port===null||!Number.isInteger(port)||port<1||port>65535))return null;
 if(kind==="dns"&&net.isIP(host)===0)return null;
 if(kind==="dns"&&!validHost(queryName))return null;
 if(!Number.isInteger(interval)||interval<30||interval>86400||!Number.isInteger(timeout)||timeout<500||timeout>3000)return null;
 return {name,kind,host,port,queryName,interval,timeout,enabled:body?.enabled===false?0:1};
}
export async function GET(){
 await initDb();
 const targets=await all("SELECT t.id,t.name,t.kind,t.host,t.port,t.query_name,t.interval_seconds,t.timeout_ms,t.enabled,t.created_at,t.updated_at,r.checked_at,r.success,r.latency_ms,r.packet_loss_percent,r.error_message FROM monitoring_targets t LEFT JOIN monitoring_probe_results r ON r.id=(SELECT id FROM monitoring_probe_results WHERE target_id=t.id ORDER BY checked_at DESC LIMIT 1) ORDER BY t.id");
 return NextResponse.json({targets},{headers:{"Cache-Control":"no-store"}});
}
export async function POST(request:Request){
 try{
  await initDb();const body=await request.json(),v=validate(body);
  if(!v)return NextResponse.json({error:"تنظیم Probe نامعتبر است."},{status:400});
  const current=await all<any>("SELECT COUNT(*) AS count FROM monitoring_targets WHERE enabled=1");
  if(Number(current[0]?.count||0)>=20)return NextResponse.json({error:"حداکثر ۲۰ هدف پایش هم‌زمان مجاز است."},{status:409});
  const now=new Date().toISOString();
  const id=await runWithId("INSERT INTO monitoring_targets(name,kind,host,port,query_name,interval_seconds,timeout_ms,enabled,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
   [v.name,v.kind,v.host,v.port,v.kind==="dns"?v.queryName:null,v.interval,v.timeout,v.enabled,now,now]);
  await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"monitoring_target_create",resourceType:"monitoring_target",resourceId:String(id),details:{name:v.name,kind:v.kind,host:v.host,port:v.port,enabled:Boolean(v.enabled)}});
  return NextResponse.json({ok:true,id},{status:201});
 }catch{return NextResponse.json({error:"ذخیره Probe ناموفق بود."},{status:500});}
}
export async function PATCH(request:Request){
 try{
  await initDb();const body=await request.json(),id=Number(body?.id),v=validate(body);
  if(!Number.isSafeInteger(id)||id<=0||!v)return NextResponse.json({error:"تنظیم Probe نامعتبر است."},{status:400});
  const rows=await all<any>("SELECT id FROM monitoring_targets WHERE id=?",[id]);
  if(!rows.length)return NextResponse.json({error:"Probe پیدا نشد."},{status:404});
  if(v.enabled){const count=await all<any>("SELECT COUNT(*) AS count FROM monitoring_targets WHERE enabled=1 AND id<>?",[id]);if(Number(count[0]?.count||0)>=20)return NextResponse.json({error:"حداکثر ۲۰ هدف پایش هم‌زمان مجاز است."},{status:409});}
  await run("UPDATE monitoring_targets SET name=?,kind=?,host=?,port=?,query_name=?,interval_seconds=?,timeout_ms=?,enabled=?,updated_at=? WHERE id=?",
   [v.name,v.kind,v.host,v.port,v.kind==="dns"?v.queryName:null,v.interval,v.timeout,v.enabled,new Date().toISOString(),id]);
  await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"monitoring_target_update",resourceType:"monitoring_target",resourceId:String(id),details:{name:v.name,kind:v.kind,host:v.host,port:v.port,enabled:Boolean(v.enabled)}});
  return NextResponse.json({ok:true});
 }catch{return NextResponse.json({error:"به‌روزرسانی Probe ناموفق بود."},{status:500});}
}
export async function DELETE(request:Request){
 try{
  await initDb();const id=Number(new URL(request.url).searchParams.get("id"));
  if(!Number.isSafeInteger(id)||id<=0)return NextResponse.json({error:"شناسه نامعتبر است."},{status:400});
  const now=new Date().toISOString();
  const target=await all<any>("SELECT name,kind,host,port FROM monitoring_targets WHERE id=?",[id]);
  await run("UPDATE monitoring_targets SET enabled=0,updated_at=? WHERE id=?",[now,id]);
  await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"admin",action:"monitoring_target_disable",resourceType:"monitoring_target",resourceId:String(id),details:{name:target[0]?.name||null,kind:target[0]?.kind||null,host:target[0]?.host||null,port:target[0]?.port||null}});
  const active=await all<any>("SELECT id,status FROM network_events WHERE dedupe_key=? AND status<>'Resolved'",["probe:"+id]);
  for(const event of active){
    await run("UPDATE network_events SET status='Resolved',resolved_at=?,updated_at=? WHERE id=?",[now,now,event.id]);
    await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[event.id,"target_disabled",event.status,"Resolved",process.env.ADMIN_USERNAME||"admin",now]);
  }
  return NextResponse.json({ok:true});
 }catch{return NextResponse.json({error:"غیرفعال‌سازی Probe ناموفق بود."},{status:500});}
}
