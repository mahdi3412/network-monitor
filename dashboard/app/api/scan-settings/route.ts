import { NextResponse } from "next/server";
import { getEffectiveScanConfig, saveScanSettings } from "../../../lib/scan-settings";
import { recordAdminAudit } from "../../../lib/admin-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    return NextResponse.json({ ok: true, settings: await getEffectiveScanConfig() }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("loading network scan settings failed", error);
    return NextResponse.json({ ok: false, error: "بارگذاری تنظیمات اسکن ناموفق بود." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body?.settings || typeof body.settings !== "object" || Array.isArray(body.settings)) {
      return NextResponse.json({ ok: false, error: "ساختار تنظیمات نامعتبر است." }, { status: 400 });
    }
    const settings = await saveScanSettings(body.settings);
    await recordAdminAudit({actor:request.headers.get("x-network-monitor-user")||process.env.ADMIN_USERNAME||"admin",action:"scan_settings_updated",resourceType:"scan_settings",details:{profile:settings.profile,enabled:settings.enabled,intervalSeconds:settings.intervalSeconds},sourceIp:request.headers.get("x-real-ip")});

    return NextResponse.json({ ok: true, settings }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("saving network scan settings failed", error);
    return NextResponse.json({ ok: false, error: "ذخیره تنظیمات اسکن ناموفق بود." }, { status: 500 });
  }
}
