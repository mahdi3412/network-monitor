import { NextResponse } from "next/server";
import { all, initDb } from "../../../lib/db";
import { softwareSortSql } from "../../../lib/software-publishers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const csvCell = (value: unknown) => {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

export async function GET(request: Request) {
  try {
    await initDb();
    const params = new URL(request.url).searchParams;
    const q = (params.get("q") || "").trim().slice(0, 100);
    const publisher = (params.get("publisher") || "").trim().slice(0, 120);
    const agentId = (params.get("agentId") || "").trim().slice(0,128);
    const architecture = (params.get("architecture") || "").trim().slice(0, 40);
    const os = (params.get("os") || "").trim().slice(0, 80);
    const subnet = (params.get("subnet") || "").trim().slice(0, 64);
    const version = (params.get("version") || "").trim().slice(0, 80);
    const outdated = params.get("outdated") === "1";
    const installDateFrom = (params.get("installDateFrom") || "").match(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)?.[0] || "";
    const installDateTo = (params.get("installDateTo") || "").match(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)?.[0] || "";
    const collectedFrom = (params.get("collectedFrom") || "").match(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)?.[0] || "";
    const collectedTo = (params.get("collectedTo") || "").match(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/)?.[0] || "";
    const publisherStatus = ["unknown","verified","unverified"].includes(params.get("publisherStatus")||"") ? params.get("publisherStatus")! : "";
    const sort = (params.get("sort") || "name").slice(0,32);
    const direction = params.get("direction") === "desc" ? "desc" : "asc";
    const orderBy = softwareSortSql(sort,direction);
    const minRamGbRaw = Number(params.get("minRamGb"));
    const minRamGb = params.has("minRamGb") && Number.isFinite(minRamGbRaw)
      ? Math.min(4096, Math.max(0, minRamGbRaw)) : null;
    const pageRaw = Number(params.get("page") || 1);
    const pageSizeRaw = Number(params.get("pageSize") || 50);
    const page = Number.isFinite(pageRaw) ? Math.min(100000, Math.max(1, Math.floor(pageRaw))) : 1;
    const pageSize = Number.isFinite(pageSizeRaw) ? Math.min(200, Math.max(10, Math.floor(pageSizeRaw))) : 50;
    const where: string[] = [];
    const args: any[] = [];
    if (q) {
      const term = "%" + q.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
      const ftsTables = [...q].length >= 3
        ? await all<any>("SELECT name FROM sqlite_master WHERE type='table' AND name='software_inventory_fts'")
        : [];
      if (ftsTables.length) {
        const phrase = '"' + q.replace(/"/g, '""') + '"';
        where.push("(s.id IN (SELECT rowid FROM software_inventory_fts WHERE software_inventory_fts MATCH ?) OR COALESCE(c.hostname,'') LIKE ? ESCAPE '\\' OR COALESCE(c.ip,'') LIKE ? ESCAPE '\\')");
        args.push(phrase, term, term);
      } else {
        where.push("(s.name LIKE ? ESCAPE '\\' OR COALESCE(s.version,'') LIKE ? ESCAPE '\\' OR COALESCE(s.publisher,'') LIKE ? ESCAPE '\\' OR COALESCE(c.hostname,'') LIKE ? ESCAPE '\\' OR COALESCE(c.ip,'') LIKE ? ESCAPE '\\')");
        args.push(term, term, term, term, term);
      }
    }
    if (agentId) { where.push("s.agent_id=?"); args.push(agentId); }
    if (publisher === "__unknown__") where.push("COALESCE(trim(s.publisher),'')=''");
    else if (publisher) { where.push("s.publisher=?"); args.push(publisher); }
    if (architecture) { where.push("s.architecture=?"); args.push(architecture); }
    if (version) { where.push("COALESCE(s.version,'') LIKE ?"); args.push("%" + version + "%"); }
    if (outdated) where.push("s.is_outdated=1");
    const installDateExpr = "CASE WHEN length(s.install_date)=8 THEN substr(s.install_date,1,4)||'-'||substr(s.install_date,5,2)||'-'||substr(s.install_date,7,2) ELSE substr(COALESCE(s.install_date,''),1,10) END";
    if (installDateFrom) { where.push(installDateExpr + ">=?"); args.push(installDateFrom); }
    if (installDateTo) { where.push(installDateExpr + "<=?"); args.push(installDateTo); }
    if (collectedFrom) { where.push("substr(s.collected_at,1,10)>=?"); args.push(collectedFrom); }
    if (collectedTo) { where.push("substr(s.collected_at,1,10)<=?"); args.push(collectedTo); }
    const publisherKeyExpr = "lower(trim(replace(replace(replace(replace(replace(replace(replace(COALESCE(s.publisher,''),'  ',' '),'  ',' '),'  ',' '),'  ',' '),'  ',' '),'  ',' '),'  ',' ')))";
    const verifiedPublisherExpr = "EXISTS (SELECT 1 FROM software_publisher_catalog sp WHERE sp.publisher_key="+publisherKeyExpr+" AND sp.enabled=1)";
    if(publisherStatus==="unknown")where.push("COALESCE(trim(s.publisher),'')=''");
    if(publisherStatus==="verified")where.push("COALESCE(trim(s.publisher),'')<>'' AND "+verifiedPublisherExpr);
    if(publisherStatus==="unverified")where.push("COALESCE(trim(s.publisher),'')<>'' AND NOT "+verifiedPublisherExpr);
    if (os) { where.push("COALESCE(c.os_version,'') LIKE ?"); args.push("%" + os + "%"); }
    if (minRamGb !== null) { where.push("COALESCE(c.ram_mb,0)>=?"); args.push(Math.round(minRamGb * 1024)); }
    if (subnet) {
      where.push("EXISTS (SELECT 1 FROM network_hosts nh WHERE nh.agent_id=c.agent_id AND nh.subnet=?)");
      args.push(subnet);
    }
    const clause = where.length ? "WHERE " + where.join(" AND ") : "";
    const from = " FROM software_inventory s JOIN clients c ON c.agent_id=s.agent_id ";
    const publisherStatusExpr = "CASE WHEN COALESCE(trim(s.publisher),'')='' THEN 'unknown' WHEN "+verifiedPublisherExpr+" THEN 'verified' ELSE 'unverified' END";
    const projection = "s.agent_id,c.hostname,c.ip,c.os_version,c.ram_mb,s.name,s.version,s.latest_version,s.is_outdated,s.publisher,"+publisherStatusExpr+" AS publisher_status,s.architecture,s.install_date,s.install_location,s.source,s.collected_at";
    const rows = await all<any>(
      "SELECT "+projection+from+clause+" ORDER BY "+orderBy+" LIMIT ? OFFSET ?",
      [...args, pageSize, (page - 1) * pageSize]
    );
    const countRows = await all<any>("SELECT COUNT(*) AS total" + from + clause, args);
    const total = Number(countRows[0]?.total || 0);
    if (params.get("format") === "csv") {
      const headers = ["Agent ID","Hostname","IP","OS","RAM MB","Software","Version","Latest version","Outdated","Publisher","Publisher status","Architecture","Install date","Install location","Source","Collected at"];
      const lines = [headers.map(csvCell).join(",")];
      // Export is deliberately capped to avoid unbounded memory usage.
      const exportRows = await all<any>(
        "SELECT "+projection+from+clause+" ORDER BY "+orderBy+" LIMIT 20000",
        args
      );
      for (const row of exportRows) lines.push([
        row.agent_id,row.hostname,row.ip,row.os_version,row.ram_mb,row.name,row.version,row.latest_version,row.is_outdated,row.publisher,row.publisher_status,
        row.architecture,row.install_date,row.install_location,row.source,row.collected_at
      ].map(csvCell).join(","));
      return new NextResponse("\uFEFF" + lines.join("\r\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="software-inventory.csv"', "Cache-Control": "no-store" }
      });
    }
    return NextResponse.json({ items: rows, total, page, pageSize, sort, direction, publisherStatus, pages: Math.max(1, Math.ceil(total / pageSize)) }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("global software inventory failed", error);
    return NextResponse.json({ error: "global software inventory failed" }, { status: 500 });
  }
}
