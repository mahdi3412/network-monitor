import { NextResponse } from "next/server";
import { cancelServerScan, planServerScan, scanServerNetworks, serverScanStatus } from "../../../lib/server-discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

// وضعیت اسکن + برنامه اسکن بعدی (کدام محدوده‌ها، با چه پروفایلی، چه چیزهایی رد شده‌اند).
// این درخواست هیچ بسته‌ای به شبکه نمی‌فرستد.
export async function GET() {
  const plan = await planServerScan().catch(() => null);
  return NextResponse.json({ ...serverScanStatus(), plan }, {
    headers: { "Cache-Control": "no-store" }
  });
}

export async function POST() {
  try {
    const result = await scanServerNetworks();
    return NextResponse.json({ ok: true, ...result, ...serverScanStatus() }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("manual server scan failed", error);
    return NextResponse.json({ ok: false, error: "server scan failed" }, { status: 500 });
  }
}

export async function DELETE() {
  const accepted = cancelServerScan();
  return NextResponse.json({
    ok: accepted,
    requested: accepted,
    ...serverScanStatus()
  }, {
    status: accepted ? 202 : 409,
    headers: { "Cache-Control": "no-store" }
  });
}
