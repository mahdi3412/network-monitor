import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { all, initDb, run, runWithId } from "../../../lib/db";
import { normalizeAlertScope, resetAlertRuleStates } from "../../../lib/alert-engine";
import { recordAdminAudit } from "../../../lib/admin-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const METRICS = new Set(["cpu_percent","memory_percent","disk_free_percent","agent_offline_seconds","inventory_stale_hours","agent_version_outdated","latency_ms","packet_loss_percent"]);
const OPERATORS = new Set([">",">=","<","<=","="]);
const SEVERITIES = new Set(["info","warning","critical"]);
const text = (value: unknown, max = 120) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);
function validate(body: any) {
  const name = text(body?.name,120), metric = text(body?.metric,40), operator = text(body?.operator,2);
  const threshold = Number(body?.threshold), duration = Number(body?.durationSeconds ?? 0), cooldown = Number(body?.cooldownSeconds ?? 0);
  const severity = text(body?.severity || "warning",20);
  if (!name || !METRICS.has(metric) || !OPERATORS.has(operator) || !Number.isFinite(threshold) ||
      !Number.isInteger(duration) || duration < 0 || duration > 86400 || !Number.isInteger(cooldown) || cooldown < 0 || cooldown > 86400 || !SEVERITIES.has(severity)) return null;
  if ((metric.endsWith("percent") || metric === "cpu_percent" || metric === "memory_percent") && (threshold < 0 || threshold > 100)) return null;
  if (metric === "agent_offline_seconds" && (threshold < 0 || threshold > 604800)) return null;
  if (metric === "inventory_stale_hours" && (threshold < 0 || threshold > 8760)) return null;
  if (metric === "agent_version_outdated" && ![0,1].includes(threshold)) return null;
  return {name,metric,operator,threshold,duration,cooldown,severity,enabled:body?.enabled === false ? 0 : 1};
}
export async function GET() {
  await initDb();
  const rules = await all("SELECT id,rule_key,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,enabled,scope_json,created_at,updated_at FROM alert_rules ORDER BY id");
  return NextResponse.json({rules},{headers:{"Cache-Control":"no-store"}});
}
export async function POST(request: Request) {
  try {
    await initDb();
    const body = await request.json(), value = validate(body), scopeValue=normalizeAlertScope(body?.scope);
    if (!value || !scopeValue) return NextResponse.json({error:"قانون هشدار یا محدوده آن نامعتبر است."},{status:400});
    const key = text(body?.ruleKey || "",80) || "custom-" + crypto.randomUUID();
    const now = new Date().toISOString();
    const scope = JSON.stringify(scopeValue);
    const id = await runWithId("INSERT INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      [key,value.name,value.metric,value.operator,value.threshold,value.duration,value.cooldown,value.severity,value.enabled,scope,now,now]);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"alert_rule_created",resourceType:"alert_rule",resourceId:String(id),details:{name:value.name,metric:value.metric},sourceIp:request.headers.get("x-real-ip")});
    return NextResponse.json({ok:true,id},{status:201});
  } catch (error) {
    if (String(error).includes("UNIQUE")) return NextResponse.json({error:"شناسه قانون تکراری است."},{status:409});
    return NextResponse.json({error:"ذخیره قانون ناموفق بود."},{status:500});
  }
}
export async function PATCH(request: Request) {
  try {
    await initDb();
    const body = await request.json(), id = Number(body?.id), value = validate(body);
    if (!Number.isSafeInteger(id) || id <= 0 || !value) return NextResponse.json({error:"قانون نامعتبر است."},{status:400});
    const result = await all<any>("SELECT id,name,metric,operator,threshold,duration_seconds,cooldown_seconds,severity,enabled,scope_json FROM alert_rules WHERE id=? LIMIT 1",[id]);
    if (!result.length) return NextResponse.json({error:"قانون پیدا نشد."},{status:404});
    const previous=result[0];
    const scopeValue=body?.scope===undefined?null:normalizeAlertScope(body.scope);
    if(body?.scope!==undefined&&!scopeValue)return NextResponse.json({error:"محدوده قانون نامعتبر است."},{status:400});
    const scope = scopeValue?JSON.stringify(scopeValue):String(previous.scope_json||"{}");
    const changed=String(previous.scope_json||"{}")!==scope || String(previous.name)!==value.name || String(previous.metric)!==value.metric ||
      String(previous.operator)!==value.operator || Number(previous.threshold)!==value.threshold ||
      Number(previous.duration_seconds)!==value.duration || Number(previous.cooldown_seconds)!==value.cooldown || String(previous.severity)!==value.severity ||
      Number(previous.enabled)!==value.enabled;
    if(changed) await resetAlertRuleStates(id,"rule_changed");
    await run("UPDATE alert_rules SET name=?,metric=?,operator=?,threshold=?,duration_seconds=?,cooldown_seconds=?,severity=?,enabled=?,scope_json=?,updated_at=? WHERE id=?",
      [value.name,value.metric,value.operator,value.threshold,value.duration,value.cooldown,value.severity,value.enabled,scope,new Date().toISOString(),id]);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"alert_rule_updated",resourceType:"alert_rule",resourceId:String(id),details:{changed,enabled:value.enabled},sourceIp:request.headers.get("x-real-ip")});
    return NextResponse.json({ok:true,statesReset:changed});
  } catch { return NextResponse.json({error:"به‌روزرسانی قانون ناموفق بود."},{status:500}); }
}
export async function DELETE(request: Request) {
  try {
    await initDb();
    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({error:"شناسه نامعتبر است."},{status:400});
    const existing=await all<any>("SELECT id,enabled FROM alert_rules WHERE id=? LIMIT 1",[id]);
    if(!existing.length)return NextResponse.json({error:"قانون پیدا نشد."},{status:404});
    if(Number(existing[0].enabled)===1)await resetAlertRuleStates(id,"rule_disabled");
    await run("UPDATE alert_rules SET enabled=0,updated_at=? WHERE id=?",[new Date().toISOString(),id]);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"alert_rule_disabled",resourceType:"alert_rule",resourceId:String(id),sourceIp:request.headers.get("x-real-ip")});
    return NextResponse.json({ok:true});
  } catch { return NextResponse.json({error:"غیرفعال‌سازی قانون ناموفق بود."},{status:500}); }
}
