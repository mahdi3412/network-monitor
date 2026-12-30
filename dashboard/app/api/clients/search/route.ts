import { NextResponse } from "next/server";
import { all, initDb } from "../../../../lib/db";
import { clientStatusFromLastSeen, statusCutoffs } from "../../../../lib/heartbeat-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const SORTS: Record<string, string> = {
  last_seen: "c.last_seen",
  hostname: "lower(COALESCE(c.hostname,''))",
  ip: "c.ip",
  username: "lower(COALESCE(c.username,''))",
  ram: "COALESCE(c.ram_mb,0)",
  disk: "COALESCE(c.disk_total_gb,0)",
  manufacturer: "lower(COALESCE(c.manufacturer,''))",
  model: "lower(COALESCE(c.model,''))"
};

function like(value: string) {
  return "%" + value.replace(/[\\%_]/g, (m) => "\\" + m) + "%";
}

function ipv4Number(ip: string) {
  const parts = ip.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
  return parts.reduce((value, part) => value * 256 + Number(part), 0);
}

function cidrRange(value: string) {
  const [ip, prefixText] = value.split("/");
  const number = ipv4Number(ip);
  if (number === null) return null;
  const prefix = prefixText === undefined ? 32 : Number(prefixText);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  const start = Math.floor(number / size) * size;
  return [start, start + size - 1] as const;
}

const ipNumberSql = (column: string) => {
  const p1 = "substr(" + column + ",1,instr(" + column + ",'.')-1)";
  const rest1 = "substr(" + column + ",instr(" + column + ",'.')+1)";
  const p2 = "substr(" + rest1 + ",1,instr(" + rest1 + ",'.')-1)";
  const rest2 = "substr(" + rest1 + ",instr(" + rest1 + ",'.')+1)";
  const p3 = "substr(" + rest2 + ",1,instr(" + rest2 + ",'.')-1)";
  const p4 = "substr(" + rest2 + ",instr(" + rest2 + ",'.')+1)";
  return "(CAST(" + p1 + " AS INTEGER)*16777216+CAST(" + p2 + " AS INTEGER)*65536+CAST(" + p3 + " AS INTEGER)*256+CAST(" + p4 + " AS INTEGER))";
};

