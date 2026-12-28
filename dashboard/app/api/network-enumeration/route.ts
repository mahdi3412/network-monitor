import { NextResponse } from "next/server";
import { detectDefaultGatewayIps, detectServerRanges } from "../../../lib/server-network";
import { enumerateInterfaces, getDhcpLeases, getIpv6NeighborTable, getLldpNeighbors } from "../../../lib/local-discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

let memo: { at: number; body: string } | null = null;
let pending: Promise<string> | null = null;

async function collectEnumeration() {
  const [interfaces, ranges, gateways, ipv6Neighbors, lldpNeighbors, dhcp] = await Promise.all([
    Promise.resolve(enumerateInterfaces()),
    detectServerRanges(),
    detectDefaultGatewayIps(),
    getIpv6NeighborTable(),
    getLldpNeighbors(),
    getDhcpLeases()
  ]);
  return JSON.stringify({
    generatedAt: new Date().toISOString(),
    interfaces: interfaces.filter((item) => !item.internal),
    ipv4: { onLink: ranges.onLink, routed: ranges.routed, defaultGateways: gateways },
    ipv6: {
      interfaces: interfaces.filter((item) => item.family === "IPv6" && !item.internal),
      neighbors: ipv6Neighbors,
      mode: "passive-neighbor-cache"
    },
    lldp: { available: lldpNeighbors.length > 0, neighbors: lldpNeighbors },
    dhcp: { status: dhcp.status, leases: dhcp.leases },
    limitations: [
      "DHCP فقط با متغیرهای NETWORK_DHCP_SERVER و NETWORK_DHCP_SCOPE و دسترسی مجاز حساب سرویس خوانده می‌شود؛ در غیر این صورت غیرفعال است.",
      "IPv6 فعلاً از جدول Neighbor سیستم‌عامل خوانده می‌شود و اسکن فعال کل Prefix انجام نمی‌شود.",
      "LLDP/CDP فقط در صورت دسترسی ابزار بومی Windows یا lldpcli در Linux گزارش می‌شود."
    ]
  });
}

export async function GET() {
  if (memo && Date.now() - memo.at < 30_000) {
    return new NextResponse(memo.body, { headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } });
  }
  if (!pending) pending = collectEnumeration();
  try {
    const body = await pending;
    memo = { at: Date.now(), body };
    return new NextResponse(body, { headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } });
  } finally {
    pending = null;
  }
}
