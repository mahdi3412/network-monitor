import { NextResponse } from "next/server";
import { all, initDb } from "../../../../lib/db";
import { CLIENT_COLUMNS } from "../../../../lib/client-columns";
import { clientStatusFromLastSeen } from "../../../../lib/heartbeat-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(
  _: Request,
  { params }: { params: Promise<{ agentId: string }> }
) {
  const { agentId } = await params;
  await initDb();

  const rows = await all<any>(`SELECT ${CLIENT_COLUMNS} FROM clients WHERE agent_id=?`, [agentId]);
  if (!rows.length) return NextResponse.json({ error: "not found" }, { status: 404 });

  const history = await all<any>(
    "SELECT received_at,ip,hostname,username,latency_ms FROM heartbeats WHERE agent_id=? ORDER BY received_at DESC LIMIT 100",
    [agentId]
  );

  const networkHosts = await all<any>(
    "SELECT ip,hostname,mac,adapter,subnet,method,device_type,services,latency_ms,reachable,scanned_at,first_seen,last_seen FROM network_hosts WHERE agent_id=? ORDER BY reachable DESC,latency_ms ASC,ip ASC",
    [agentId]
  );

  const client = { ...rows[0], status: clientStatusFromLastSeen(rows[0].last_seen) };
  return NextResponse.json({ client, history, networkHosts });
}
