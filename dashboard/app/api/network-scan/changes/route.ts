import { NextResponse } from "next/server";
import { all, initDb } from "../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type Snapshot = {
  identity_key: string; ip: string; mac: string | null; hostname: string | null;
  device_type: string | null; services: string; subnet: string | null;
  detection_confidence: number; evidence_json: string;
};

function parseServices(value: string) {
  try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

export async function GET() {
  await initDb();
  const runs = await all<any>(
    "SELECT id,started_at,finished_at,status,discovered_hosts FROM network_scan_runs WHERE status IN ('success','partial') ORDER BY id DESC LIMIT 2"
  );
  if (!runs.length) return NextResponse.json({ currentRun: null, previousRun: null, newDevices: [], disappearedDevices: [], changedDevices: [] });
  const currentRun = runs[0];
  const previousRun = runs[1] || null;
  const current = await all<Snapshot>(
    "SELECT identity_key,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json FROM network_scan_host_snapshots WHERE run_id=? ORDER BY ip",
    [currentRun.id]
  );
  const previous = previousRun ? await all<Snapshot>(
    "SELECT identity_key,ip,mac,hostname,device_type,services,subnet,detection_confidence,evidence_json FROM network_scan_host_snapshots WHERE run_id=? ORDER BY ip",
    [previousRun.id]
  ) : [];

  const currentByKey = new Map(current.map((item) => [item.identity_key, item]));
  const previousByKey = new Map(previous.map((item) => [item.identity_key, item]));
  const newDevices = current.filter((item) => !previousByKey.has(item.identity_key));
  const disappearedDevices = previous.filter((item) => !currentByKey.has(item.identity_key));
  const changedDevices = current.flatMap((item) => {
    const before = previousByKey.get(item.identity_key);
    if (!before) return [];
    const changes: string[] = [];
    if (before.ip !== item.ip) changes.push("ip");
    if ((before.hostname || "") !== (item.hostname || "")) changes.push("hostname");
    if ((before.device_type || "") !== (item.device_type || "")) changes.push("device_type");
    if (parseServices(before.services).sort().join("|") !== parseServices(item.services).sort().join("|")) changes.push("services");
    if ((before.mac || "") !== (item.mac || "")) changes.push("mac");
    return changes.length ? [{ before, after: item, changes }] : [];
  });

  return NextResponse.json({
    currentRun: { id: currentRun.id, startedAt: currentRun.started_at, status: currentRun.status },
    previousRun: previousRun ? { id: previousRun.id, startedAt: previousRun.started_at, status: previousRun.status } : null,
    newDevices, disappearedDevices, changedDevices,
    note: previousRun ? null : "برای مقایسه، حداقل دو اسکن کامل یا ناقص لازم است."
  }, { headers: { "Cache-Control": "no-store" } });
}
