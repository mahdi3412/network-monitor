import { NextResponse } from "next/server";
import { all, initDb } from "../../../lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export async function GET(request: Request) {
  try {
    await initDb();
    const p = new URL(request.url).searchParams;
    const q = (p.get("q") || "").trim().slice(0, 100);
    const type = (p.get("type") || "").trim().slice(0, 40);
    const manufacturer = (p.get("manufacturer") || "").trim().slice(0, 120);
    const os = (p.get("os") || "").trim().slice(0, 80);
    const subnet = (p.get("subnet") || "").trim().slice(0, 64);
    const pageRaw = Number(p.get("page") || 1), sizeRaw = Number(p.get("pageSize") || 50);
    const page = Number.isFinite(pageRaw) ? Math.min(100000, Math.max(1, Math.floor(pageRaw))) : 1;
    const pageSize = Number.isFinite(sizeRaw) ? Math.min(200, Math.max(10, Math.floor(sizeRaw))) : 50;
    const where: string[] = [], args: any[] = [];
    if (q) {
      where.push("(h.name LIKE ? OR COALESCE(h.manufacturer,'') LIKE ? OR COALESCE(h.model,'') LIKE ? OR COALESCE(h.serial_number,'') LIKE ? OR COALESCE(c.hostname,'') LIKE ? OR COALESCE(c.ip,'') LIKE ?)");
      const like = "%" + q.replace(/[\\%_]/g, m => "\\" + m) + "%";
      args.push(like,like,like,like,like,like);
    }
    if (type) { where.push("h.component_type=?"); args.push(type); }
    if (manufacturer) { where.push("h.manufacturer=?"); args.push(manufacturer); }
    if (os) { where.push("COALESCE(c.os_version,'') LIKE ?"); args.push("%" + os + "%"); }
    if (subnet) { where.push("EXISTS (SELECT 1 FROM network_hosts nh WHERE nh.agent_id=c.agent_id AND nh.subnet=?)"); args.push(subnet); }
    const clause = where.length ? "WHERE " + where.join(" AND ") : "";
    const from = " FROM hardware_inventory h JOIN clients c ON c.agent_id=h.agent_id ";
    const select = "SELECT h.agent_id,c.hostname,c.ip,c.os_version,c.ram_mb,h.component_type,h.name,h.manufacturer,h.model,h.serial_number,h.version,h.capacity_bytes,h.details_json,h.collected_at";
    const items = await all<any>(select + from + clause + " ORDER BY h.component_type,lower(COALESCE(h.name,'')),lower(COALESCE(c.hostname,'')) LIMIT ? OFFSET ?", [...args,pageSize,(page-1)*pageSize]);
    const counts = await all<any>("SELECT COUNT(*) AS total" + from + clause,args);
    const total = Number(counts[0]?.total || 0);
    if (p.get("format") === "csv") {
      const rows = await all<any>(select + from + clause + " ORDER BY h.component_type,lower(COALESCE(h.name,'')) LIMIT 20000",args);
      const lines = [["Agent ID","Hostname","IP","OS","RAM MB","Type","Name","Manufacturer","Model","Serial","Version","Capacity bytes","Details","Collected at"].map(csvCell).join(",")];
      for (const r of rows) lines.push([r.agent_id,r.hostname,r.ip,r.os_version,r.ram_mb,r.component_type,r.name,r.manufacturer,r.model,r.serial_number,r.version,r.capacity_bytes,r.details_json,r.collected_at].map(csvCell).join(","));
      return new NextResponse("\uFEFF"+lines.join("\r\n"),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":'attachment; filename="hardware-inventory.csv"',"Cache-Control":"no-store"}});
    }
    return NextResponse.json({items,total,page,pageSize,pages:Math.max(1,Math.ceil(total/pageSize))},{headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    console.error("global hardware inventory failed",error);
    return NextResponse.json({error:"global hardware inventory failed"},{status:500});
  }
}
