import { NextResponse } from "next/server";
import { all, initDb } from "../../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(
  _: Request,
  { params }: { params: Promise<{ agentId: string }> }
) {
  try {
    const { agentId } = await params;
    await initDb();
    const [hardware, software, syncs] = await Promise.all([
      all<any>(
        "SELECT component_type,component_key,name,manufacturer,model,serial_number,version,capacity_bytes,details_json,collected_at FROM hardware_inventory WHERE agent_id=? ORDER BY component_type,name",
        [agentId]
      ),
      all<any>(
        "SELECT software_key,name,version,publisher,install_date,architecture,install_location,source,collected_at FROM software_inventory WHERE agent_id=? ORDER BY lower(name),version",
        [agentId]
      ),
      all<any>(
        "SELECT inventory_type,collected_at,item_count FROM endpoint_inventory_syncs WHERE agent_id=?",
        [agentId]
      )
    ]);
    const sync = Object.fromEntries(syncs.map((row) => [row.inventory_type, { collectedAt: row.collected_at, itemCount: row.item_count }]));
    return NextResponse.json({ hardware, software, sync }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("client inventory read failed", error);
    return NextResponse.json({ error: "client inventory read failed" }, { status: 500 });
  }
}
