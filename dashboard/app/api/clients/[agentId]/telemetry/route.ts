import { NextResponse } from "next/server";
import { all, initDb } from "../../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request: Request, context: { params: Promise<{ agentId: string }> }) {
  await initDb();
  const { agentId } = await context.params;
  if (!agentId || agentId.length > 100) {
    return NextResponse.json({ error: "شناسه Agent نامعتبر است." }, { status: 400 });
  }
  const url = new URL(request.url);
  const hoursRaw = Number(url.searchParams.get("hours") || 24);
  const hours = Number.isFinite(hoursRaw) ? Math.min(168, Math.max(1, hoursRaw)) : 24;
  const limitRaw = Number(url.searchParams.get("limit") || 500);
  const limit = Number.isFinite(limitRaw) ? Math.min(2000, Math.max(1, Math.floor(limitRaw))) : 500;
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const samples = await all(
    `SELECT collected_at,cpu_percent,memory_total_bytes,memory_used_bytes,
      disk_total_bytes,disk_free_bytes,disk_health,net_rx_bytes_sec,net_tx_bytes_sec,
      latency_ms,packet_loss_percent,service_status_json
     FROM telemetry_samples WHERE agent_id=? AND collected_at>=?
     ORDER BY collected_at DESC LIMIT ?`,
    [agentId, since, limit]
  );
  return NextResponse.json({ agentId, hours, samples: samples.reverse() }, {
    headers: { "Cache-Control": "no-store" }
  });
}
