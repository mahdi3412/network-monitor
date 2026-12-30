import { NextResponse } from "next/server";
import { deflateRawSync } from "node:zlib";
import { all, initDb } from "../../../../lib/db";
import { recordAdminAudit } from "../../../../lib/admin-audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[",\n\r]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
  return text;
}

function csv(headers: string[], rows: any[][]) {
  return "\uFEFF" + [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(files: Array<{ name: string; content: string }>) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const raw = Buffer.from(file.content, "utf8");
    const compressed = deflateRawSync(raw);
    const checksum = crc32(raw);

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(0, 28);
    local.push(header, name, compressed);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x0800, 8);
    directory.writeUInt16LE(8, 10);
    directory.writeUInt16LE(dosTime, 12);
    directory.writeUInt16LE(dosDate, 14);
    directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(raw.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt16LE(0, 30);
    directory.writeUInt16LE(0, 32);
    directory.writeUInt16LE(0, 34);
    directory.writeUInt16LE(0, 36);
    directory.writeUInt32LE(0, 38);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += header.length + name.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...local, centralBuffer, end]);
}

export async function GET(req: Request) {
  try {
    await initDb();
    const params = new URL(req.url).searchParams;
    const agentId = (params.get("agentId") || "").trim();
    const format = (params.get("format") || "zip").toLowerCase();
    if (!["zip", "clients", "hardware", "software"].includes(format)) {
      return NextResponse.json({ error: "unsupported export format" }, { status: 400 });
    }

    const where = agentId ? "WHERE agent_id=?" : "";
    const args = agentId ? [agentId] : [];
    const clients = await all<any>(
      "SELECT agent_id,ip,mac,hostname,username,first_name,last_name,personnel_id,os,os_version,cpu,ram_mb,manufacturer,model,serial_number,bios_version,last_boot,disk_total_gb,disk_free_gb,domain,domain_joined,agent_version,last_seen,created_at FROM clients " + where + " ORDER BY hostname,ip",
      args
    );
    if (agentId && !clients.length) return NextResponse.json({ error: "client not found" }, { status: 404 });

    const hardware = await all<any>(
      "SELECT agent_id,component_type,component_key,name,manufacturer,model,serial_number,version,capacity_bytes,details_json,collected_at FROM hardware_inventory " + where + " ORDER BY agent_id,component_type,name",
      args
    );
    const software = await all<any>(
      "SELECT agent_id,software_key,name,version,publisher,install_date,architecture,install_location,source,collected_at FROM software_inventory " + where + " ORDER BY agent_id,name,version",
      args
    );

    const clientCsv = csv(
      ["agent_id","ip","mac","hostname","username","first_name","last_name","personnel_id","os","os_version","cpu","ram_mb","manufacturer","model","serial_number","bios_version","last_boot","disk_total_gb","disk_free_gb","domain","domain_joined","agent_version","last_seen","created_at"],
      clients.map((x) => [x.agent_id,x.ip,x.mac,x.hostname,x.username,x.first_name,x.last_name,x.personnel_id,x.os,x.os_version,x.cpu,x.ram_mb,x.manufacturer,x.model,x.serial_number,x.bios_version,x.last_boot,x.disk_total_gb,x.disk_free_gb,x.domain,x.domain_joined,x.agent_version,x.last_seen,x.created_at])
    );
    const hardwareCsv = csv(
      ["agent_id","component_type","component_key","name","manufacturer","model","serial_number","version","capacity_bytes","details_json","collected_at"],
      hardware.map((x) => [x.agent_id,x.component_type,x.component_key,x.name,x.manufacturer,x.model,x.serial_number,x.version,x.capacity_bytes,x.details_json,x.collected_at])
    );
    const softwareCsv = csv(
      ["agent_id","software_key","name","version","publisher","install_date","architecture","install_location","source","collected_at"],
      software.map((x) => [x.agent_id,x.software_key,x.name,x.version,x.publisher,x.install_date,x.architecture,x.install_location,x.source,x.collected_at])
    );

    const suffix = agentId ? agentId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8) || "client" : "all";
    const day = new Date().toISOString().slice(0, 10);
    if (format !== "zip") {
      const body = format === "clients" ? clientCsv : format === "hardware" ? hardwareCsv : softwareCsv;
      return new NextResponse(body, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="' + format + "-" + suffix + "-" + day + '.csv"',
          "Cache-Control": "no-store"
        }
      });
    }

    const archive = makeZip([
      { name: "clients.csv", content: clientCsv },
      { name: "hardware.csv", content: hardwareCsv },
      { name: "software.csv", content: softwareCsv }
    ]);
    return new NextResponse(archive, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="full-inventory-' + suffix + "-" + day + '.zip"',
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    console.error("client inventory export failed", error);
    return NextResponse.json({ error: "client inventory export failed" }, { status: 500 });
  }
}
