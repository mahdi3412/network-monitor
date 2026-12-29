import { NextResponse } from "next/server";
import crypto from "crypto";
import { all, initDb, run, runWithId } from "../../../lib/db";
import { evaluateAgentMetrics } from "../../../lib/alert-engine";
import {
  heartbeatHistoryMinutes,
  heartbeatIntervalSeconds,
  heartbeatRetentionDays
} from "../../../lib/heartbeat-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

// حذف تاریخچه قدیمی حداکثر ساعتی یک‌بار و بدون معطل کردن پاسخ ایجنت
let lastPruneAt = 0;
let lastTelemetryPruneAt = 0;
function pruneHeartbeats() {
  const now = Date.now();
  if (now - lastPruneAt < 60 * 60 * 1000) return;
  lastPruneAt = now;
  const cutoff = new Date(now - heartbeatRetentionDays() * 24 * 60 * 60 * 1000).toISOString();
  run("DELETE FROM heartbeats WHERE received_at < ?", [cutoff]).catch((error) =>
    console.error("heartbeat prune failed", error)
  );
}

const same = (a: unknown, b: unknown) => String(a ?? "") === String(b ?? "");

// مقدارهای سخت‌افزاری از کلاینت می‌آیند؛ قبل از ذخیره پاک‌سازی و محدود می‌شوند
const textOrNull = (value: unknown, max = 200) => {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  return text ? text : null;
};
const numberOrNull = (value: unknown) => {
  const number = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(number)) return null;
  return Math.min(1_000_000, Math.max(0, Math.round(number * 10) / 10));
};
const isoOrNull = (value: unknown) => {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
// فقط وقتی ایجنت صریحاً بگوید؛ نبود مقدار نباید «عضو دامنه نیست» حساب شود
const flagOrNull = (value: unknown) => (value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : null);

type AdIdentity = { firstName: string; lastName: string; personnelId: string };

// نام، نام خانوادگی و شماره پرسنلی از روی username کاربر لاگین‌شده و از جدول
// directory_users (همگام‌شده با Active Directory) پیدا می‌شود، نه از ورودی ایجنت.
async function resolveAdIdentity(username: unknown, domain: unknown, hostname: unknown): Promise<AdIdentity | null> {
  const raw = String(username || "").trim();
  const sam = raw.includes("\\") ? raw.split("\\").pop() || "" : raw.split("@")[0];
  if (!sam || sam.endsWith("$") || /^(system|local service|network service)$/i.test(sam)) return null;

  // اگر «دامنه» برابر نام خود کامپیوتر باشد یعنی حساب محلی است، نه حساب AD
  const dom = String(domain || "").trim().toLowerCase();
  const host = String(hostname || "").trim().toLowerCase();
  if (dom && host && dom === host) return null;

  const rows = await all<any>(
    "SELECT personnel_id,first_name,last_name FROM directory_users WHERE lower(username)=lower(?) LIMIT 1",
    [sam]
  );
  if (!rows.length) return null;

  // کاربرانی که employeeID ندارند با شناسه جایگزین «__ad_user__:...» ذخیره شده‌اند
  const pid = String(rows[0].personnel_id || "");
  return {
    firstName: String(rows[0].first_name || ""),
    lastName: String(rows[0].last_name || ""),
    personnelId: pid.startsWith("__ad_user__:") ? "" : pid
  };
}

export async function POST(req: Request) {
  try {
    await initDb();
    const body = await req.json();

    if (!body.agentId || !body.hostname) {
      return NextResponse.json({ error: "agentId and hostname are required" }, { status: 400 });
    }

    const agentId = String(body.agentId);
    const key = req.headers.get("x-agent-key") || "";
    const now = new Date().toISOString();
    const rawLatency = Number(body.latencyMs);
    const latencyMs = Number.isFinite(rawLatency) ? Math.max(0, Math.round(rawLatency)) : null;

    const existing = await all<any>(
      "SELECT api_key_hash,ip,hostname,username FROM clients WHERE agent_id=?",
      [agentId]
    );

    // Every first-time registration must prove possession of the shared enrollment secret.
    // Existing agents continue using their individual API keys and do not need this token.
    const enrollmentToken = String(process.env.AGENT_ENROLLMENT_TOKEN || "");
    if (!existing.length) {
      if (enrollmentToken.length < 32) {
        return NextResponse.json({ error: "agent enrollment is not configured; set a random token of at least 32 characters" }, { status: 503 });
      }
      const suppliedToken = req.headers.get("x-agent-enrollment-token") || "";
      const expectedBytes = Buffer.from(enrollmentToken, "utf8");
      const suppliedBytes = Buffer.from(suppliedToken, "utf8");
      if (expectedBytes.length !== suppliedBytes.length || !crypto.timingSafeEqual(expectedBytes, suppliedBytes)) {
        return NextResponse.json({ error: "agent enrollment is not authorized" }, { status: 401 });
      }
    }

    if (
      existing.length &&
      (!key ||
        crypto.createHash("sha256").update(key).digest("hex") !== existing[0].api_key_hash)
    ) {
      return NextResponse.json({ error: "invalid agent key" }, { status: 401 });
    }

    const apiKey = existing.length ? key : crypto.randomBytes(24).toString("hex");
    const apiKeyHash = crypto.createHash("sha256").update(apiKey).digest("hex");

    const identity = await resolveAdIdentity(body.username, body.domain, body.hostname);
    const firstName = identity?.firstName || "";
    const lastName = identity?.lastName || "";
    const personnelId = identity?.personnelId || "";

    // مشخصات سخت‌افزار (اختیاری؛ Agentهای قدیمی نمی‌فرستند و مقدار قبلی حفظ می‌شود)
    const hw = body.hardware && typeof body.hardware === "object" ? body.hardware : null;
    const hardwareValues = hw
      ? [
          textOrNull(hw.manufacturer), textOrNull(hw.model), textOrNull(hw.serial, 100),
          textOrNull(hw.biosVersion, 100), isoOrNull(hw.lastBoot),
          numberOrNull(hw.diskTotalGb), numberOrNull(hw.diskFreeGb),
          textOrNull(hw.domain, 100), flagOrNull(hw.partOfDomain)
        ]
      : [null, null, null, null, null, null, null, null, null];

    await run(
      "INSERT INTO clients (agent_id,ip,mac,hostname,username,first_name,last_name,personnel_id,os,os_version,cpu,ram_mb,gateway,dns,adapter,agent_version,last_seen,created_at,api_key_hash,manufacturer,model,serial_number,bios_version,last_boot,disk_total_gb,disk_free_gb,domain,domain_joined) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET ip=excluded.ip,mac=excluded.mac,hostname=excluded.hostname,username=excluded.username,first_name=excluded.first_name,last_name=excluded.last_name,personnel_id=excluded.personnel_id,os=excluded.os,os_version=excluded.os_version,cpu=excluded.cpu,ram_mb=excluded.ram_mb,gateway=excluded.gateway,dns=excluded.dns,adapter=excluded.adapter,agent_version=excluded.agent_version,last_seen=excluded.last_seen,manufacturer=COALESCE(excluded.manufacturer,clients.manufacturer),model=COALESCE(excluded.model,clients.model),serial_number=COALESCE(excluded.serial_number,clients.serial_number),bios_version=COALESCE(excluded.bios_version,clients.bios_version),last_boot=COALESCE(excluded.last_boot,clients.last_boot),disk_total_gb=COALESCE(excluded.disk_total_gb,clients.disk_total_gb),disk_free_gb=COALESCE(excluded.disk_free_gb,clients.disk_free_gb),domain=COALESCE(excluded.domain,clients.domain),domain_joined=COALESCE(excluded.domain_joined,clients.domain_joined)",
      [
        agentId, body.ip, body.mac, body.hostname, body.username, firstName, lastName,
        personnelId, body.os, body.osVersion, body.cpu, body.ramMb, body.gateway, body.dns,
        body.adapter, body.agentVersion, now, now, apiKeyHash, ...hardwareValues
      ]
    );

    // تاریخچه فقط هنگام تغییر IP/نام/کاربر یا حداکثر هر HEARTBEAT_HISTORY_MINUTES دقیقه ذخیره می‌شود
    const previous = existing[0];
    let writeHistory =
      !previous ||
      !same(previous.ip, body.ip) ||
      !same(previous.hostname, body.hostname) ||
      !same(previous.username, body.username);

    if (!writeHistory) {
      const last = await all<any>("SELECT MAX(received_at) AS t FROM heartbeats WHERE agent_id=?", [agentId]);
      const lastMs = last[0]?.t ? new Date(last[0].t).getTime() : 0;
      writeHistory = Date.now() - lastMs >= heartbeatHistoryMinutes() * 60 * 1000;
    }

    if (writeHistory) {
      await run(
        "INSERT INTO heartbeats(agent_id,ip,hostname,username,received_at,latency_ms) VALUES(?,?,?,?,?,?)",
        [agentId, body.ip, body.hostname, body.username, now, latencyMs]
      );
    }

    // Store only explicitly supplied, finite telemetry values. Missing metrics stay NULL.
    const telemetry = body.telemetry && typeof body.telemetry === "object" ? body.telemetry : null;
    if (telemetry) {
      const metric = (key: string, min: number, max: number) => {
        const value = Number(telemetry[key]);
        return telemetry[key] === null || telemetry[key] === undefined || telemetry[key] === "" || !Number.isFinite(value)
          ? null : Math.min(max, Math.max(min, value));
      };
      const memoryTotal = metric("memoryTotalBytes", 0, Number.MAX_SAFE_INTEGER);
      const memoryUsed = metric("memoryUsedBytes", 0, Number.MAX_SAFE_INTEGER);
      const diskTotal = metric("diskTotalBytes", 0, Number.MAX_SAFE_INTEGER);
      const diskFree = metric("diskFreeBytes", 0, Number.MAX_SAFE_INTEGER);
      const serviceStatuses = Array.isArray(telemetry.serviceStatuses) ? telemetry.serviceStatuses.slice(0,20).map((service:any) => ({
        name: String(service?.name || "").trim().slice(0,64),
        displayName: String(service?.displayName || service?.name || "").trim().slice(0,120),
        state: String(service?.state || "").trim().slice(0,32),
        startMode: String(service?.startMode || "").trim().slice(0,32)
      })).filter((service:any) => /^[A-Za-z0-9_.-]{1,64}$/.test(service.name) && ["Running","Stopped","Paused","Start Pending","Stop Pending","Unknown"].includes(service.state) && ["Auto","Manual","Disabled","Boot","System","Unknown"].includes(service.startMode)) : null;
      await run(
        "INSERT INTO telemetry_samples(agent_id,collected_at,cpu_percent,memory_total_bytes,memory_used_bytes,disk_total_bytes,disk_free_bytes,disk_health,net_rx_bytes_sec,net_tx_bytes_sec,latency_ms,packet_loss_percent,service_status_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [agentId, now, metric("cpuPercent", 0, 100), memoryTotal, memoryUsed, diskTotal, diskFree,
          typeof telemetry.diskHealth === "string" ? telemetry.diskHealth.slice(0,120) : null,
          metric("netRxBytesSec", 0, 1e12), metric("netTxBytesSec", 0, 1e12),
          metric("latencyMs", 0, 600000), metric("packetLossPercent", 0, 100),
          serviceStatuses === null ? null : JSON.stringify(serviceStatuses)]
      );
      if(serviceStatuses){
        for(const service of serviceStatuses){
          const dedupeKey="windows-service:"+agentId+":"+service.name;
          const active=await all<any>("SELECT id,status FROM network_events WHERE dedupe_key=? AND status<>'Resolved' ORDER BY id DESC LIMIT 1",[dedupeKey]);
          if(service.startMode==="Auto" && ["Stopped","Paused"].includes(service.state)){
            const description="سرویس ویندوز "+service.displayName+" ("+service.name+") روی "+String(body.hostname||agentId)+" در وضعیت "+service.state+" است؛ StartMode=Automatic.";
            if(!active.length){
              const eventId=await runWithId("INSERT INTO network_events(event_type,severity,title,description,agent_id,ip,created_at,status,dedupe_key,occurrence_count,updated_at) VALUES('windows_service_stopped','warning',?,?,?,?,?,'New',?,1,?)",
                ["سرویس ضروری ویندوز متوقف است: "+service.displayName,description,agentId,textOrNull(body.ip,64),now,dedupeKey,now]);
              await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[eventId,"created",null,"New","system",now]);
            }else{
              await run("UPDATE network_events SET occurrence_count=occurrence_count+1,updated_at=? WHERE id=?",[now,active[0].id]);
            }
          }else if(service.state==="Running" && active.length){
            for(const event of active){
              await run("UPDATE network_events SET status='Resolved',resolved_at=?,suppressed_until=NULL,updated_at=? WHERE id=?",[now,now,event.id]);
              await run("INSERT INTO network_event_audit(event_id,action,previous_status,new_status,actor,created_at) VALUES(?,?,?,?,?,?)",[event.id,"auto_resolve",event.status,"Resolved","system",now]);
            }
          }
        }
      }
    }

    if (telemetry) await evaluateAgentMetrics(agentId, textOrNull(body.ip, 64), telemetry).catch((error) => console.error("alert evaluation failed", error));

    // Keep high-frequency telemetry bounded; retain the most recent seven days.
    if (telemetry && Date.now() - lastTelemetryPruneAt >= 60 * 60 * 1000) {
      lastTelemetryPruneAt = Date.now();
      const telemetryCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      run("DELETE FROM telemetry_samples WHERE collected_at < ?", [telemetryCutoff]).catch((error) =>
        console.error("telemetry prune failed", error)
      );
    }

    pruneHeartbeats();


    return NextResponse.json({
      ok: true,
      serverTime: now,
      heartbeatSeconds: heartbeatIntervalSeconds(),
      identity: {
        firstName,
        lastName,
        personnelId
      },
      agentKey: existing.length ? undefined : apiKey
    });
  } catch (error) {
    console.error("heartbeat failed", error);
    return NextResponse.json({ error: "heartbeat failed" }, { status: 500 });
  }
}
