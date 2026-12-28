export type ProbeResult = { ip: string; latencyMs: number | null };

export type DeviceEvidence = {
  method?: string;
  hostname?: string;
  mac?: string;
  vendor?: string;
  services?: string[];
  gateway?: boolean;
  directoryOperatingSystem?: string;
  directoryDescription?: string;
  snmp?: boolean;
  mdnsServices?: string[];
};

export type DeviceClassification = {
  deviceType: string;
  confidence: number;
  vendor: string;
  evidence: string[];
};

// ICMP may be blocked while a host still answers ARP. Only consider IPs that
// were actually probed in this batch, so cached neighbours outside the batch
// cannot be reported as fresh discoveries.
export function mergeProbeResultsWithArp(
  results: ProbeResult[],
  arp: Map<string, string>
): ProbeResult[] {
  const alive = new Map<string, ProbeResult>();
  for (const result of results) {
    if (result.latencyMs !== null || arp.has(result.ip)) alive.set(result.ip, result);
  }
  return Array.from(alive.values());
}

const OUI_VENDORS: Record<string, string> = {
  "00000c": "Cisco", "000142": "Cisco", "001018": "Broadcom",
  "001b63": "Apple", "3c0754": "Apple", "f0d1a9": "Apple",
  "001e4f": "Dell", "14feb5": "Dell", "b083fe": "Dell",
  "001b21": "Intel", "3c970e": "Intel", "a4c3f0": "Intel",
  "001e68": "ASUSTek", "2c4d54": "ASUSTek",
  "001e8c": "Hewlett Packard", "3c4a92": "Hewlett Packard", "9c8e99": "Hewlett Packard",
  "001ba9": "HP Enterprise", "ecb1d7": "HP Enterprise",
  "001d7e": "Brother", "0024be": "Brother",
  "0024e8": "Canon", "a4d18c": "Canon",
  "001c26": "Epson", "ac1826": "Epson",
  "000ae4": "TP-Link", "50c7bf": "TP-Link", "ec086b": "TP-Link",
  "00156d": "Ubiquiti", "0418d6": "Ubiquiti", "f09fc2": "Ubiquiti",
  "000b86": "Aruba Networks", "6cf37f": "Aruba Networks",
  "001a2b": "Hikvision", "c056e3": "Hikvision",
  "0026b9": "Axis Communications", "accc8e": "Axis Communications",
  "001132": "Synology", "0011d8": "QNAP",
  "000c29": "VMware", "005056": "VMware", "00155d": "Microsoft Hyper-V",
  "080027": "VirtualBox", "000569": "VMware"
};

