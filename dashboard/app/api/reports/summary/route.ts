import { NextResponse } from "next/server.js";
import { all, initDb } from "../../../../lib/db";
import { statusCutoffs } from "../../../../lib/heartbeat-config";
import { buildUnmanagedQuery } from "../../../../lib/unmanaged-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});

export async function GET(request:Request){
 try{
  await initDb();
  const params=new URL(request.url).searchParams;
  const daysRaw=Number(params.get("days")||30);
  const days=[7,30,90].includes(daysRaw)?daysRaw:30;
  const now=Date.now();
  const since=new Date(now-days*86400000).toISOString();
  const onlineCutoff=statusCutoffs(now).online;
  const [deviceTypes,osRows,manufacturers,popularSoftware,outdatedSoftware,clients,events,changes,probe,scanTrend,scanWeekly,scanMonthly,unmanagedCount,healthRows,healthWeekly,healthMonthly,telemetryHealth]=await Promise.all([
   all<any>(`SELECT COALESCE(NULLIF(trim(device_type),''),'unknown') AS name,COUNT(DISTINCT COALESCE(identity_key,ip)) AS value FROM network_hosts GROUP BY COALESCE(NULLIF(trim(device_type),''),'unknown') ORDER BY value DESC LIMIT 30`),
   all<any>(`SELECT COALESCE(NULLIF(trim(os_version),''),NULLIF(trim(os),''),'Unknown') AS name,COUNT(*) AS value FROM clients GROUP BY COALESCE(NULLIF(trim(os_version),''),NULLIF(trim(os),''),'Unknown') ORDER BY value DESC LIMIT 30`),
   all<any>(`SELECT COALESCE(NULLIF(trim(manufacturer),''),'Unknown') AS name,COALESCE(NULLIF(trim(model),''),'') AS model,COUNT(*) AS value FROM hardware_inventory WHERE component_type IN ('system','computer','baseboard') GROUP BY name,model ORDER BY value DESC LIMIT 30`),
   all<any>(`SELECT name,COUNT(DISTINCT agent_id) AS endpoints,COUNT(*) AS installs FROM software_inventory GROUP BY lower(name) ORDER BY endpoints DESC,installs DESC LIMIT 15`),
   all<any>(`SELECT name,version,latest_version,COUNT(DISTINCT agent_id) AS endpoints FROM software_inventory WHERE is_outdated=1 GROUP BY lower(name),version,latest_version ORDER BY endpoints DESC LIMIT 20`),
   all<any>(`SELECT COUNT(*) AS total,SUM(CASE WHEN last_seen>=? THEN 1 ELSE 0 END) AS online,COUNT(DISTINCT os_version) AS os_families FROM clients`,[onlineCutoff]),
   all<any>(`SELECT COUNT(*) AS total,SUM(CASE WHEN status<>'Resolved' THEN 1 ELSE 0 END) AS open,SUM(CASE WHEN severity='critical' AND status<>'Resolved' THEN 1 ELSE 0 END) AS critical FROM network_events WHERE created_at>=?`,[since]),
   all<any>(`SELECT (SELECT COUNT(*) FROM hardware_change_history WHERE detected_at>=?)+(SELECT COUNT(*) FROM software_change_history WHERE detected_at>=?) AS total`,[since,since]),
   all<any>(`SELECT COUNT(*) AS checks,SUM(CASE WHEN success=1 THEN 1 ELSE 0 END) AS successful,AVG(CASE WHEN success=1 THEN latency_ms END) AS avg_latency FROM monitoring_probe_results WHERE checked_at>=?`,[since]),
   all<any>(`SELECT substr(started_at,1,10) AS day,COUNT(*) AS scans,SUM(discovered_hosts) AS discovered,SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) AS successful FROM network_scan_runs WHERE started_at>=? GROUP BY substr(started_at,1,10) ORDER BY day`,[since]),
   all<any>(`SELECT strftime('%Y-W%W',started_at) AS day,COUNT(*) AS scans,SUM(discovered_hosts) AS discovered,SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) AS successful FROM network_scan_runs WHERE started_at>=? GROUP BY strftime('%Y-W%W',started_at) ORDER BY day`,[since]),
   all<any>(`SELECT substr(started_at,1,7) AS day,COUNT(*) AS scans,SUM(discovered_hosts) AS discovered,SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) AS successful FROM network_scan_runs WHERE started_at>=? GROUP BY substr(started_at,1,7) ORDER BY day`,[since]),
   (async()=>{const q=buildUnmanagedQuery(new URL(request.url).searchParams,now);const rows=await all<any>(q.countSql,q.countArgs as any[]);return Number(rows[0]?.n||0);})(),
   all<any>(`SELECT substr(checked_at,1,10) AS day,COUNT(*) AS checks,SUM(CASE WHEN success=1 THEN 1 ELSE 0 END) AS successful FROM monitoring_probe_results WHERE checked_at>=? GROUP BY substr(checked_at,1,10) ORDER BY day`,[since]),
   all<any>(`SELECT strftime('%Y-W%W',checked_at) AS day,COUNT(*) AS checks,SUM(CASE WHEN success=1 THEN 1 ELSE 0 END) AS successful FROM monitoring_probe_results WHERE checked_at>=? GROUP BY strftime('%Y-W%W',checked_at) ORDER BY day`,[since]),
   all<any>(`SELECT substr(checked_at,1,7) AS day,COUNT(*) AS checks,SUM(CASE WHEN success=1 THEN 1 ELSE 0 END) AS successful FROM monitoring_probe_results WHERE checked_at>=? GROUP BY substr(checked_at,1,7) ORDER BY day`,[since]),
   all<any>(`WITH latest AS (SELECT t.* FROM telemetry_samples t WHERE t.collected_at=(SELECT MAX(t2.collected_at) FROM telemetry_samples t2 WHERE t2.agent_id=t.agent_id)) SELECT COUNT(*) AS sampled_agents,AVG(cpu_percent) AS avg_cpu,SUM(CASE WHEN cpu_percent>=90 THEN 1 ELSE 0 END) AS high_cpu,SUM(CASE WHEN disk_total_bytes>0 AND disk_free_bytes*100.0/disk_total_bytes<10 THEN 1 ELSE 0 END) AS low_disk,SUM(CASE WHEN lower(COALESCE(disk_health,'')) NOT IN ('healthy','ok','good','unknown','unsupported','') THEN 1 ELSE 0 END) AS disk_warning FROM latest`)
  ]);
  const c=clients[0]||{},e=events[0]||{},p=probe[0]||{};
  const total=Number(c.total||0),online=Number(c.online||0);
  return json({
   generatedAt:new Date(now).toISOString(),periodDays:days,
   summary:{totalDevices:total,onlineDevices:online,offlineDevices:Math.max(0,total-online),unmanagedDevices:unmanagedCount,openEvents:Number(e.open||0),criticalEvents:Number(e.critical||0),assetChanges:Number(changes[0]?.total||0),serviceChecks:Number(p.checks||0),serviceAvailabilityPercent:Number(p.checks||0)?Number((Number(p.successful||0)/Number(p.checks)*100).toFixed(2)):null,averageLatencyMs:p.avg_latency===null?null:Number(p.avg_latency),sampledAgents:Number(telemetryHealth[0]?.sampled_agents||0),averageCpuPercent:telemetryHealth[0]?.avg_cpu===null?null:Number(telemetryHealth[0]?.avg_cpu),highCpuAgents:Number(telemetryHealth[0]?.high_cpu||0),lowDiskAgents:Number(telemetryHealth[0]?.low_disk||0),diskWarningAgents:Number(telemetryHealth[0]?.disk_warning||0)},
   deviceTypes,operatingSystems:osRows,hardwareModels:manufacturers,popularSoftware,outdatedSoftware,
   trends:{scans:{daily:scanTrend,weekly:scanWeekly,monthly:scanMonthly},serviceAvailability:{daily:healthRows,weekly:healthWeekly,monthly:healthMonthly}}
  });
 }catch(error){console.error("management report failed",error);return json({error:"گزارش مدیریتی قابل تهیه نیست."},500);}
}
