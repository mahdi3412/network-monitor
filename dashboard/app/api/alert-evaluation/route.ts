import { NextResponse } from "next/server";
import { evaluateScheduledRules } from "../../../lib/alert-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST() {
  try {
    await evaluateScheduledRules();
    return NextResponse.json({ok:true});
  } catch (error) {
    console.error("scheduled alert evaluation failed",error);
    return NextResponse.json({ok:false,error:"alert evaluation failed"},{status:500});
  }
}
