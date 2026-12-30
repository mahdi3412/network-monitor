import { NextResponse } from "next/server";
import dns from "node:dns/promises";
import { all, initDb, run, transaction } from "../../../lib/db";
import { normalizeHostname, shortHostname } from "../../../lib/hostname";
import { recordAdminAudit } from "../../../lib/admin-audit";
import {
  getAdConfig,
  lookupAdComputer,
  lookupAdUserByPersonnel,
  syncAdComputers,
  syncAdUsers,
  testAdConnection
} from "../../../lib/ad-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" }
  });
}

function auditActor(request:Request){return request.headers.get("x-network-monitor-user")||"admin";}
function auditIp(request:Request){return process.env.TRUST_PROXY_HEADERS==="true"?(request.headers.get("x-forwarded-for")||"").split(",")[0].trim().slice(0,80)||null:null;}

function normalizeMac(value: unknown): string {
  return String(value || "").trim().toLowerCase().replace(/[^0-9a-f]/g, "");
}

function isReservedInventoryIp(value: unknown): boolean {
  const parts = String(value || "").trim().split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return false;
  const lastOctet = Number(parts[3]);
  return lastOctet >= 1 && lastOctet <= 11 || lastOctet >= 241 && lastOctet <= 254;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const test = url.searchParams.get("test") === "1";
    const personnelId = url.searchParams.get("personnelId")?.trim();
    const computerName = url.searchParams.get("computerName")?.trim();

    if (test) {
      const result = await testAdConnection();
      await recordAdminAudit({actor:auditActor(request),action:"ad_connection_test",resourceType:"directory_integration",details:{success:Boolean(result?.ok)},sourceIp:auditIp(request)});
      return json({
        ok: Boolean(result?.ok),
        config: getAdConfig(),
        result
      });
    }

    if (personnelId) {
      const user = await lookupAdUserByPersonnel(personnelId);
      await recordAdminAudit({actor:auditActor(request),action:"ad_user_lookup",resourceType:"directory_user",resourceId:personnelId,details:{found:Boolean(user)},sourceIp:auditIp(request)});
      return json({ ok: true, found: Boolean(user), user });
    }

    if (computerName) {
      const computer = await lookupAdComputer(computerName);
      await recordAdminAudit({actor:auditActor(request),action:"ad_computer_lookup",resourceType:"directory_computer",resourceId:computerName,details:{found:Boolean(computer)},sourceIp:auditIp(request)});
      return json({ ok: true, found: Boolean(computer), computer });
    }

    await initDb();
    const rows = await all<any>(
      "SELECT personnel_id,username,user_principal_name,display_name,first_name,last_name,department,title,email,last_sync FROM directory_users ORDER BY display_name ASC"
    );

    return json({
      ok: true,
      config: getAdConfig(),
      users: rows
    });
  } catch (error) {
    console.error("Active Directory request failed", error);
    return json({
      ok: false,
      error: error instanceof Error ? error.message : "Active Directory request failed"
    }, 500);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);

    if (body?.action === "sync-computers") {
      const computers = await syncAdComputers();
      const adModuleDiagnostics = (computers as any)?.adModuleDiagnostics || null;
      await initDb();

      const syncTime = new Date().toISOString();
      const duplicateAdNameDiagnostics = new Map<string, number>();
      for (const computer of computers) {
        const name = String(computer?.name || "").trim().toLowerCase();
        if (name) duplicateAdNameDiagnostics.set(name, (duplicateAdNameDiagnostics.get(name) || 0) + 1);
      }
      const duplicateAdNames = Array.from(duplicateAdNameDiagnostics.entries())
        .filter(([, count]) => count > 1)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 50);

      const statements = computers
        .map((computer: any) => {
          const dnsHostName = String(computer?.dnsHostName || "").trim();
          const rawName = String(computer?.name || "").trim();
          const distinguishedName = String(computer?.distinguishedName || "").trim();
          const cnMatch = distinguishedName.match(/^CN=([^,]+)/i);
          const name = rawName || (cnMatch ? cnMatch[1].trim() : "") || dnsHostName.split(".")[0].trim();
          if (!name) return null;
          const ipv4Address = String(computer?.ipv4Address || "").trim();
          return {
            sql: "INSERT INTO directory_computers(name,dns_host_name,ipv4_address,operating_system,operating_system_version,description,managed_by,distinguished_name,last_sync) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET dns_host_name=excluded.dns_host_name,ipv4_address=excluded.ipv4_address,operating_system=excluded.operating_system,operating_system_version=excluded.operating_system_version,description=excluded.description,managed_by=excluded.managed_by,distinguished_name=excluded.distinguished_name,last_sync=excluded.last_sync",
            params: [name, dnsHostName, ipv4Address, String(computer?.operatingSystem || ""), String(computer?.operatingSystemVersion || ""), String(computer?.description || ""), String(computer?.managedBy || ""), String(computer?.distinguishedName || ""), syncTime]
          };
        })
        .filter(Boolean) as Array<{ sql: string; params: any[] }>;

      if (statements.length) await transaction(statements);

      const rawComputerSamples = computers.slice(0, 5).map((computer: any) => ({
        name: String(computer?.name || ""),
        dnsHostName: String(computer?.dnsHostName || ""),
        ipv4Address: String(computer?.ipv4Address || ""),
        distinguishedName: String(computer?.distinguishedName || "")
      }));
      const [inventory, directoryComputers, clients] = await Promise.all([
        all<any>("SELECT nh.ip, nh.hostname, nh.mac, nh.subnet, nh.device_type, nh.services, nh.method, nh.last_seen, c.hostname AS agent_hostname, c.mac AS agent_mac FROM network_hosts nh LEFT JOIN clients c ON c.agent_id = nh.agent_id"),
        all<any>("SELECT name,dns_host_name,ipv4_address FROM directory_computers"),
        all<any>("SELECT agent_id,ip,mac,hostname,username,personnel_id FROM clients")
      ]);

      const names = new Set<string>();
      const dnsNames = new Set<string>();
      const clientByMac = new Map<string, any>();
      const clientByIp = new Map<string, any>();
      const agentAdDiagnostics = new Map<string, { ip: string; mac: string; hostname: string; adByName: string; adByIp: string }>();
      const identityConflicts = { macVsIp: 0, macVsHostname: 0 };
      const identityConflictSamples: string[] = [];

      // Build MAC/IP identity maps from the agent inventory itself, not only
      // from the network_hosts join. Server-side scans use agent_id=__server__,
      // so their MAC is often present in network_hosts while agent_mac is empty.
      // If that MAC belongs to a known agent, its hostname is a valid identity
      // candidate for AD matching.
      for (const client of clients) {
        const mac = normalizeMac(client?.mac);
        const ip = String(client?.ip || "").trim();
        if (mac && client?.hostname) clientByMac.set(mac, client);
        if (ip && client?.hostname) clientByIp.set(ip, client);
      }

      for (const host of inventory) {
        const mac = normalizeMac(host?.agent_mac || host?.mac);
        const ip = String(host?.ip || "").trim();
        if (mac && host?.agent_hostname && !clientByMac.has(mac)) clientByMac.set(mac, host);
        if (ip && host?.agent_hostname && !clientByIp.has(ip)) clientByIp.set(ip, host);
      }
      const dnsShortNames = new Set<string>();
      const computerByDnsShort = new Map<string, any>();
      const computersByIp = new Map<string, any>();
      const adIpCandidates = new Map<string, Set<string>>();
      // Keep raw AD IPv4 identities separate from DNS-derived identities.
      // DNS can legitimately add a second AD computer identity to an IP; that
      // must not hide a unique authoritative IPv4Address value returned by AD.
      const adRawIpv4Candidates = new Map<string, Set<string>>();
      const adDnsIpConflicts = new Map<string, Set<string>>();
      const adComputerIpMap = new Map<string, Set<string>>();
      const computerByName = new Map<string, any>();
      const computerByDns = new Map<string, any>();

      for (const computer of directoryComputers) {
        const name = normalizeHostname(computer.name);
        const dnsHostName = normalizeHostname(computer.dns_host_name);
        if (name) {
          names.add(name);
          computerByName.set(name, computer);
        }
        const ipv4Address = String(computer.ipv4_address || "").trim();
        if (ipv4Address && !isReservedInventoryIp(ipv4Address)) {
          const identity = name || dnsHostName || ipv4Address;
          const candidates = adIpCandidates.get(ipv4Address) || new Set<string>();
          candidates.add(identity);
          adIpCandidates.set(ipv4Address, candidates);
          const rawCandidates = adRawIpv4Candidates.get(ipv4Address) || new Set<string>();
          rawCandidates.add(identity);
          adRawIpv4Candidates.set(ipv4Address, rawCandidates);
          adComputerIpMap.set(identity, new Set([...(adComputerIpMap.get(identity) || new Set<string>()), ipv4Address]));
        }
        if (dnsHostName) {
          dnsNames.add(dnsHostName);
          computerByDns.set(dnsHostName, computer);
          const shortDnsName = shortHostname(dnsHostName);
          if (shortDnsName) {
            dnsShortNames.add(shortDnsName);
            computerByDnsShort.set(shortDnsName, computer);
          }
        }
      }

      const adDnsResolver = new dns.Resolver();
      let adDnsServer = "";
      let adDnsServerResolved = false;
      try {
        const config = getAdConfig();
        if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(config.server || "")) {
          adDnsServer = config.server;
        } else {
          const serverAddresses = config.server ? await dns.resolve4(config.server) : [];
          adDnsServer = serverAddresses[0] || "";
        }
        if (adDnsServer) {
          adDnsResolver.setServers([adDnsServer]);
          adDnsServerResolved = true;
        }
      } catch {
        // Keep the system resolver as a fallback.
      }

      let adDnsWithName = 0;
      let adDnsSystemResolved = 0;
      let adDnsDirectResolved = 0;
      let adDnsUnresolved = 0;
      const adDnsResolutionSamples: string[] = [];

      // Reverse-resolve inventory IPs against the AD DNS server so hosts with
      // missing agent-side hostnames can still be matched to AD computers.
      const inventoryReverseNames = new Map<string, string[]>();
      const inventoryForwardIps = new Map<string, string[]>();
      const inventoryDnsDiagnostics: Array<{ ip: string; hostname: string; resolvedIps: string[]; adIps: string[] }> = [];
      await Promise.all(inventory.map(async (host: any) => {
        const ip = String(host?.ip || "").trim();
        if (!ip || isReservedInventoryIp(ip)) return;
        let names: string[] = [];
        if (adDnsServerResolved) {
          try {
            names = await adDnsResolver.reverse(ip);
          } catch {}
        }
        if (!names.length) {
          try {
            names = await dns.reverse(ip);
          } catch {}
        }
        if (names.length) {
          inventoryReverseNames.set(
            ip,
            names.map(normalizeHostname).filter(Boolean)
          );
        }
      }));

      // Forward-resolve inventory hostnames with the system resolver to detect
      // hostname->IP mismatches independently from AD DNS matching.
      await Promise.all(inventory.map(async (host: any) => {
        const ip = String(host?.ip || "").trim();
        const hostname = normalizeHostname(host?.hostname);
        if (!ip || !hostname || isReservedInventoryIp(ip)) return;
        try {
          const addresses = await dns.resolve4(hostname);
          const resolvedIps = addresses.map((value) => String(value || "").trim()).filter(Boolean);
          if (!resolvedIps.length) return;
          inventoryForwardIps.set(ip, resolvedIps);
          if (!resolvedIps.includes(ip) && inventoryDnsDiagnostics.length < 50) {
            inventoryDnsDiagnostics.push({
              ip,
              hostname,
              resolvedIps,
              adIps: []
            });
          }
        } catch {}
      }));

      // Prefer the system resolver, but fall back to the AD DNS server when
      // the system resolver cannot resolve an internal AD hostname. This keeps
      // AD IP matching independent from the machine's DNS configuration.
      const resolveAdComputerDns = async (computer: any) => {
        const dnsHostName = normalizeHostname(computer.dns_host_name);
        if (!dnsHostName) return;

        adDnsWithName += 1;
        let addresses: string[] = [];

        try {
          addresses = (await dns.resolve4(dnsHostName)).map((value) => String(value || "").trim()).filter(Boolean);
          if (addresses.length) adDnsSystemResolved += 1;
        } catch {}

        if (!addresses.length && adDnsServerResolved) {
          try {
            addresses = (await adDnsResolver.resolve4(dnsHostName)).map((value) => String(value || "").trim()).filter(Boolean);
            if (addresses.length) adDnsDirectResolved += 1;
          } catch {}
        }

        if (!addresses.length) {
          adDnsUnresolved += 1;
          if (adDnsResolutionSamples.length < 10) adDnsResolutionSamples.push(dnsHostName);
          return;
        }

        for (const address of addresses) {
          const ip = String(address || "").trim();
          if (!ip) continue;
          const identity = normalizeHostname(computer.name) || normalizeHostname(computer.dns_host_name) || ip;
          const candidates = adIpCandidates.get(ip) || new Set<string>();
          const hadOtherIdentity = Array.from(candidates).some((value) => value !== identity);
          candidates.add(identity);
          adIpCandidates.set(ip, candidates);
          if (hadOtherIdentity) {
            const set = adDnsIpConflicts.get(ip) || new Set<string>();
            for (const value of candidates) set.add(value);
            adDnsIpConflicts.set(ip, set);
          }
          const computerKey = normalizeHostname(computer.name) || normalizeHostname(computer.dns_host_name);
          if (computerKey) {
            const ips = adComputerIpMap.get(computerKey) || new Set<string>();
            ips.add(ip);
            adComputerIpMap.set(computerKey, ips);
          }
        }
        if (adDnsResolutionSamples.length < 10) {
          adDnsResolutionSamples.push(`${dnsHostName} -> ${addresses.join(",")}`);
        }
      };

      // Keep the resolver load bounded so a large AD inventory does not create
      // thousands of simultaneous DNS requests.
      const dnsConcurrency = 32;
      for (let i = 0; i < directoryComputers.length; i += dnsConcurrency) {
        await Promise.all(directoryComputers.slice(i, i + dnsConcurrency).map(resolveAdComputerDns));
      }

      computersByIp.clear();
      const computerByIdentity = new Map<string, any>();
      const computerByRawIp = new Map<string, any>();
      const duplicateRawIp = new Set<string>();
      for (const computer of directoryComputers) {
        const name = normalizeHostname(computer?.name);
        const dnsHostName = normalizeHostname(computer?.dns_host_name);
        if (name && !computerByIdentity.has(name)) computerByIdentity.set(name, computer);
        if (dnsHostName && !computerByIdentity.has(dnsHostName)) computerByIdentity.set(dnsHostName, computer);
        const rawIp = String(computer?.ipv4_address || "").trim();
        if (rawIp && !isReservedInventoryIp(rawIp)) {
          if (computerByRawIp.has(rawIp)) duplicateRawIp.add(rawIp);
          else computerByRawIp.set(rawIp, computer);
        }
      }
      for (const ip of duplicateRawIp) computerByRawIp.delete(ip);
      for (const [ip, identities] of adIpCandidates.entries()) {
        // Prefer a unique raw AD IPv4Address identity. DNS-derived identities
        // are enrichment and may legitimately introduce conflicts.
        const rawIdentities = adRawIpv4Candidates.get(ip) || new Set<string>();
        const selectedIdentities = rawIdentities.size === 1 ? rawIdentities : identities;
        if (selectedIdentities.size !== 1) continue;
        const identity = Array.from(selectedIdentities)[0];
        const computer = computerByIdentity.get(identity) || (
          rawIdentities.size === 1 ? computerByRawIp.get(ip) : undefined
        );
        if (computer) computersByIp.set(ip, computer);
      }

      for (const host of inventory) {
        const agentHostname = normalizeHostname(host?.agent_hostname);
        const agentIp = String(host?.ip || "").trim();
        const agentMac = normalizeMac(host?.agent_mac);
        const adByName = computerByName.get(shortHostname(agentHostname)) || computerByDnsShort.get(shortHostname(agentHostname));
        const adByIp = computersByIp.get(agentIp);
        const key = String(host?.agent_hostname || host?.ip || host?.agent_mac || "").trim();
        if (key && !agentAdDiagnostics.has(key)) agentAdDiagnostics.set(key, {
          ip: agentIp, mac: agentMac, hostname: String(host?.agent_hostname || ""),
          adByName: String(adByName?.name || adByName?.dns_host_name || ""),
          adByIp: String(adByIp?.name || adByIp?.dns_host_name || "")
        });
      }

      const adOsByName = new Map<string, string>();
      for (const computer of directoryComputers) {
        const key = normalizeHostname(computer.name) || shortHostname(computer.dns_host_name);
        const os = String(computer.operating_system || "").trim();
        if (key && os) adOsByName.set(key, os);
      }
      const inventoryAdOsDiagnostics = new Map<string, { total: number; matches: number; unmatched: number }>();
      const inventoryClassificationDiagnostics = new Map<string, { total: number; matches: number; unmatched: number }>();
      const windowsUnmatchedDiagnostics = new Map<string, number>();
      const windowsUnmatchedSamples: string[] = [];

      const matchedIps = new Set<string>();
      let inventoryDnsIpConflicts = 0;
      let reservedInventoryHosts = 0;
      let eligibleInventoryHosts = 0;
      let hostsWithHostname = 0;
      let hostnameMatches = 0;
      let dnsMatches = 0;
      let ipMatches = 0;
      let ipMatchConflicts = 0;
      const ipMatchConflictSamples: string[] = [];
      const matchMethodCounts = { ip: 0, hostname: 0, dns: 0, macHostname: 0 };
      const matchSamples = { ip: [] as string[], hostname: [] as string[], dns: [] as string[], macHostname: [] as string[] };

      const unmatchedSamples: string[] = [];
      const unmatchedDiagnostics: string[] = [];
      const unmatchedByDeviceType: string[] = [];
      const unmatchedReasonCounts = { noHostname: 0, hostnameNotInAd: 0, dnsUnresolved: 0, ipNotResolvedInAdDns: 0, nonWindowsOrUnknown: 0 };
      const unmatchedReasonSamples = { noHostname: [] as string[], hostnameNotInAd: [] as string[], dnsUnresolved: [] as string[], ipNotResolvedInAdDns: [] as string[], nonWindowsOrUnknown: [] as string[] };
      const matchedSamples: string[] = [];
      const macDiagnostics = {
        hostsWithMac: 0,
        macClientMatches: 0,
        macClientWithHostname: 0,
        macHostnameInAd: 0,
        macHostnameNotInAd: 0
      };
      const macDiagnosticSamples: string[] = [];
      const noHostnameDiagnostics: string[] = [];
      const noHostnameWithUsername = { total: 0, samples: [] as string[] };
      const noHostnameAdIpDiagnostics = {
        adIpUnique: 0,
        adIpConflict: 0,
        adIpMissing: 0,
        adDnsResolvable: 0,
        adDnsMissing: 0,
        samples: [] as string[]
      };
      let inventoryIpUnmatched = 0;
      const inventoryBySubnet = new Map<string, { total: number; ipMatches: number; withHostname: number }>();
      const inventoryByDeviceType = new Map<string, { total: number; ipMatches: number }>();

      for (const host of inventory) {
        const normalizedIp = String(host.ip || "").trim();
        if (isReservedInventoryIp(normalizedIp)) {
          reservedInventoryHosts += 1;
          continue;
        }
        eligibleInventoryHosts += 1;

        const subnetKey = String(host.subnet || "بدون subnet");
        const subnetStats = inventoryBySubnet.get(subnetKey) || { total: 0, ipMatches: 0, withHostname: 0 };
        subnetStats.total += 1;

        const deviceTypeKey = String(host.device_type || "unknown");
        const deviceStats = inventoryByDeviceType.get(deviceTypeKey) || { total: 0, ipMatches: 0 };
        deviceStats.total += 1;

        const hostMac = normalizeMac(host?.mac || host?.agent_mac);
        if (hostMac) macDiagnostics.hostsWithMac += 1;
        const macClient = hostMac ? clientByMac.get(hostMac) : undefined;
        if (macClient) {
          macDiagnostics.macClientMatches += 1;
          if (macClient?.hostname) {
            macDiagnostics.macClientWithHostname += 1;
            const macAdName = normalizeHostname(macClient.hostname);
            const macAdKnown = Boolean(
              macAdName &&
              (
                names.has(shortHostname(macAdName)) ||
                dnsShortNames.has(shortHostname(macAdName)) ||
                dnsNames.has(macAdName)
              )
            );
            if (macAdKnown) macDiagnostics.macHostnameInAd += 1;
            else macDiagnostics.macHostnameNotInAd += 1;
            if (macDiagnosticSamples.length < 20) {
              macDiagnosticSamples.push(
                `IP=${normalizedIp} | MAC=${hostMac} | client=${String(macClient.hostname || "-")} | AD=${macAdKnown ? "yes" : "no"}`
              );
            }
          }
        }
        const ipClient = clientByIp.get(normalizedIp);
        if (macClient && ipClient && macClient.agent_hostname !== ipClient.agent_hostname) {
          identityConflicts.macVsIp += 1;
          if (identityConflictSamples.length < 20) identityConflictSamples.push(`MAC ${hostMac} -> ${macClient.agent_hostname} / IP ${normalizedIp} -> ${ipClient.agent_hostname}`);
        }
        if (macClient?.agent_hostname && host.hostname && normalizeHostname(macClient.agent_hostname) !== normalizeHostname(host.hostname)) {
          identityConflicts.macVsHostname += 1;
          if (identityConflictSamples.length < 20) identityConflictSamples.push(`MAC ${hostMac} -> ${macClient.agent_hostname} / scan ${host.hostname}`);
        }
        const forwardIps = inventoryForwardIps.get(normalizedIp) || [];
        if (forwardIps.length && !forwardIps.includes(normalizedIp)) {
          inventoryDnsIpConflicts += 1;
          const diagnostic = inventoryDnsDiagnostics.find((item) => item.ip === normalizedIp);
          if (diagnostic) diagnostic.adIps = forwardIps;
        }

        // The agent inventory can identify a host by IP even when the
        // network scanner itself could not discover a hostname. Include the
        // client hostname as an identity candidate just like the MAC-linked
        // hostname; this is especially important for server-side scans where
        // network_hosts.agent_id is __server__.
        const candidates = [
          host.hostname,
          ...(ipClient?.hostname ? [ipClient.hostname] : []),
          ...(macClient?.hostname ? [macClient.hostname] : []),
          ...(macClient?.agent_hostname ? [macClient.agent_hostname] : []),
          ...(inventoryReverseNames.get(String(host.ip || "").trim()) || [])
        ]
          .map(normalizeHostname)
          .filter(Boolean)
          .filter((value, index, values) => values.indexOf(value) === index);

        if (candidates.length) {
          hostsWithHostname += 1;
          subnetStats.withHostname += 1;
        }

        // IP matching must not depend on reverse-DNS/NBT hostname availability.
        // A host can be an AD computer even when its inventory hostname is empty.
        const ipComputer = computersByIp.get(normalizedIp);
        const ipMatch = Boolean(ipComputer);
        let hostnameMatch = false;
        let dnsMatch = false;
        const macHostnameCandidate = macClient?.hostname
          ? normalizeHostname(macClient.hostname)
          : macClient?.agent_hostname
            ? normalizeHostname(macClient.agent_hostname)
            : "";
        const ipHostnameCandidate = ipClient?.hostname ? normalizeHostname(ipClient.hostname) : "";
        let macHostnameMatch = false;
        let matchedCandidate = ipMatch ? `${host.ip} -> ${ipComputer?.name || ipComputer?.dns_host_name || ""}` : "";

        for (const candidate of candidates) {
          const shortCandidate = shortHostname(candidate);
          if (names.has(shortCandidate) || dnsShortNames.has(shortCandidate)) {
            hostnameMatch = true;
            macHostnameMatch = Boolean(
              macHostnameCandidate &&
              shortCandidate === shortHostname(macHostnameCandidate)
            );
            matchedCandidate = candidate;
            break;
          }
          if (dnsNames.has(candidate)) {
            dnsMatch = true;
            matchedCandidate = candidate;
            break;
          }
        }

        if (ipMatch && (hostnameMatch || dnsMatch)) {
          const ipIdentity = normalizeHostname(ipComputer?.name) || normalizeHostname(ipComputer?.dns_host_name);
          const discoveredIdentity = normalizeHostname(matchedCandidate);
          const identitiesDiffer = Boolean(ipIdentity && discoveredIdentity && shortHostname(ipIdentity) !== shortHostname(discoveredIdentity));
          if (identitiesDiffer) {
            ipMatchConflicts += 1;
            if (ipMatchConflictSamples.length < 50) {
              ipMatchConflictSamples.push(`${normalizedIp} | IP->${ipIdentity} | identity->${discoveredIdentity}`);
            }
          }
        }

        // MAC+name is an independent confirmation signal. Count it even when
        // the same host also matches by IP, so the diagnostic is not hidden.
        if (macHostnameMatch) {
          matchMethodCounts.macHostname += 1;
          if (matchSamples.macHostname.length < 10) {
            matchSamples.macHostname.push(`${matchedCandidate} [MAC-confirmed] -> ${host.ip}`);
          }
        }

        if (hostnameMatch || dnsMatch || ipMatch) {
          matchedIps.add(host.ip);
          if (ipMatch) {
            ipMatches += 1;
            subnetStats.ipMatches += 1;
            deviceStats.ipMatches += 1;
            matchMethodCounts.ip += 1;
            if (matchSamples.ip.length < 10) matchSamples.ip.push(matchedCandidate);
          } else if (hostnameMatch) {
            hostnameMatches += 1;
            matchMethodCounts.hostname += 1;
            if (matchSamples.hostname.length < 10) matchSamples.hostname.push(`${matchedCandidate} -> ${host.ip}`);
          } else {
            dnsMatches += 1;
            matchMethodCounts.dns += 1;
            if (matchSamples.dns.length < 10) matchSamples.dns.push(`${matchedCandidate} -> ${host.ip}`);
          }
          if (matchedSamples.length < 5) matchedSamples.push(matchedCandidate); 
        } else {
          inventoryIpUnmatched += 1;
          const reverseNames = inventoryReverseNames.get(normalizedIp) || [];
          const shortCandidates = candidates.map(shortHostname).filter(Boolean);
          const hasHostname = candidates.length > 0;
          const hasAdHostname = shortCandidates.some((value) => names.has(value) || dnsShortNames.has(value) || dnsNames.has(value));
          let unmatchedReason: keyof typeof unmatchedReasonCounts;
          const ipResolvedInAdDns = computersByIp.has(normalizedIp);
          const reverseResolved = reverseNames.length > 0;
          const macConfirmedHostname = macClient?.agent_hostname ? normalizeHostname(macClient.agent_hostname) : "";
          const macConfirmedAdHostname = macConfirmedHostname
            ? names.has(shortHostname(macConfirmedHostname)) || dnsShortNames.has(shortHostname(macConfirmedHostname)) || dnsNames.has(macConfirmedHostname)
            : false;

          if (!hasHostname) {
            unmatchedReason = "noHostname";
            const adIpCandidatesForHost = adIpCandidates.get(normalizedIp) || new Set<string>();
            const rawAdIpCandidatesForHost = adRawIpv4Candidates.get(normalizedIp) || new Set<string>();
            const effectiveAdIpCandidates = rawAdIpCandidatesForHost.size === 1 ? rawAdIpCandidatesForHost : adIpCandidatesForHost;
            const adIpHasUniqueIdentity = effectiveAdIpCandidates.size === 1;
            const adIpHasConflict = effectiveAdIpCandidates.size > 1;
            const adIpMissing = effectiveAdIpCandidates.size === 0;
            const adDnsResolvable = Boolean(computersByIp.has(normalizedIp));
            if (adIpHasUniqueIdentity) noHostnameAdIpDiagnostics.adIpUnique += 1;
            else if (adIpHasConflict) noHostnameAdIpDiagnostics.adIpConflict += 1;
            else if (adIpMissing) noHostnameAdIpDiagnostics.adIpMissing += 1;
            if (adDnsResolvable) noHostnameAdIpDiagnostics.adDnsResolvable += 1;
            else noHostnameAdIpDiagnostics.adDnsMissing += 1;
            if (noHostnameAdIpDiagnostics.samples.length < 50) {
              const identities = Array.from(effectiveAdIpCandidates).join(",") || "-";
              noHostnameAdIpDiagnostics.samples.push(
                `IP=${normalizedIp} | AD-IP=${identities} | AD-IP-status=${adIpHasConflict ? "conflict" : adIpHasUniqueIdentity ? "unique" : "missing"} | AD-DNS=${adDnsResolvable ? "resolves" : "missing"} | type=${String(host?.device_type || "-")} | services=${String(host?.services || "-")}`
              );
            }
            if (noHostnameDiagnostics.length < 50) {
              noHostnameDiagnostics.push(
                `IP=${normalizedIp} | MAC=${hostMac || "-"} | username=${String(host?.username || "-")} | MAC-client=${String(macClient?.hostname || "-")} | IP-client=${String(ipClient?.hostname || "-")} | reverse=${reverseNames.join(",") || "-"} | method=${String(host.method || "-")}`
              );
              if (String(host?.username || "").trim()) {
                noHostnameWithUsername.total += 1;
                if (noHostnameWithUsername.samples.length < 20) {
                  noHostnameWithUsername.samples.push(
                    `IP=${normalizedIp} | username=${String(host.username).trim()} | services=${String(host.services || "-")} | diagnostics=${String(host.identity_diagnostics || "-")}`
                  );
                }
              }
            }
          } else if (!hasAdHostname && !macConfirmedAdHostname) {
            unmatchedReason = "hostnameNotInAd";
          } else if (adDnsServerResolved && !ipResolvedInAdDns && !reverseResolved) {
            unmatchedReason = "ipNotResolvedInAdDns";
          } else if (!reverseResolved && !ipResolvedInAdDns) {
            unmatchedReason = "dnsUnresolved";
          } else {
            unmatchedReason = "nonWindowsOrUnknown";
          }
          unmatchedReasonCounts[unmatchedReason] += 1;
          if (unmatchedReasonSamples[unmatchedReason].length < 10) unmatchedReasonSamples[unmatchedReason].push(`${normalizedIp} | ${candidates.join(",") || "-"}`);
          if (unmatchedSamples.length < 10) {
            const sample = `${host.ip} | ${candidates.join(" / ") || "بدون hostname"}`;
            if (!unmatchedSamples.includes(sample)) unmatchedSamples.push(sample);
          }
          if (unmatchedDiagnostics.length < 20) {
            const adByName = shortCandidates
              .map((value) => computerByName.get(value) || computerByDnsShort.get(value))
              .filter(Boolean)
              .map((computer) => String(computer.name || computer.dns_host_name || ""));
            const adByDns = candidates
              .map((value) => computerByDns.get(value))
              .filter(Boolean)
              .map((computer) => String(computer.name || computer.dns_host_name || ""));
            const details = [
              `IP=${normalizedIp || "-"}`,
              `host=${String(host.hostname || "-")}`,
              `reverse=${reverseNames.join(",") || "-"}`,
              `candidates=${candidates.join(",") || "-"}`,
              `AD-name=${adByName.join(",") || "-"}`,
              `AD-dns=${adByDns.join(",") || "-"}`,
              `mac=${String(host.mac || "-")}`,
              `method=${String(host.method || "-")}`,
              `type=${String(host.device_type || "-")}`
            ].join(" | ");
            if (!unmatchedDiagnostics.includes(details)) unmatchedDiagnostics.push(details);
          }
        }

        inventoryBySubnet.set(subnetKey, subnetStats);
        inventoryByDeviceType.set(deviceTypeKey, deviceStats);
        const adOsCandidate = candidates.map(shortHostname).find((value) => adOsByName.has(value));
        const adOs = adOsCandidate ? (adOsByName.get(adOsCandidate) || "").toLowerCase() : "";
        const deviceType = String(host.device_type || "unknown").trim().toLowerCase() || "unknown";
        const serviceText = String(host.services || "").toLowerCase();
        let classification = deviceType;
        if (adOs.includes("windows")) classification = "windows-ad";
        else if (deviceType === "printer" || serviceText.includes("printer")) classification = "printer";
        else if (deviceType === "linux-or-network" || serviceText.includes("ssh")) classification = "linux-network";
        else if (deviceType === "unknown") classification = adOs ? "ad-nonwindows" : "unknown";
        const hasWindowsEvidence = adOs.includes("windows") || deviceType === "windows" || serviceText.includes("microsoft") || serviceText.includes("rdp");
        const hasAdHostnameForDiagnostics = candidates
          .map(shortHostname)
          .some((value) => names.has(value) || dnsShortNames.has(value) || dnsNames.has(value));
        if (hasWindowsEvidence && !(ipMatch || hostnameMatch || dnsMatch)) {
          let reason = "outside-ad-or-unknown";
          if (host.hostname && !hasAdHostnameForDiagnostics && (forwardIps.length === 0 || !forwardIps.includes(normalizedIp))) {
            reason = "hostname-not-in-ad";
          } else if (forwardIps.length && !forwardIps.includes(normalizedIp)) {
            reason = "dns-ip-mismatch";
          } else if (adDnsServerResolved && !computersByIp.has(normalizedIp)) {
            reason = "not-resolved-in-ad-dns";
          }
          windowsUnmatchedDiagnostics.set(reason, (windowsUnmatchedDiagnostics.get(reason) || 0) + 1);
          if (windowsUnmatchedSamples.length < 50) {
            windowsUnmatchedSamples.push(
              `IP=${normalizedIp} | host=${host.hostname || "-"} | username=${String(host?.username || "-")} | type=${String(host?.device_type || "-")} | services=${String(host?.services || "-")} | diagnostics=${String(host?.identity_diagnostics || "-")} | reason=${reason}`
            );
          }
        }
        const classStats = inventoryClassificationDiagnostics.get(classification) || { total: 0, matches: 0, unmatched: 0 };
        classStats.total += 1;
        if (ipMatch || hostnameMatch || dnsMatch) classStats.matches += 1;
        else classStats.unmatched += 1;
        inventoryClassificationDiagnostics.set(classification, classStats);

        const candidateAdName = candidates.map(shortHostname).find((value) => adOsByName.has(value));
        if (candidateAdName) {
          const os = adOsByName.get(candidateAdName) || "unknown";
          const stats = inventoryAdOsDiagnostics.get(os) || { total: 0, matches: 0, unmatched: 0 };
          stats.total += 1;
          if (ipMatch || hostnameMatch || dnsMatch) stats.matches += 1;
          else stats.unmatched += 1;
          inventoryAdOsDiagnostics.set(os, stats);
        }
      }

      const subnetDiagnostics = Array.from(inventoryBySubnet.entries())
        .map(([subnet, stats]) => ({ subnet, ...stats }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 15);
      const deviceTypeDiagnostics = Array.from(inventoryByDeviceType.entries())
        .map(([deviceType, stats]) => ({ deviceType, ...stats }))
        .sort((a, b) => b.total - a.total);

      const inventoryIpSet = new Set(inventory.map((host: any) => String(host?.ip || "").trim()).filter(Boolean));
      const adIpv4Set = new Set<string>();
      let adIpv4InventoryOverlap = 0;
      let adIpv4OutsideInventory = 0;
      let adIpv4Reserved = 0;
      for (const computer of directoryComputers) {
        const ip = String(computer.ipv4_address || "").trim();
        if (!ip) continue;
        if (isReservedInventoryIp(ip)) {
          adIpv4Reserved += 1;
          continue;
        }
        adIpv4Set.add(ip);
      }
      for (const ip of adIpv4Set) {
        if (inventoryIpSet.has(ip)) adIpv4InventoryOverlap += 1;
        else adIpv4OutsideInventory += 1;
      }

      const adIpv4OverlapUnmatchedSamples: string[] = [];
      for (const host of inventory) {
        const ip = String(host?.ip || "").trim();
        if (!ip || isReservedInventoryIp(ip) || !adIpv4Set.has(ip) || computersByIp.has(ip)) continue;
        const raw = Array.from(adRawIpv4Candidates.get(ip) || []);
        const all = Array.from(adIpCandidates.get(ip) || []);
        const selected = raw.length === 1 ? raw : all;
        const identitiesWithRecords = selected.map((identity) => ({
          identity,
          byIdentity: Boolean(computerByIdentity.get(identity)),
          name: String(computerByIdentity.get(identity)?.name || ""),
          dnsHostName: String(computerByIdentity.get(identity)?.dns_host_name || "")
        }));
        adIpv4OverlapUnmatchedSamples.push(
          `IP=${ip} | rawAD=${raw.join(",") || "-"} | allAD=${all.join(",") || "-"} | selected=${selected.join(",") || "-"} | records=${identitiesWithRecords.map((x) => `${x.identity}=>${x.byIdentity ? "FOUND" : "MISSING"}`).join(",") || "-"} | host=${String(host?.hostname || "-")} | type=${String(host?.device_type || "-")}`
        );
        if (adIpv4OverlapUnmatchedSamples.length >= 50) break;
      }

      const adComputerIpv4Count = directoryComputers.filter((computer) => {
        const ip = String(computer.ipv4_address || "").trim();
        return Boolean(ip) && !isReservedInventoryIp(ip);
      }).length;
      const adComputerIpv4Samples = directoryComputers
        .filter((computer) => {
          const ip = String(computer.ipv4_address || "").trim();
          return Boolean(ip) && !isReservedInventoryIp(ip);
        })
        .slice(0, 20)
        .map((computer) => `${computer.name || computer.dns_host_name || "-"} -> ${String(computer.ipv4_address || "").trim()}`);

      const adComputerMultiIpDiagnostics = Array.from(adComputerIpMap.entries())
        .filter(([, ips]) => ips.size > 1)
        .sort((a, b) => b[1].size - a[1].size)
        .slice(0, 50)
        .map(([name, ips]) => ({ name, ips: Array.from(ips) }));
      const adComputerMultiIpCount = Array.from(adComputerIpMap.values()).filter((ips) => ips.size > 1).length;

      const adDnsIpConflictSamples = Array.from(adDnsIpConflicts.entries())
        .slice(0, 20)
        .map(([ip, values]) => `${ip} -> ${Array.from(values).filter(Boolean).join(" / ")}`);
      const adNameSamples = Array.from(names).slice(0, 10);
      const adDnsSamples = Array.from(dnsNames).slice(0, 10);

      await recordAdminAudit({actor:auditActor(request),action:"ad_computers_sync",resourceType:"directory_computers",details:{received:computers.length,persisted:statements.length,matchedInventory:matchedIps.size},sourceIp:auditIp(request)});
      return json({
        ok: true,
        synced: computers.length,
        persistedComputers: statements.length,
        directoryComputerRows: directoryComputers.length,
        rawComputerSamples,
        duplicateAdNames,
        adModuleDiagnostics,
        agentAdDiagnostics: Array.from(agentAdDiagnostics.values()).slice(0, 100),
        adNameSamples,
        adDnsSamples,
        matchedInventory: matchedIps.size,
        inventoryHosts: inventory.length,
        eligibleInventoryHosts,
        reservedInventoryHosts,
        inventoryHostsWithHostname: hostsWithHostname,
        hostnameMatches,
        dnsMatches,
        ipMatches,
        inventoryIpUnmatched,
        subnetDiagnostics,
        deviceTypeDiagnostics,
        windowsUnmatchedDiagnostics: Array.from(windowsUnmatchedDiagnostics.entries())
          .map(([reason, total]) => ({ reason, total }))
          .sort((a, b) => b.total - a.total),
        windowsUnmatchedSamples,
                inventoryClassificationDiagnostics: Array.from(inventoryClassificationDiagnostics.entries())
          .map(([classification, stats]) => ({ classification, ...stats }))
          .sort((a, b) => b.total - a.total),
                inventoryAdOsDiagnostics: Array.from(inventoryAdOsDiagnostics.entries())
          .map(([operatingSystem, stats]) => ({ operatingSystem, ...stats }))
          .sort((a, b) => b.total - a.total),
        adDnsServer,
        adDnsServerResolved,
        adComputerIpv4Count,
        adComputerIpv4Samples,
        adIpv4UniqueCount: adIpv4Set.size,
        adIpv4InventoryOverlap,
        adIpv4OutsideInventory,
        adIpv4Reserved,
        adIpv4OverlapUnmatchedSamples,
        adDnsWithName,
        adDnsSystemResolved,
        adDnsDirectResolved,
        adDnsUnresolved,
        adDnsResolutionSamples,
        matchMethodCounts,
        matchSamples,
        ipMatchConflicts,
        ipMatchConflictSamples,
        adDnsIpConflicts: adDnsIpConflicts.size,
        adDnsIpConflictSamples,
        adComputerMultiIpCount,
        adComputerMultiIpDiagnostics,
        inventoryDnsIpConflicts,
        inventoryDnsDiagnostics,
        identityConflicts,
        identityConflictSamples,
        macDiagnostics,
        macDiagnosticSamples,
        noHostnameDiagnostics,
        noHostnameWithUsername,
        noHostnameAdIpDiagnostics,
        unmatchedSamples,
        unmatchedDiagnostics,
        unmatchedReasonCounts,
        unmatchedReasonSamples,
        matchedSamples
      });
    }

    if (body?.action === "sync-users") {
      const users = await syncAdUsers();
      await initDb();

      const syncTime = new Date().toISOString();
      const statements = users
        .map((user: any) => {
          const username = String(user?.username || "").trim();
          if (!username) return null;
          const personnelId = String(user?.personnelId || user?.employeeNumber || "").trim();
          const storagePersonnelId = personnelId || "__ad_user__:" + username.toLowerCase();
          return {
            sql: "INSERT INTO directory_users(personnel_id,username,user_principal_name,display_name,first_name,last_name,department,title,email,distinguished_name,last_sync) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(personnel_id) DO UPDATE SET username=excluded.username,user_principal_name=excluded.user_principal_name,display_name=excluded.display_name,first_name=excluded.first_name,last_name=excluded.last_name,department=excluded.department,title=excluded.title,email=excluded.email,distinguished_name=excluded.distinguished_name,last_sync=excluded.last_sync",
            params: [storagePersonnelId, username, String(user?.userPrincipalName || ""), String(user?.displayName || ""), String(user?.firstName || ""), String(user?.lastName || ""), String(user?.department || ""), String(user?.title || ""), String(user?.email || ""), String(user?.distinguishedName || ""), syncTime]
          };
        })
        .filter(Boolean) as Array<{ sql: string; params: any[] }>;

      if (statements.length) {
        const cleanup = users
          .map((user: any) => String(user?.username || "").trim().toLowerCase())
          .filter(Boolean)
          .map((username) => ({
            sql: "DELETE FROM directory_users WHERE lower(trim(username))=? AND personnel_id NOT IN (SELECT personnel_id FROM directory_users WHERE lower(trim(username))=? ORDER BY last_sync DESC LIMIT 1)",
            params: [username, username]
          }));
        await transaction([...statements, ...cleanup]);
      }

      await recordAdminAudit({actor:auditActor(request),action:"ad_users_sync",resourceType:"directory_users",details:{received:users.length,persisted:statements.length},sourceIp:auditIp(request)});
      return json({ ok: true, synced: statements.length, total: users.length });
    }

    if (body?.action === "sync-user" && body?.personnelId) {
      const personnelId = String(body.personnelId).trim();
      const user = await lookupAdUserByPersonnel(personnelId);

      if (!user) {
        await recordAdminAudit({actor:auditActor(request),action:"ad_user_sync",resourceType:"directory_user",resourceId:personnelId,details:{found:false},sourceIp:auditIp(request)});
        return json({ ok: true, found: false, personnelId });
      }

      await initDb();
      await run(
        "INSERT INTO directory_users(personnel_id,username,user_principal_name,display_name,first_name,last_name,department,title,email,distinguished_name,last_sync) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(personnel_id) DO UPDATE SET username=excluded.username,user_principal_name=excluded.user_principal_name,display_name=excluded.display_name,first_name=excluded.first_name,last_name=excluded.last_name,department=excluded.department,title=excluded.title,email=excluded.email,distinguished_name=excluded.distinguished_name,last_sync=excluded.last_sync",
        [
          user.personnelId,
          user.username,
          user.userPrincipalName,
          user.displayName,
          user.firstName,
          user.lastName,
          user.department,
          user.title,
          user.email,
          user.distinguishedName,
          new Date().toISOString()
        ]
      );

      await recordAdminAudit({actor:auditActor(request),action:"ad_user_sync",resourceType:"directory_user",resourceId:personnelId,details:{found:true,username:user.username},sourceIp:auditIp(request)});
      return json({ ok: true, found: true, user });
    }

    if (body?.action === "sync-computer" && body?.computerName) {
      const computerName=String(body.computerName);
      const computer = await lookupAdComputer(computerName);
      await recordAdminAudit({actor:auditActor(request),action:"ad_computer_lookup",resourceType:"directory_computer",resourceId:computerName,details:{found:Boolean(computer)},sourceIp:auditIp(request)});
      return json({ ok: true, found: Boolean(computer), computer });
    }

    return json({ ok: false, error: "unsupported directory action" }, 400);
  } catch (error) {
    console.error("Active Directory sync failed", error);
    return json({
      ok: false,
      error: error instanceof Error ? error.message : "Active Directory sync failed"
    }, 500);
  }
}
