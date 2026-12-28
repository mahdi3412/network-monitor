export type ProbeResult = { ip: string; latencyMs: number | null };

// ICMP may be blocked while a host still answers ARP. Only consider IPs that
// were actually probed in this batch, so cached neighbours outside the batch
// cannot be reported as fresh discoveries.
export function mergeProbeResultsWithArp(
  results: ProbeResult[],
  arp: Map<string, string>
): ProbeResult[] {
  const alive = new Map<string, ProbeResult>();
  for (const result of results) {
    if (result.latencyMs !== null || arp.has(result.ip)) {
      alive.set(result.ip, result);
    }
  }
  return Array.from(alive.values());
}
