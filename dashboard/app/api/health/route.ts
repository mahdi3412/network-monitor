import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { all, initDb } from "../../../lib/db";
import { heartbeatIntervalSeconds, statusCutoffs } from "../../../lib/heartbeat-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const isTrue = (value: string | undefined) => ["1", "true", "yes", "on"].includes(String(value || "").toLowerCase());

let previousCpu:{idle:number;total:number}|null=null;
function serverResources(dataDir:string){
 const cpus=os.cpus();
 const idle=cpus.reduce((sum,cpu)=>sum+cpu.times.idle,0);
 const total=cpus.reduce((sum,cpu)=>sum+cpu.times.user+cpu.times.nice+cpu.times.sys+cpu.times.idle+cpu.times.irq,0);
 let cpuPercent:number|null=null;
 if(previousCpu){const idleDelta=idle-previousCpu.idle,totalDelta=total-previousCpu.total;if(totalDelta>0)cpuPercent=Number(Math.max(0,Math.min(100,(1-idleDelta/totalDelta)*100)).toFixed(1));}
 previousCpu={idle,total};
 const memoryTotal=os.totalmem(),memoryFree=os.freemem();
 let disk:{totalBytes:number;freeBytes:number;freePercent:number}|null=null;
 try{const stats=fs.statfsSync(dataDir);const totalBytes=Number(stats.blocks)*Number(stats.bsize),freeBytes=Number(stats.bavail)*Number(stats.bsize);disk={totalBytes,freeBytes,freePercent:totalBytes?Number((freeBytes/totalBytes*100).toFixed(1)):0};}catch{}
 const processMemory=process.memoryUsage();
 return {cpuPercent,loadAverage:os.loadavg(),memory:{totalBytes:memoryTotal,freeBytes:memoryFree,usedPercent:Number(((memoryTotal-memoryFree)/memoryTotal*100).toFixed(1))},process:{rssBytes:processMemory.rss,heapUsedBytes:processMemory.heapUsed,heapTotalBytes:processMemory.heapTotal},disk};
}


function fileSize(file: string) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

// وضعیت سلامت سرور برای پایش (مثلاً با Uptime Kuma یا اسکریپت): 200 = سالم، 503 = خطای دیتابیس
export async function GET() {
  try {
    await initDb();
    const now = Date.now();
    const cutoffs = statusCutoffs(now);
    const warnings: string[] = [];

    const clients = (
      await all<any>(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN last_seen>=? THEN 1 ELSE 0 END) AS online, MAX(last_seen) AS last_heartbeat FROM clients",
        [cutoffs.online]
      )
    )[0];
    const total = Number(clients?.total || 0);
    const lastHeartbeat: string | null = clients?.last_heartbeat || null;

    if (total > 0 && lastHeartbeat && lastHeartbeat < cutoffs.online) {
      warnings.push("هیچ heartbeat اخیری دریافت نشده است");
    }

    const scan = (
      await all<any>(
        "SELECT started_at,finished_at,status,discovered_hosts,error FROM network_scan_runs ORDER BY id DESC LIMIT 1"
      )
    )[0];
    if (scan?.status === "error") warnings.push("آخرین اسکن شبکه با خطا تمام شد");

    const adEnabled = isTrue(process.env.AD_ENABLED);
    const ad = (await all<any>("SELECT COUNT(*) AS n, MAX(last_sync) AS last_sync FROM directory_users"))[0];
    if (adEnabled) {
      const syncMinutes = Math.max(10, Number(process.env.AD_SYNC_INTERVAL_MINUTES || 60));
      const staleBefore = new Date(now - syncMinutes * 3 * 60 * 1000).toISOString();
      if (!ad?.last_sync) warnings.push("همگام‌سازی کاربران AD هنوز انجام نشده است");
      else if (ad.last_sync < staleBefore) warnings.push("همگام‌سازی کاربران AD قدیمی است");
    }

    // Inventory freshness is monitored independently from heartbeat connectivity.
    // Hardware is collected every 6h (12h tolerance); software every 24h (48h tolerance).
    const hardwareCutoff = new Date(now - 12 * 60 * 60 * 1000).toISOString();
    const softwareCutoff = new Date(now - 48 * 60 * 60 * 1000).toISOString();
    const inventory = (await all<any>(
      `SELECT
        COUNT(*) AS online_agents,
        SUM(CASE WHEN h.collected_at >= ? THEN 1 ELSE 0 END) AS hardware_fresh,
        SUM(CASE WHEN s.collected_at >= ? THEN 1 ELSE 0 END) AS software_fresh,
        MAX(h.collected_at) AS hardware_last_sync,
        MAX(s.collected_at) AS software_last_sync
      FROM clients c
      LEFT JOIN endpoint_inventory_syncs h ON h.agent_id=c.agent_id AND h.inventory_type='hardware'
      LEFT JOIN endpoint_inventory_syncs s ON s.agent_id=c.agent_id AND s.inventory_type='software'
      WHERE c.last_seen >= ?`,
      [hardwareCutoff, softwareCutoff, cutoffs.online]
    ))[0];
    const onlineAgents = Number(inventory?.online_agents || 0);
    const hardwareFresh = Number(inventory?.hardware_fresh || 0);
    const softwareFresh = Number(inventory?.software_fresh || 0);
    const hardwareStale = Math.max(0, onlineAgents - hardwareFresh);
    const softwareStale = Math.max(0, onlineAgents - softwareFresh);
    if (hardwareStale > 0) warnings.push(`${hardwareStale} کلاینت آنلاین موجودی سخت‌افزار تازه ندارند`);
    if (softwareStale > 0) warnings.push(`${softwareStale} کلاینت آنلاین موجودی نرم‌افزار تازه ندارند`);

    const dbFile = path.join(process.cwd(), "data", "network-monitor.db");
    const server = serverResources(path.dirname(dbFile));
    if(server.memory.usedPercent>=90)warnings.push("مصرف RAM سرور از ۹۰٪ بیشتر است");
    if(server.disk && server.disk.freePercent<10)warnings.push("فضای آزاد دیسک سرور کمتر از ۱۰٪ است");
    if(server.cpuPercent!==null && server.cpuPercent>=90)warnings.push("مصرف CPU سرور از ۹۰٪ بیشتر است");

    return NextResponse.json(
      {
        status: warnings.length ? "degraded" : "ok",
        warnings,
        time: new Date(now).toISOString(),
        heartbeatIntervalSeconds: heartbeatIntervalSeconds(),
        clients: { total, online: Number(clients?.online || 0), lastHeartbeat },
        lastScan: scan
          ? { startedAt: scan.started_at, finishedAt: scan.finished_at, status: scan.status, discoveredHosts: scan.discovered_hosts }
          : null,
        ad: { enabled: adEnabled, users: Number(ad?.n || 0), lastSync: ad?.last_sync || null },
        inventory: {
          onlineAgents,
          hardwareFresh,
          hardwareStale,
          hardwareLastSync: inventory?.hardware_last_sync || null,
          softwareFresh,
          softwareStale,
          softwareLastSync: inventory?.software_last_sync || null
        },
        server,
        databaseBytes: fileSize(dbFile) + fileSize(dbFile + "-wal")
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("health check failed", error);
    return NextResponse.json({ status: "error" }, { status: 503 });
  }
}
