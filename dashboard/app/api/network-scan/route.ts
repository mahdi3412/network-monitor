import { NextResponse } from "next/server";
import { all, initDb } from "../../../lib/db";
import { cancelServerScan, planServerScan, scanServerHost, scanServerNetworks, serverScanStatus } from "../../../lib/server-discovery";
import { recordAdminAudit } from "../../../lib/admin-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

// وضعیت اسکن + برنامه اسکن بعدی (کدام محدوده‌ها، با چه پروفایلی، چه چیزهایی رد شده‌اند).
// این درخواست هیچ بسته‌ای به شبکه نمی‌فرستد.
export async function GET() {
  await initDb();
  const [plan, recentRuns] = await Promise.all([
    planServerScan().catch(() => null),
    all<any>(`SELECT id,started_at,finished_at,status,scanned_ranges,discovered_hosts,skipped_ranges,error
      FROM network_scan_runs ORDER BY id DESC LIMIT 10`)
  ]);
  return NextResponse.json({ ...serverScanStatus(), plan, recentRuns }, {
    headers: { "Cache-Control": "no-store" }
  });
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    let body: any = {};
    if (rawBody.trim()) {
      try { body = JSON.parse(rawBody); }
      catch { return NextResponse.json({ ok: false, error: "درخواست JSON معتبر نیست." }, { status: 400 }); }
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ ok: false, error: "ساختار درخواست معتبر نیست." }, { status: 400 });
    const ip = String(body?.ip || "").trim();
    const subnet = String(body?.subnet || "").trim();
    const scope = String(body?.scope || "").trim();
    if (ip && (subnet || scope)) return NextResponse.json({ ok: false, error: "برای اسکن یک IP، فقط فیلد ip را ارسال کنید." }, { status: 400 });
    if (subnet && scope) return NextResponse.json({ ok: false, error: "برای اسکن یک Subnet، فقط فیلد subnet را ارسال کنید." }, { status: 400 });
    if (!ip && !subnet && scope !== "all") return NextResponse.json({ ok: false, error: "برای اسکن کامل شبکه، scope=all را صریحاً ارسال کنید." }, { status: 400 });
    if (scope && scope !== "all") return NextResponse.json({ ok: false, error: "محدوده اسکن نامعتبر است." }, { status: 400 });
    const result = ip ? await scanServerHost(ip) : await scanServerNetworks(subnet ? { subnet } : {});
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"network_scan_started",resourceType:"network_scan",resourceId:String((result as any)?.runId||""),details:{ip:ip||null,subnet:subnet||null,scope:scope||null},sourceIp:request.headers.get("x-real-ip")});

    return NextResponse.json({ ok: true, ...result, ...serverScanStatus() }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("manual server scan failed", error);
    const message = error instanceof Error ? error.message : "server scan failed";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function DELETE(request:Request) {
  const accepted = cancelServerScan();
  if(accepted) await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"network_scan_cancel_requested",resourceType:"network_scan",sourceIp:request.headers.get("x-real-ip")});
  return NextResponse.json({
    ok: accepted,
    requested: accepted,
    ...serverScanStatus()
  }, {
    status: accepted ? 202 : 409,
    headers: { "Cache-Control": "no-store" }
  });
}
