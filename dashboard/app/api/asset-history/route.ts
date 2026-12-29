import {NextResponse} from "next/server";
import {all,initDb} from "../../../lib/db";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
export async function GET(request:Request){
 try{
  await initDb();
  const p=new URL(request.url).searchParams;
  const type=p.get("type")==="hardware"||p.get("type")==="software"?p.get("type"):"all";
  const q=(p.get("q")||"").trim().slice(0,100);
  const fromHardware="SELECT 'hardware' AS asset_type,h.change_type,h.component_type AS item_type,h.component_key AS item_key,NULL AS software_name,NULL AS old_version,NULL AS new_version,h.old_value_json,h.new_value_json,h.detected_at,c.agent_id,c.hostname,c.ip FROM hardware_change_history h JOIN clients c ON c.agent_id=h.agent_id";
  const fromSoftware="SELECT 'software' AS asset_type,s.change_type,NULL AS item_type,s.software_identity AS item_key,s.software_name,s.old_version,s.new_version,s.old_value_json,s.new_value_json,s.detected_at,c.agent_id,c.hostname,c.ip FROM software_change_history s JOIN clients c ON c.agent_id=s.agent_id";
  let union=type==="hardware"?fromHardware:type==="software"?fromSoftware:fromHardware+" UNION ALL "+fromSoftware;
  const args:any[]=[];
  if(q){union="SELECT * FROM ("+union+") history WHERE item_key LIKE ? OR COALESCE(software_name,'') LIKE ? OR COALESCE(hostname,'') LIKE ? OR COALESCE(ip,'') LIKE ?";const term="%"+q+"%";args.push(term,term,term,term);}
  const page=Math.min(100000,Math.max(1,Math.floor(Number(p.get("page")||1)||1)));
  const size=Math.min(200,Math.max(10,Math.floor(Number(p.get("pageSize")||50)||50)));
  const count=await all<any>("SELECT COUNT(*) AS total FROM ("+union+") filtered",args);
  const rows=await all<any>(union+" ORDER BY detected_at DESC LIMIT ? OFFSET ?",[...args,size,(page-1)*size]);
  const total=Number(count[0]?.total||0);
  return NextResponse.json({items:rows,total,page,pageSize:size,pages:Math.max(1,Math.ceil(total/size))},{headers:{"Cache-Control":"no-store"}});
 }catch(error){console.error("asset history query failed",error);return NextResponse.json({error:"دریافت تاریخچه دارایی ناموفق بود."},{status:500});}
}
