import {NextResponse} from "next/server";
import {all,initDb} from "../../../../lib/db";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const revalidate=0;
function cell(v:unknown){let s=String(v??"");if(/^[=+\-@\t\r]/.test(s))s="'"+s;return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}
export async function GET(request:Request){
 try{
  await initDb();
  const p=new URL(request.url).searchParams;
  const q=(p.get("q")||"").trim().slice(0,100),os=(p.get("os")||"").trim().slice(0,80),subnet=(p.get("subnet")||"").trim().slice(0,64);
  const minRam=Number(p.get("minRamGb"));
  const where:string[]=[],args:any[]=[];
  if(q){where.push("(s.name LIKE ? OR COALESCE(s.publisher,'') LIKE ?)");args.push("%"+q+"%","%"+q+"%");}
  if(os){where.push("COALESCE(c.os_version,'') LIKE ?");args.push("%"+os+"%");}
  if(subnet){where.push("EXISTS(SELECT 1 FROM network_hosts nh WHERE nh.agent_id=c.agent_id AND nh.subnet=?)");args.push(subnet);}
  if(p.has("minRamGb")&&Number.isFinite(minRam)){where.push("COALESCE(c.ram_mb,0)>=?");args.push(Math.min(4194304,Math.max(0,Math.round(minRam*1024))));}
  const clause=where.length?"WHERE "+where.join(" AND "):"";
  const from=" FROM software_inventory s JOIN clients c ON c.agent_id=s.agent_id ";
  const grouped="SELECT lower(trim(s.name)) AS name_key,lower(trim(COALESCE(s.publisher,''))) AS publisher_key,MIN(s.name) AS name,MIN(COALESCE(s.publisher,'')) AS publisher,COUNT(DISTINCT s.agent_id) AS endpoint_count,COUNT(DISTINCT COALESCE(s.version,'')) AS version_count,GROUP_CONCAT(DISTINCT s.version) AS versions,MAX(s.is_outdated) AS has_outdated"+from+clause+" GROUP BY lower(trim(s.name)),lower(trim(COALESCE(s.publisher,'')))";
  const page=Math.min(100000,Math.max(1,Math.floor(Number(p.get("page")||1)||1))),size=Math.min(200,Math.max(10,Math.floor(Number(p.get("pageSize")||50)||50)));
  const count=await all<any>("SELECT COUNT(*) AS total FROM ("+grouped+") grouped_software",args);
  const total=Number(count[0]?.total||0);
  const rows=await all<any>(grouped+" ORDER BY endpoint_count DESC,lower(name) LIMIT ? OFFSET ?",[...args,size,(page-1)*size]);
  if(p.get("format")==="csv"){
    const rowsAll=await all<any>(grouped+" ORDER BY endpoint_count DESC,lower(name) LIMIT 20000",args);
    const lines=[["Software","Publisher","Endpoints","Version count","Versions","Has outdated installation"].map(cell).join(",")];
    for(const r of rowsAll)lines.push([r.name,r.publisher,r.endpoint_count,r.version_count,r.versions,r.has_outdated].map(cell).join(","));
    return new NextResponse("\uFEFF"+lines.join("\r\n"),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="common-software.csv"',"Cache-Control":"no-store"}});
  }
  return NextResponse.json({items:rows,total,page,pageSize:size,pages:Math.max(1,Math.ceil(total/size))},{headers:{"Cache-Control":"no-store"}});
 }catch(error){console.error("common software report failed",error);return NextResponse.json({error:"گزارش نرم‌افزارهای مشترک ناموفق بود."},{status:500});}
}