export function stableMacIdentity(mac: string): string {
  const normalized = String(mac || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  if (normalized.length !== 12 || /^0+$/.test(normalized) || /^f+$/.test(normalized)) return "";
  const first = parseInt(normalized.slice(0, 2), 16);
  if ((first & 3) !== 0) return "";
  return normalized;
}

export function lookupMacVendor(mac: string): string {
  const normalized = String(mac || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  if (stableMacIdentity(mac) !== normalized) return "";
  return OUI_VENDORS[normalized.slice(0, 6)] || "";
}

export function classifyDevice(evidence: DeviceEvidence): DeviceClassification {
  const services = new Set((evidence.services || []).map((s) => String(s).toLowerCase()));
  const hostname = String(evidence.hostname || "").toLowerCase();
  const os = String(evidence.directoryOperatingSystem || "").toLowerCase();
  const description = String(evidence.directoryDescription || "").toLowerCase();
  const vendor = evidence.vendor || lookupMacVendor(evidence.mac || "");
  const facts: string[] = [];
  const score = (type: string, confidence: number, ...items: string[]) => ({
    deviceType: type, confidence, vendor, evidence: [...facts, ...items]
  });

  if (evidence.gateway) return score("router", 0.98, "default-gateway");
  if (/firewall|fortigate|paloalto|sonicwall|checkpoint/.test(hostname) || /firewall/.test(description)) return score("firewall", 0.86, "firewall-hostname-or-description");
  if (/access[-_ ]?point|(^|[-_.])ap([-_.]|$)/.test(hostname)) return score("access_point", 0.82, "access-point-hostname");
  if (/switch|sw[-_]/.test(hostname)) return score("switch", 0.8, "switch-hostname");
  if (/windows server/.test(os)) return score("windows_server", 0.98, "active-directory-os");
  if (/windows/.test(os)) return score("workstation", 0.92, "active-directory-os");
  if (/linux|ubuntu|debian|red hat|centos|suse/.test(os)) return score("linux_server", 0.9, "active-directory-os");
  if (/netbios/i.test(evidence.method || "")) return score("workstation", 0.62, "netbios-host-identity");

  if (services.has("printer") || services.has("ipp") || services.has("lpd")) {
    const network = services.has("ipp") || services.has("lpd");
    return score(network ? "network_printer" : "printer", services.has("printer") ? 0.9 : 0.78, "printer-service");
  }
  if (services.has("rtsp") || /(^|[-_.])(camera|cam|nvr|dvr)([-_.]|$)/.test(hostname) || /camera|nvr|dvr/.test(description)) {
    return score("camera_nvr", services.has("rtsp") ? 0.88 : 0.66, "camera-indicator");
  }
  if (services.has("sip")) return score("ip_phone", 0.72, "sip-service");
  if (services.has("nas") || /synology|qnap/.test(vendor.toLowerCase()) || services.has("smb") && /nas|storage/.test(hostname)) {
    return score("nas_storage", 0.82, "storage-indicator");
  }
  if (services.has("snmp") && /cisco|ubiquiti|aruba|hewlett|tp-link|juniper|fortinet/.test(vendor.toLowerCase())) {
    return score("switch", 0.76, "snmp-and-network-vendor");
  }
  if (services.has("rdp") || services.has("smb") || services.has("rpc")) {
    return score("workstation", services.has("rdp") && services.has("smb") ? 0.78 : 0.64, "windows-service-signature");
  }
  if (services.has("ssh")) return score("linux_server", 0.58, "ssh-service");
  if (/vmware|virtualbox|hyper-v/.test(vendor.toLowerCase())) return score("virtual_machine", 0.72, "virtualization-oui");
  if (/printer|print/.test(hostname)) return score("printer", 0.52, "hostname-keyword");
  if (evidence.mdnsServices?.some((s) => /_ipp|_printer/.test(s))) return score("network_printer", 0.72, "mdns-printer-service");
  if (evidence.mdnsServices?.some((s) => /_airplay|_companion-link|_googlecast|_androidtv/.test(s)) || /iphone|ipad|android/.test(hostname)) return score("mobile_device", 0.72, "mobile-mdns-or-hostname");
  if (/laptop|notebook/.test(hostname + " " + description)) return score("laptop", 0.72, "laptop-hostname-or-description");
  if (evidence.mdnsServices?.length) return score("unknown", 0.35, "mdns-service-advertisement");
  if (vendor) return score("unknown", 0.25, "mac-vendor-only");
  return score("unknown", 0.1, "insufficient-evidence");
}

export function mergeHostIdentity<T extends { ip: string; mac?: string | null; agent_id?: string | null; last_seen?: string | null }>(hosts: T[]): T[] {
  const byIdentity = new Map<string, T>();
  for (const host of hosts) {
    const mac = stableMacIdentity(host.mac || "");
    const key = mac ? "mac:" + mac : host.agent_id ? "agent:" + host.agent_id : "ip:" + host.ip;
    const current = byIdentity.get(key);
    if (!current || Date.parse(host.last_seen || "") >= Date.parse(current.last_seen || "")) byIdentity.set(key, host);
  }
  return Array.from(byIdentity.values());
}

export type ServiceVersionEvidence = {
  name: string;
  port: number;
  product: string;
  version: string;
  banner: string;
};

export function parseServiceBanner(name: string, port: number, value: string): ServiceVersionEvidence {
  const banner = String(value || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim().slice(0, 512);
  const service = name.toUpperCase();
  let product = "";
  let version = "";
  if (service === "SSH") {
    const token = banner.match(/^SSH-\d(?:\.\d)?-([^\s]+)/i)?.[1] || "";
    const parts = token.split("_");
    const last = parts[parts.length - 1] || "";
    if (parts.length > 1 && /^\d/.test(last)) {
      product = parts.slice(0, -1).join(" ");
      version = last;
    } else product = token.replace(/_/g, " ");
  } else if (["HTTP", "HTTP-ALT", "HTTPS", "HTTPS-ALT", "WINRM", "WINRMS", "IPP"].includes(service)) {
    const server = banner.match(/^Server:\s*([^\r\n]+)/im)?.[1]?.trim() || "";
    const match = server.match(/^([A-Za-z][A-Za-z0-9._-]*)\/([0-9][A-Za-z0-9._+-]*)/);
    if (match) { product = match[1]; version = match[2]; }
    const tlsVersion = banner.match(/\bTLSv?([0-9.]+)/i)?.[1] || "";
    if (tlsVersion) { product = "TLS"; version = tlsVersion; }
    if (!product && /subjectCN=/i.test(banner)) product = "TLS certificate";
  } else if (service === "FTP") {
    const match = banner.match(/\b(vsftpd|ProFTPD|Pure-FTPd|FileZilla Server|Microsoft FTP Service)(?:[ /_-]+([0-9][\w.+-]*))?/i);
    if (match) { product = match[1]; version = match[2] || ""; }
  } else if (service === "SMTP") {
    const match = banner.match(/\b(Postfix|Exim|Sendmail|OpenSMTPD|Haraka|Microsoft ESMTP)\b(?:[ /_-]+([0-9][\w.+-]*))?/i);
    if (match) { product = match[1]; version = match[2] || ""; }
  } else if (service === "POP3" || service === "IMAP") {
    const match = banner.match(/\b(Dovecot|Courier|Cyrus|Microsoft Exchange)\b(?:[ /_-]+([0-9][\w.+-]*))?/i);
    if (match) { product = match[1]; version = match[2] || ""; }
  } else if (service === "MYSQL") {
    const match = banner.match(/(?:^|\s)(\d+\.\d+\.\d+[A-Za-z0-9._-]*)/);
    if (match) { product = /mariadb/i.test(banner) ? "MariaDB" : "MySQL-compatible"; version = match[1]; }
  } else if (service === "REDIS") {
    const match = banner.match(/redis_version:([0-9][0-9A-Za-z.+-]*)/i);
    if (match) { product = "Redis"; version = match[1]; }
  } else if (service === "TELNET") {
    const match = banner.match(/\b(FreeBSD|OpenBSD|Linux|Windows NT|Cisco IOS|MikroTik)\b(?:[ /_-]+([0-9][\w.+-]*))?/i);
    if (match) { product = match[1]; version = match[2] || ""; }
  } else if (service === "LDAP") {
    const vendor = banner.match(/vendorName[:=]\s*([^\r\n]+)/i)?.[1]?.trim();
    const release = banner.match(/vendorVersion[:=]\s*([^\r\n]+)/i)?.[1]?.trim();
    if (vendor) product = vendor;
    if (release) version = release;
  } else if (service === "SIP") {
    const server = banner.match(/^(?:Server|User-Agent):\s*([^\r\n]+)/im)?.[1]?.trim() || "";
    const match = server.match(/^(Asterisk|FreeSWITCH|Kamailio|OpenSIPS|Cisco[^\s]*|Mitel[^\s]*)(?:[ /_-]+([0-9][\w.+-]*))?/i);
    if (match) { product = match[1]; version = match[2] || ""; }
  }
  return { name, port, product, version, banner: banner.slice(0, 160) };
}

export function preserveServiceVersionEvidence(
  previous: unknown,
  current: ServiceVersionEvidence[],
  serviceProbeRan: boolean
): ServiceVersionEvidence[] {
  if (serviceProbeRan) return current;
  return Array.isArray(previous) ? previous as ServiceVersionEvidence[] : [];
}