export async function GET(req: Request) {
  try {
    await initDb();
    const params = new URL(req.url).searchParams;
    const now = Date.now();
    const cutoffs = statusCutoffs(now);
    const where: string[] = [];
    const args: any[] = [];

    const q = (params.get("q") || "").trim().slice(0, 120);
    const terms = q.split(/\s+/).filter(Boolean).slice(0, 5);
    const columns = [
      "COALESCE(c.ip,'')","COALESCE(c.mac,'')","COALESCE(c.hostname,'')",
      "COALESCE(c.username,'')","COALESCE(c.first_name,'')","COALESCE(c.last_name,'')",
      "COALESCE(c.personnel_id,'')","COALESCE(c.os_version,'')","COALESCE(c.cpu,'')",
      "COALESCE(c.manufacturer,'')","COALESCE(c.model,'')","COALESCE(c.serial_number,'')"
    ];
    for (const term of terms) {
      const pattern = like(term.toLowerCase());
      where.push("(" + columns.map((column) => "lower(" + column + ") LIKE ? ESCAPE '\\'").join(" OR ") +
        " OR EXISTS (SELECT 1 FROM hardware_inventory h WHERE h.agent_id=c.agent_id AND (lower(COALESCE(h.name,'')) LIKE ? ESCAPE '\\' OR lower(COALESCE(h.manufacturer,'')) LIKE ? ESCAPE '\\' OR lower(COALESCE(h.model,'')) LIKE ? ESCAPE '\\' OR lower(COALESCE(h.serial_number,'')) LIKE ? ESCAPE '\\')))");
      for (let i = 0; i < columns.length; i++) args.push(pattern);
      for (let i = 0; i < 4; i++) args.push(pattern);
    }

    const status = params.get("status") || "all";
    if (status === "online") { where.push("c.last_seen>=?"); args.push(cutoffs.online); }
    else if (status === "recent") { where.push("c.last_seen<? AND c.last_seen>=?"); args.push(cutoffs.online,cutoffs.recent); }
    else if (status === "offline") { where.push("c.last_seen<?"); args.push(cutoffs.recent); }

    const directTextFilters: Array<[string,string]> = [["os","c.os_version"],["cpu","c.cpu"]];
    for (const [key,column] of directTextFilters) {
      const value = (params.get(key) || "").trim().slice(0,100);
      if (value) { where.push("lower(COALESCE(" + column + ",'')) LIKE ? ESCAPE '\\'"); args.push(like(value.toLowerCase())); }
    }
    const componentTextFilters: Array<[string,string]> = [
      ["manufacturer","manufacturer"],["model","model"],["serial","serial_number"]
    ];
    for (const [key,column] of componentTextFilters) {
      const value = (params.get(key) || "").trim().slice(0,100);
      if (value) {
        const pattern = like(value.toLowerCase());
        where.push("(lower(COALESCE(c." + column + ",'')) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM hardware_inventory h WHERE h.agent_id=c.agent_id AND lower(COALESCE(h." + column + ",'')) LIKE ? ESCAPE '\\'))");
        args.push(pattern,pattern);
      }
    }

    const numericFilters: Array<[string,string,">="|"<="]> = [
      ["minRam","c.ram_mb",">="],["maxRam","c.ram_mb","<="],
      ["minDisk","c.disk_total_gb",">="]
    ];
    for (const [key,column,operator] of numericFilters) {
      const raw = params.get(key);
      if (raw !== null && raw !== "" && Number.isFinite(Number(raw))) {
        where.push("COALESCE(" + column + ",0)" + operator + "?");
        args.push(Math.max(0,Math.min(10_000_000,Number(raw))));
      }
    }

    const ipRange = (params.get("ipRange") || "").trim();
    if (ipRange) {
      const range = cidrRange(ipRange);
      if (!range) return NextResponse.json({ error: "invalid IPv4 range" }, { status: 400 });
      where.push(ipNumberSql("c.ip") + " BETWEEN ? AND ?");
      args.push(range[0],range[1]);
    }

    const software = (params.get("software") || "").trim().slice(0,120);
    const softwareVersion = (params.get("softwareVersion") || "").trim().slice(0,80);
    if (software || softwareVersion) {
      where.push("EXISTS (SELECT 1 FROM software_inventory s WHERE s.agent_id=c.agent_id AND lower(s.name) LIKE ? ESCAPE '\\' AND lower(COALESCE(s.version,'')) LIKE ? ESCAPE '\\')");
      args.push(software ? like(software.toLowerCase()) : "%", softwareVersion ? like(softwareVersion.toLowerCase()) : "%");
    }

    const clause = where.length ? " WHERE " + where.join(" AND ") : "";
    const sortKey = params.get("sort") || "last_seen";
    const orderBy = SORTS[sortKey] || SORTS.last_seen;
    const direction = params.get("dir") === "asc" ? "ASC" : "DESC";
    const pageSize = Math.min(200,Math.max(10,Number(params.get("pageSize")) || 50));
    const page = Math.max(1,Math.floor(Number(params.get("page")) || 1));

    const [countRows, rows] = await Promise.all([
      all<any>("SELECT COUNT(*) AS total FROM clients c" + clause,args),
      all<any>(
        "SELECT c.id,c.agent_id,c.ip,c.mac,c.hostname,c.username,c.first_name,c.last_name,c.personnel_id,c.os,c.os_version,c.cpu,c.ram_mb,c.gateway,c.dns,c.adapter,c.agent_version,c.last_seen,c.manufacturer,c.model,c.serial_number,c.bios_version,c.last_boot,c.disk_total_gb,c.disk_free_gb,c.domain,c.domain_joined,(SELECT al.asset_id FROM asset_agent_links al WHERE al.agent_id=c.agent_id LIMIT 1) AS asset_id FROM clients c" + clause + " ORDER BY " + orderBy + " " + direction + ",c.agent_id ASC LIMIT ? OFFSET ?",
        [...args,pageSize,(page-1)*pageSize]
      )
    ]);
    return NextResponse.json({
      items: rows.map((row) => ({ ...row, status: clientStatusFromLastSeen(row.last_seen,now) })),
      total: Number(countRows[0]?.total || 0),
      page,
      pageSize,
      pageCount: Math.ceil(Number(countRows[0]?.total || 0) / pageSize)
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("client search failed",error);
    return NextResponse.json({ error: "client search failed" }, { status: 500 });
  }
}
