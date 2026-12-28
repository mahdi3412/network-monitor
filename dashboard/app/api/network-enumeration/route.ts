import { NextResponse } from "next/server";
import { detectDefaultGatewayIps, detectServerRanges } from "../../../lib/server-network";
import { enumerateInterfaces, getIpv6NeighborTable, getLldpNeighbors } from "../../../lib/local-discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  const [interfaces, ranges, gateways, ipv6Neighbors, lldpNeighbors] = await Promise.all([
    Promise.resolve(enumerateInterfaces()),
    detectServerRanges(),
    detectDefaultGatewayIps(),
    getIpv6NeighborTable(),
    getLldpNeighbors()
  ]);
  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    interfaces: interfaces.filter((item) => !item.internal),
    ipv4: { onLink: ranges.onLink, routed: ranges.routed, defaultGateways: gateways },
    ipv6: {
      interfaces: interfaces.filter((item) => item.family === "IPv6" && !item.internal),
      neighbors: ipv6Neighbors,
      mode: "passive-neighbor-cache"
    },
    lldp: { available: lldpNeighbors.length > 0, neighbors: lldpNeighbors },
    limitations: [
      "DHCP Lease به‌صورت پیش‌فرض از سرور DHCP خوانده نمی‌شود؛ برای این کار باید اتصال مجاز و پیکربندی‌شده به DHCP Server تعریف شود.",
      "IPv6 فعلاً از جدول Neighbor سیستم‌عامل خوانده می‌شود و اسکن فعال کل Prefix انجام نمی‌شود.",
      "LLDP فقط در صورت نصب و دسترسی lldpcli روی میزبان Dashboard گزارش می‌شود."
    ]
  }, { headers: { "Cache-Control": "no-store" } });
}
