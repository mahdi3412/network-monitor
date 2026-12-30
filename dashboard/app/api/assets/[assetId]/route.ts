import { NextResponse } from "next/server.js";
import { all, initDb } from "../../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request: Request,{params}:{params:Promise<{assetId:string}>}) {
  try {
    const {assetId}=await params;
    await initDb();
    const rows=await all<any>("SELECT * FROM assets WHERE asset_id=?",[assetId]);
    if(!rows.length)return NextResponse.json({error:"دارایی پیدا نشد."},{status:404});
    const [identifiers,agents,observations,mergeHistory]=await Promise.all([
      all<any>("SELECT identifier_type,identifier_value,source,confidence,first_seen_at,last_seen_at FROM asset_identifiers WHERE asset_id=? ORDER BY confidence DESC,last_seen_at DESC",[assetId]),
      all<any>("SELECT agent_id,link_reason,confidence,linked_at,last_confirmed_at FROM asset_agent_links WHERE asset_id=? ORDER BY last_confirmed_at DESC",[assetId]),
      all<any>("SELECT id,source_type,source_ref,observed_at,evidence_json,confidence,resolution_status FROM asset_observations WHERE asset_id=? ORDER BY observed_at DESC,id DESC LIMIT 200",[assetId]),
      all<any>("SELECT id,source_asset_id,target_asset_id,action,actor,reason,evidence_json,created_at FROM asset_merge_history WHERE source_asset_id=? OR target_asset_id=? ORDER BY created_at DESC LIMIT 100",[assetId,assetId])
    ]);
    return NextResponse.json({asset:rows[0],identifiers,agents,observations,mergeHistory,canManageIdentity:request.headers.get("x-network-monitor-role")==="admin"},{headers:{"Cache-Control":"no-store"}});
  } catch(error) {
    console.error("canonical asset detail failed",error);
    return NextResponse.json({error:"جزئیات دارایی قابل دریافت نیست."},{status:500});
  }
}
