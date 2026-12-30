import {NextResponse} from "next/server";
import {all,initDb,transaction} from "../../../../lib/db";
import {recordAdminAudit} from "../../../../lib/admin-audit";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
const days=(key:string,fallback:number)=>Math.max(1,Math.min(3650,Math.floor(Number(process.env[key]||fallback)||fallback)));
export async function POST(request:Request){
 try{
  await initDb();
  const policy={telemetry:days("RETENTION_TELEMETRY_DAYS",7),heartbeats:days("RETENTION_HEARTBEATS_DAYS",30),probeResults:days("RETENTION_PROBE_RESULTS_DAYS",90),scanHistory:days("RETENTION_SCAN_HISTORY_DAYS",90),resolvedEvents:days("RETENTION_RESOLVED_EVENTS_DAYS",365),assetHistory:days("RETENTION_ASSET_HISTORY_DAYS",730),adminAudit:days("RETENTION_ADMIN_AUDIT_DAYS",365)};
  const cutoff=(n:number)=>new Date(Date.now()-n*86400000).toISOString();
  const t=cutoff(policy.telemetry),h=cutoff(policy.heartbeats),p=cutoff(policy.probeResults),s=cutoff(policy.scanHistory),e=cutoff(policy.resolvedEvents),a=cutoff(policy.assetHistory),u=cutoff(policy.adminAudit);
  const counts=await all<any>(`SELECT
   (SELECT COUNT(*) FROM telemetry_samples WHERE collected_at<?) AS telemetry,
   (SELECT COUNT(*) FROM heartbeats WHERE received_at<?) AS heartbeats,
   (SELECT COUNT(*) FROM monitoring_probe_results WHERE checked_at<?) AS probes,
   (SELECT COUNT(*) FROM network_scan_runs WHERE started_at<? AND status<>'running') AS scans,
   (SELECT COUNT(*) FROM network_events WHERE created_at<? AND status='Resolved') AS events,
   (SELECT COUNT(*) FROM hardware_change_history WHERE detected_at<?)+(SELECT COUNT(*) FROM software_change_history WHERE detected_at<?) AS assetHistory,
   (SELECT COUNT(*) FROM admin_audit_log WHERE created_at<?) AS adminAudit`,[t,h,p,s,e,a,a,u]);
  await transaction([
   {sql:"DELETE FROM telemetry_samples WHERE collected_at<?",params:[t]},
   {sql:"DELETE FROM heartbeats WHERE received_at<?",params:[h]},
   {sql:"DELETE FROM monitoring_probe_results WHERE checked_at<?",params:[p]},
   {sql:"DELETE FROM network_event_audit WHERE event_id IN (SELECT id FROM network_events WHERE created_at<? AND status='Resolved')",params:[e]},
   {sql:"DELETE FROM alert_rule_states WHERE event_id IN (SELECT id FROM network_events WHERE created_at<? AND status='Resolved')",params:[e]},
   {sql:"DELETE FROM network_events WHERE created_at<? AND status='Resolved'",params:[e]},
   {sql:"DELETE FROM network_scan_host_snapshots WHERE run_id IN (SELECT id FROM network_scan_runs WHERE started_at<? AND status<>'running')",params:[s]},
   {sql:"DELETE FROM network_scan_run_ranges WHERE run_id IN (SELECT id FROM network_scan_runs WHERE started_at<? AND status<>'running')",params:[s]},
   {sql:"DELETE FROM network_scan_runs WHERE started_at<? AND status<>'running'",params:[s]},
   {sql:"DELETE FROM hardware_change_history WHERE detected_at<?",params:[a]},
   {sql:"DELETE FROM software_change_history WHERE detected_at<?",params:[a]},
   {sql:"DELETE FROM admin_audit_log WHERE created_at<?",params:[u]}
  ]);
  await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||"system",action:"retention_cleanup_completed",resourceType:"retention_policy",details:{policy,deleted:counts[0]||{}},sourceIp:request.headers.get("x-real-ip")});
  return NextResponse.json({ok:true,policy,deleted:counts[0]||{}},{headers:{"Cache-Control":"no-store"}});
 }catch(error){console.error("retention cleanup failed",error);return NextResponse.json({ok:false,error:"پاک‌سازی تاریخچه ناموفق بود."},{status:500});}
}
