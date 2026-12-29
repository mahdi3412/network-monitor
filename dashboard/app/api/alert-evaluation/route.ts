import { NextResponse } from "next/server";
import { evaluateScheduledRules } from "../../../lib/alert-engine";
import { evaluateMonitoringTargets } from "../../../lib/probe-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST() {
  const failures:string[]=[];
  try { await evaluateScheduledRules(); }
  catch(error) { console.error("scheduled alert rules failed",error); failures.push("alert-rules"); }
  try { await evaluateMonitoringTargets(); }
  catch(error) { console.error("network probe evaluation failed",error); failures.push("network-probes"); }
  return NextResponse.json({ok:failures.length===0,failures},{status:failures.length?500:200});
}
