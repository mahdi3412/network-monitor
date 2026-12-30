// Node 24.15+ ships SQLite directly; no native addon or install script is required.
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";

const dataDir = path.join(process.cwd(), "data");
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, "network-monitor.db"));
// در نوشتن هم‌زمان heartbeat ایجنت‌ها به‌جای خطای SQLITE_BUSY تا ۵ ثانیه صبر کن
db.exec("PRAGMA busy_timeout=5000");
// Serialize operations so a transaction cannot interleave with another request.
let dbQueue: Promise<unknown> = Promise.resolve();
let initialization: Promise<void> | null = null;

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const current = dbQueue.then(operation, operation);
  dbQueue = current.then(() => undefined, () => undefined);
  return current;
}

function normalizeParams(params: any[]): any[] {
  // Match sqlite3's permissive binding behavior: absent values become SQL NULL,
  // and boolean flags are stored as SQLite integers.
  return params.map((value) => value === undefined ? null : typeof value === "boolean" ? Number(value) : value);
}

function rawAll<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  try {
    return Promise.resolve(db.prepare(sql).all(...normalizeParams(params)) as T[]);
  } catch (error) {
    return Promise.reject(error);
  }
}

function rawRun(sql: string, params: any[] = []): Promise<void> {
  try {
    db.prepare(sql).run(...normalizeParams(params));
    return Promise.resolve();
  } catch (error) {
    return Promise.reject(error);
  }
}

async function applySchemaMigration(version:string,operation:()=>Promise<void>):Promise<boolean>{
  await rawRun("BEGIN IMMEDIATE");
  try{
    // Re-check only after acquiring the write lock so concurrent startup processes cannot run one migration twice.
    const applied=await rawAll<any>("SELECT version FROM schema_migrations WHERE version=?",[version]);
    if(applied.length){await rawRun("COMMIT");return false;}
    await operation();
    await rawRun("INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)",[version,new Date().toISOString()]);
    await rawRun("COMMIT");
    return true;
  }catch(error){
    await rawRun("ROLLBACK").catch(()=>undefined);
    throw error;
  }
}

export function all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  return initDb().then(() => enqueue(() => rawAll<T>(sql, params)));
}

export function run(sql: string, params: any[] = []): Promise<void> {
  return initDb().then(() => enqueue(() => rawRun(sql, params)));
}

export function transaction(statements: Array<{ sql: string; params?: any[] }>): Promise<void> {
  return initDb().then(() => enqueue(async () => {
    await rawRun("BEGIN IMMEDIATE");
    try {
      for (const statement of statements) {
        await rawRun(statement.sql, statement.params || []);
      }
      await rawRun("COMMIT");
    } catch (error) {
      await rawRun("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }));
}

export function withTransaction<T>(operation:(tx:{all:<R=any>(sql:string,params?:any[])=>Promise<R[]>;run:(sql:string,params?:any[])=>Promise<void>;runWithId:(sql:string,params?:any[])=>Promise<number>})=>Promise<T>):Promise<T>{
  return initDb().then(()=>enqueue(async()=>{
    await rawRun("BEGIN IMMEDIATE");
    try{
      const result=await operation({
        all:<R=any>(sql:string,params:any[]=[])=>rawAll<R>(sql,params),
        run:(sql:string,params:any[]=[])=>rawRun(sql,params),
        runWithId:(sql:string,params:any[]=[])=>{
          try{return Promise.resolve(Number(db.prepare(sql).run(...normalizeParams(params)).lastInsertRowid));}
          catch(error){return Promise.reject(error);}
        }
      });
      await rawRun("COMMIT");
      return result;
    }catch(error){
      await rawRun("ROLLBACK").catch(()=>undefined);
      throw error;
    }
  }));
}

export function runWithId(sql: string, params: any[] = []): Promise<number> {
  return initDb().then(() => enqueue(() => {
    const result = db.prepare(sql).run(...normalizeParams(params));
    return Promise.resolve(Number(result.lastInsertRowid));
  }));
}

export function initDb(): Promise<void> {
  if (initialization) return initialization;
  initialization = enqueue(async () => {
  // WAL: خواندن داشبورد، نوشتن heartbeat را قفل نمی‌کند (برای ۱۰۰۰ کلاینت لازم است)
  await rawAll("PRAGMA journal_mode=WAL");
  await rawRun("PRAGMA synchronous=NORMAL");
  await rawRun("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");

  await rawRun(`CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT UNIQUE NOT NULL,
    ip TEXT,
    mac TEXT,
    hostname TEXT,
    username TEXT,
    first_name TEXT,
    last_name TEXT,
    personnel_id TEXT,
    os TEXT,
    os_version TEXT,
    cpu TEXT,
    ram_mb INTEGER,
    gateway TEXT,
    dns TEXT,
    adapter TEXT,
    agent_version TEXT,
    last_seen TEXT NOT NULL,
    created_at TEXT NOT NULL,
    api_key_hash TEXT
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS heartbeats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    ip TEXT,
    hostname TEXT,
    username TEXT,
    received_at TEXT NOT NULL,
    latency_ms INTEGER
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS network_scan_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    scanned_ranges INTEGER NOT NULL DEFAULT 0,
    discovered_hosts INTEGER NOT NULL DEFAULT 0,
    skipped_ranges INTEGER NOT NULL DEFAULT 0,
    error TEXT
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS network_scan_host_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL,
    identity_key TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    ip TEXT NOT NULL,
    mac TEXT,
    hostname TEXT,
    device_type TEXT,
    services TEXT NOT NULL DEFAULT '[]',
    subnet TEXT,
    detection_confidence REAL NOT NULL DEFAULT 0.1,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    UNIQUE(run_id, identity_key, ip)
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS network_scan_run_ranges (
    run_id INTEGER NOT NULL,
    subnet TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    PRIMARY KEY(run_id, subnet)
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS network_ranges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    subnet TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'observed',
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    UNIQUE(agent_id, subnet)
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS network_hosts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    ip TEXT NOT NULL,
    hostname TEXT,
    username TEXT,
    mac TEXT,
    adapter TEXT,
    subnet TEXT,
    method TEXT,
    identity_diagnostics TEXT,
    device_type TEXT,
    services TEXT,
    latency_ms INTEGER,
    reachable INTEGER NOT NULL,
    scanned_at TEXT NOT NULL,
    first_seen TEXT NOT NULL,
    last_seen TEXT NOT NULL,
    UNIQUE(agent_id, ip)
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS network_switches (
    switch_ip TEXT PRIMARY KEY,
    sys_name TEXT NOT NULL DEFAULT '',
    sys_descr TEXT NOT NULL DEFAULT '',
    sys_object_id TEXT NOT NULL DEFAULT '',
    vendor TEXT NOT NULL DEFAULT '',
    last_seen TEXT NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT '{}'
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS network_snmp_probes (
    ip TEXT PRIMARY KEY,
    subnet TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    last_attempt TEXT NOT NULL,
    sys_name TEXT NOT NULL DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}'
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS network_switch_ports (
    switch_ip TEXT NOT NULL,
    mac TEXT NOT NULL,
    bridge_port INTEGER NOT NULL,
    if_index INTEGER,
    port_name TEXT NOT NULL DEFAULT '',
    vlan_id INTEGER NOT NULL DEFAULT 0,
    observed_at TEXT NOT NULL,
    PRIMARY KEY(switch_ip, vlan_id, mac)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS network_vlans (
    switch_ip TEXT NOT NULL,
    vlan_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    observed_at TEXT NOT NULL,
    PRIMARY KEY(switch_ip, vlan_id)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS network_switch_neighbors (
    switch_ip TEXT NOT NULL,
    local_port TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL,
    remote_chassis_id TEXT NOT NULL DEFAULT '',
    remote_system_name TEXT NOT NULL DEFAULT '',
    remote_port_id TEXT NOT NULL DEFAULT '',
    remote_port_description TEXT NOT NULL DEFAULT '',
    observed_at TEXT NOT NULL,
    PRIMARY KEY(switch_ip, local_port, protocol, remote_chassis_id, remote_system_name)
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS telemetry_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    collected_at TEXT NOT NULL,
    cpu_percent REAL,
    memory_total_bytes INTEGER,
    memory_used_bytes INTEGER,
    disk_total_bytes INTEGER,
    disk_free_bytes INTEGER,
    disk_health TEXT,
    net_rx_bytes_sec REAL,
    net_tx_bytes_sec REAL,
    latency_ms REAL,
    packet_loss_percent REAL,
    service_status_json TEXT
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS network_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'info',
    title TEXT NOT NULL,
    description TEXT,
    agent_id TEXT,
    ip TEXT,
    created_at TEXT NOT NULL,
    acknowledged_at TEXT
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    metric TEXT NOT NULL,
    operator TEXT NOT NULL,
    threshold REAL NOT NULL,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    cooldown_seconds INTEGER NOT NULL DEFAULT 0,
    severity TEXT NOT NULL DEFAULT 'warning',
    enabled INTEGER NOT NULL DEFAULT 1,
    scope_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  const defaultRuleTime = new Date().toISOString();
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["agent-offline-5m","Agent بیش از ۵ دقیقه آفلاین","agent_offline_seconds",">",300,0,"critical",1,"{}",defaultRuleTime,defaultRuleTime]);

  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["inventory-stale-48h","Inventory بیش از ۴۸ ساعت به‌روز نشده","inventory_stale_hours",">",48,0,"warning",1,"{}",defaultRuleTime,defaultRuleTime]);
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["cpu-high","CPU بیش از ۹۰٪","cpu_percent",">",90,300,"warning",1,"{}",defaultRuleTime,defaultRuleTime]);
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["memory-high","RAM بیش از ۹۰٪","memory_percent",">",90,300,"warning",1,"{}",defaultRuleTime,defaultRuleTime]);
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["disk-low","فضای آزاد دیسک کمتر از ۱۰٪","disk_free_percent","<",10,60,"critical",1,"{}",defaultRuleTime,defaultRuleTime]);
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["agent-version-outdated","نسخه Agent پایین‌تر از حداقل پشتیبانی‌شده","agent_version_outdated","=",1,0,"warning",1,"{}",defaultRuleTime,defaultRuleTime]);
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["latency-high","تأخیر شبکه بیش از ۲۵۰ میلی‌ثانیه","latency_ms",">",250,180,"warning",1,"{}",defaultRuleTime,defaultRuleTime]);
  await rawRun("INSERT OR IGNORE INTO alert_rules(rule_key,name,metric,operator,threshold,duration_seconds,severity,enabled,scope_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ["packet-loss-high","Packet loss بیش از ۵٪","packet_loss_percent",">",5,180,"critical",1,"{}",defaultRuleTime,defaultRuleTime]);
  await applySchemaMigration("20261230_001_admin_audit_log",async()=>{
    await rawRun(`CREATE TABLE IF NOT EXISTS network_event_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,event_id INTEGER NOT NULL,action TEXT NOT NULL,
      previous_status TEXT,new_status TEXT NOT NULL,actor TEXT NOT NULL,details_json TEXT,created_at TEXT NOT NULL
    )`);
    await rawRun(`CREATE TABLE IF NOT EXISTS admin_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL,action TEXT NOT NULL,resource_type TEXT NOT NULL,
      resource_id TEXT,details_json TEXT NOT NULL DEFAULT '{}',source_ip TEXT,created_at TEXT NOT NULL
    )`);
    await rawRun("CREATE INDEX IF NOT EXISTS idx_admin_audit_time ON admin_audit_log(created_at DESC,id DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_admin_audit_actor ON admin_audit_log(actor,created_at DESC)");
  });
  await rawRun(`CREATE TABLE IF NOT EXISTS alert_rule_states (
    rule_id INTEGER NOT NULL,
    agent_id TEXT NOT NULL,
    triggered_since TEXT NOT NULL,
    event_id INTEGER,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(rule_id,agent_id)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS app_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);

  await applySchemaMigration("20261230_004_database_admin_users",async()=>{
    await rawRun(`CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,username TEXT NOT NULL UNIQUE COLLATE NOCASE,display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','operator','viewer')),
      is_active INTEGER NOT NULL DEFAULT 1,must_change_password INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL,last_login_at TEXT
    )`);
    await rawRun("CREATE INDEX IF NOT EXISTS idx_admin_users_active_role ON admin_users(is_active,role)");
  });
  await applySchemaMigration("20261230_005_admin_totp_mfa",async()=>{
    const columns=await rawAll<any>("PRAGMA table_info(admin_users)");
    if(!columns.some((column)=>column.name==="mfa_enabled"))await rawRun("ALTER TABLE admin_users ADD COLUMN mfa_enabled INTEGER NOT NULL DEFAULT 0");
    if(!columns.some((column)=>column.name==="mfa_secret_encrypted"))await rawRun("ALTER TABLE admin_users ADD COLUMN mfa_secret_encrypted TEXT");
    if(!columns.some((column)=>column.name==="mfa_pending_secret_encrypted"))await rawRun("ALTER TABLE admin_users ADD COLUMN mfa_pending_secret_encrypted TEXT");
    if(!columns.some((column)=>column.name==="mfa_recovery_codes_hash"))await rawRun("ALTER TABLE admin_users ADD COLUMN mfa_recovery_codes_hash TEXT");
  });

  // Canonical Asset Registry: an Agent is a collector identity, not the physical asset itself.
  await rawRun(`CREATE TABLE IF NOT EXISTS assets (
    asset_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    device_type TEXT NOT NULL DEFAULT 'unknown',
    lifecycle_status TEXT NOT NULL DEFAULT 'active',
    confidence REAL NOT NULL DEFAULT 0.1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  await applySchemaMigration("20261230_003_asset_merge_lifecycle",async()=>{
    const columns=await rawAll<any>("PRAGMA table_info(assets)");
    if(!columns.some((column)=>column.name==="merged_into_asset_id"))await rawRun("ALTER TABLE assets ADD COLUMN merged_into_asset_id TEXT");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_assets_merged_into ON assets(merged_into_asset_id)");
  });

  await rawRun(`CREATE TABLE IF NOT EXISTS asset_agent_links (
    asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL UNIQUE,
    link_reason TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1,
    linked_at TEXT NOT NULL,
    last_confirmed_at TEXT NOT NULL,
    PRIMARY KEY(asset_id,agent_id)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS asset_identifiers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
    identifier_type TEXT NOT NULL,
    identifier_value TEXT NOT NULL,
    normalized_value TEXT NOT NULL,
    source TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.5,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    UNIQUE(asset_id,identifier_type,normalized_value,source)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS asset_observations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id TEXT REFERENCES assets(asset_id) ON DELETE SET NULL,
    source_type TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    confidence REAL NOT NULL DEFAULT 0.1,
    resolution_status TEXT NOT NULL DEFAULT 'resolved',
    UNIQUE(source_type,source_ref,observed_at)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS asset_merge_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_asset_id TEXT NOT NULL,
    target_asset_id TEXT NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    evidence_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`);
  await rawRun("CREATE INDEX IF NOT EXISTS idx_assets_type_status ON assets(device_type,lifecycle_status,last_seen_at DESC)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_assets_last_seen ON assets(last_seen_at DESC)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_asset_identifiers_lookup ON asset_identifiers(identifier_type,normalized_value)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_asset_observations_asset_time ON asset_observations(asset_id,observed_at DESC)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_asset_observations_source ON asset_observations(source_type,source_ref)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_asset_agent_links_agent ON asset_agent_links(agent_id)");

  const canonicalMigration = "20261230_002_canonical_asset_registry";
  await applySchemaMigration(canonicalMigration,async()=>{
      const now = new Date().toISOString();
      // This migration runs before the legacy hardware-column compatibility block below.
      const canonicalClientColumns=await rawAll<any>("PRAGMA table_info(clients)");
      for(const [name,type] of [["serial_number","TEXT"],["manufacturer","TEXT"],["model","TEXT"]] as Array<[string,string]>) {
        if(!canonicalClientColumns.some((column)=>column.name===name))await rawRun(`ALTER TABLE clients ADD COLUMN ${name} ${type}`);
      }
      const existingClients = await rawAll<any>("SELECT agent_id,hostname,mac,serial_number,ip,manufacturer,model,os,last_seen,created_at FROM clients");
      const clientByMac = new Map<string,any[]>();
      for (const client of existingClients) {
        const assetId = "asset-agent:" + String(client.agent_id);
        const firstSeen = client.created_at || client.last_seen || now;
        const lastSeen = client.last_seen || now;
        const displayName = String(client.hostname || client.agent_id);
        await rawRun("INSERT OR IGNORE INTO assets(asset_id,display_name,device_type,lifecycle_status,confidence,first_seen_at,last_seen_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
          [assetId,displayName,"endpoint","active",1,firstSeen,lastSeen,firstSeen,lastSeen]);
        await rawRun("INSERT OR IGNORE INTO asset_agent_links(asset_id,agent_id,link_reason,confidence,linked_at,last_confirmed_at) VALUES(?,?,?,?,?,?)",
          [assetId,client.agent_id,"agent_identity",1,firstSeen,lastSeen]);
        const identifiers:Array<[string,unknown,string,number]> = [
          ["agent_id",client.agent_id,"agent",1],
          ["mac",client.mac,"agent",0.9],
          ["serial",client.serial_number,"agent",0.98],
          ["hostname",client.hostname,"agent",0.7],
          ["ip",client.ip,"agent",0.35]
        ];
        for (const [kind,value,source,confidence] of identifiers) {
          const raw=String(value||"").trim();
          if(!raw)continue;
          const normalized=kind==="mac"?raw.toLowerCase().replace(/[^0-9a-f]/g,""):raw.toLowerCase();
          if(!normalized)continue;
          await rawRun("INSERT OR IGNORE INTO asset_identifiers(asset_id,identifier_type,identifier_value,normalized_value,source,confidence,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)",
            [assetId,kind,raw,normalized,source,confidence,firstSeen,lastSeen]);
        }
        const mac=String(client.mac||"").toLowerCase().replace(/[^0-9a-f]/g,"");
        if(mac){const matches=clientByMac.get(mac)||[];matches.push(client);clientByMac.set(mac,matches);}
        await rawRun("INSERT OR IGNORE INTO asset_observations(asset_id,source_type,source_ref,observed_at,evidence_json,confidence,resolution_status) VALUES(?,?,?,?,?,?,?)",
          [assetId,"agent",String(client.agent_id),lastSeen,JSON.stringify({hostname:client.hostname||null,mac:client.mac||null,serial:client.serial_number||null}),1,"resolved"]);
      }
      // Ensure the discovery evidence columns exist before the legacy compatibility migration below.
      const canonicalHostColumns=await rawAll<any>("PRAGMA table_info(network_hosts)");
      const hostAdditions:Array<[string,string]>=[["device_vendor","TEXT"],["detection_confidence","REAL NOT NULL DEFAULT 0.1"],["evidence_json","TEXT NOT NULL DEFAULT '{}'"]];
      for(const [name,type] of hostAdditions) {
        if(!canonicalHostColumns.some((column)=>column.name===name))await rawRun(`ALTER TABLE network_hosts ADD COLUMN ${name} ${type}`);
      }
      const discoveredHosts=await rawAll<any>("SELECT id,ip,mac,hostname,device_type,device_vendor,subnet,method,detection_confidence,evidence_json,first_seen,last_seen FROM network_hosts");
      for (const host of discoveredHosts) {
        const mac=String(host.mac||"").toLowerCase().replace(/[^0-9a-f]/g,"");
        const matches=mac?clientByMac.get(mac)||[]:[];
        const linkedClient=matches.length===1?matches[0]:null;
        const assetId=linkedClient?"asset-agent:"+String(linkedClient.agent_id):"asset-network-host:"+String(host.id);
        const firstSeen=host.first_seen||host.last_seen||now;
        const lastSeen=host.last_seen||host.first_seen||now;
        if(!linkedClient)await rawRun("INSERT OR IGNORE INTO assets(asset_id,display_name,device_type,lifecycle_status,confidence,first_seen_at,last_seen_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
          [assetId,String(host.hostname||host.ip||("Discovered device "+host.id)),String(host.device_type||"unknown"),"active",Math.max(0,Math.min(1,Number(host.detection_confidence)||0.1)),firstSeen,lastSeen,firstSeen,lastSeen]);
        const evidence={ip:host.ip||null,mac:host.mac||null,hostname:host.hostname||null,vendor:host.device_vendor||null,subnet:host.subnet||null,method:host.method||null,deviceType:host.device_type||null,sourceAgentId:host.agent_id||null,details:host.evidence_json||null};
        await rawRun("INSERT OR IGNORE INTO asset_observations(asset_id,source_type,source_ref,observed_at,evidence_json,confidence,resolution_status) VALUES(?,?,?,?,?,?,?)",
          [assetId,"network_discovery",String(host.id),lastSeen,JSON.stringify(evidence),Math.max(0,Math.min(1,Number(host.detection_confidence)||0.1)),linkedClient?"matched_by_unique_mac":"unmatched"]);
        for(const [kind,value,confidence] of [["mac",host.mac,linkedClient?0.9:0.65],["hostname",host.hostname,0.65],["ip",host.ip,0.35]] as Array<[string,unknown,number]>) {
          const raw=String(value||"").trim();if(!raw)continue;
          const normalized=kind==="mac"?raw.toLowerCase().replace(/[^0-9a-f]/g,""):raw.toLowerCase();
          if(!normalized)continue;
          await rawRun("INSERT OR IGNORE INTO asset_identifiers(asset_id,identifier_type,identifier_value,normalized_value,source,confidence,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?)",
            [assetId,kind,raw,normalized,"network_discovery",confidence,firstSeen,lastSeen]);
        }
        await rawRun("UPDATE assets SET last_seen_at=CASE WHEN last_seen_at<? THEN ? ELSE last_seen_at END,updated_at=? WHERE asset_id=?",
          [lastSeen,lastSeen,now,assetId]);
      }
  });

  await rawRun(`CREATE TABLE IF NOT EXISTS directory_computers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    dns_host_name TEXT,
    ipv4_address TEXT,
    operating_system TEXT,
    operating_system_version TEXT,
    description TEXT,
    managed_by TEXT,
    distinguished_name TEXT,
    last_sync TEXT NOT NULL
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS directory_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personnel_id TEXT UNIQUE NOT NULL,
    username TEXT,
    user_principal_name TEXT,
    display_name TEXT,
    first_name TEXT,
    last_name TEXT,
    department TEXT,
    title TEXT,
    email TEXT,
    distinguished_name TEXT,
    last_sync TEXT NOT NULL
  )`);

  // Detailed endpoint inventory is stored separately from heartbeat rows.
  await rawRun(`CREATE TABLE IF NOT EXISTS hardware_inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    component_type TEXT NOT NULL,
    component_key TEXT NOT NULL,
    name TEXT,
    manufacturer TEXT,
    model TEXT,
    serial_number TEXT,
    version TEXT,
    capacity_bytes INTEGER,
    details_json TEXT NOT NULL DEFAULT '{}',
    collected_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(agent_id, component_type, component_key)
  )`);

  await rawRun(`CREATE TABLE IF NOT EXISTS software_inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    software_key TEXT NOT NULL,
    name TEXT NOT NULL,
    version TEXT,
    publisher TEXT,
    install_date TEXT,
    architecture TEXT,
    install_location TEXT,
    source TEXT,
    latest_version TEXT,
    is_outdated INTEGER NOT NULL DEFAULT 0,
    collected_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(agent_id, software_key)
  )`);

  // Optional FTS5 trigram index accelerates substring search (3+ characters).
  // Keep the ordinary LIKE path as a compatibility fallback when FTS5/trigram is unavailable.
  try {
    const ftsTable = await rawAll<any>("SELECT name FROM sqlite_master WHERE type='table' AND name='software_inventory_fts'");
    if (!ftsTable.length) {
      await rawRun("CREATE VIRTUAL TABLE software_inventory_fts USING fts5(name,version,publisher,content='software_inventory',content_rowid='id',tokenize='trigram')");
      await rawRun("INSERT INTO software_inventory_fts(software_inventory_fts) VALUES('rebuild')");
    }
    await rawRun(`CREATE TRIGGER IF NOT EXISTS software_inventory_fts_ai AFTER INSERT ON software_inventory BEGIN
      INSERT INTO software_inventory_fts(rowid,name,version,publisher) VALUES(new.id,new.name,new.version,new.publisher);
    END`);
    await rawRun(`CREATE TRIGGER IF NOT EXISTS software_inventory_fts_ad AFTER DELETE ON software_inventory BEGIN
      INSERT INTO software_inventory_fts(software_inventory_fts,rowid,name,version,publisher) VALUES('delete',old.id,old.name,old.version,old.publisher);
    END`);
    await rawRun(`CREATE TRIGGER IF NOT EXISTS software_inventory_fts_au AFTER UPDATE ON software_inventory BEGIN
      INSERT INTO software_inventory_fts(software_inventory_fts,rowid,name,version,publisher) VALUES('delete',old.id,old.name,old.version,old.publisher);
      INSERT INTO software_inventory_fts(rowid,name,version,publisher) VALUES(new.id,new.name,new.version,new.publisher);
    END`);
  } catch (error) {
    console.warn("software FTS5 trigram index unavailable; using LIKE search", error);
  }

  await rawRun(`CREATE TABLE IF NOT EXISTS software_version_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    publisher TEXT NOT NULL DEFAULT '',
    name_key TEXT NOT NULL,
    publisher_key TEXT NOT NULL DEFAULT '',
    latest_version TEXT NOT NULL,
    notes TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(name_key,publisher_key)
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS software_publisher_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    publisher_name TEXT NOT NULL,
    publisher_key TEXT NOT NULL UNIQUE,
    source TEXT,
    notes TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS monitoring_targets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    host TEXT NOT NULL,
    port INTEGER,
    query_name TEXT,
    interval_seconds INTEGER NOT NULL DEFAULT 60,
    timeout_ms INTEGER NOT NULL DEFAULT 3000,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS monitoring_probe_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_id INTEGER NOT NULL,
    checked_at TEXT NOT NULL,
    success INTEGER NOT NULL,
    latency_ms REAL,
    packet_loss_percent REAL,
    error_message TEXT
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS hardware_change_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    component_type TEXT NOT NULL,
    component_key TEXT NOT NULL,
    change_type TEXT NOT NULL,
    old_value_json TEXT,
    new_value_json TEXT,
    detected_at TEXT NOT NULL
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS software_change_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id TEXT NOT NULL,
    software_identity TEXT NOT NULL,
    change_type TEXT NOT NULL,
    software_name TEXT NOT NULL,
    old_version TEXT,
    new_version TEXT,
    old_value_json TEXT,
    new_value_json TEXT,
    detected_at TEXT NOT NULL
  )`);
  await rawRun(`CREATE TABLE IF NOT EXISTS endpoint_inventory_syncs (
    agent_id TEXT NOT NULL,
    inventory_type TEXT NOT NULL,
    collected_at TEXT NOT NULL,
    item_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(agent_id, inventory_type)
  )`);

  await applySchemaMigration("20261230_006_legacy_compatibility_columns",async()=>{
    const alertCooldownColumns=await rawAll<any>("PRAGMA table_info(alert_rules)");
    if(!alertCooldownColumns.some((column)=>column.name==="cooldown_seconds"))await rawRun("ALTER TABLE alert_rules ADD COLUMN cooldown_seconds INTEGER NOT NULL DEFAULT 0");
    const softwareColumns = await rawAll<any>("PRAGMA table_info(software_inventory)");
    if (!softwareColumns.some((column) => column.name === "latest_version")) await rawRun("ALTER TABLE software_inventory ADD COLUMN latest_version TEXT");
    if (!softwareColumns.some((column) => column.name === "is_outdated")) await rawRun("ALTER TABLE software_inventory ADD COLUMN is_outdated INTEGER NOT NULL DEFAULT 0");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_software_outdated ON software_inventory(is_outdated,lower(name))");
    const serviceTelemetryColumns = await rawAll<any>("PRAGMA table_info(telemetry_samples)");
    if (!serviceTelemetryColumns.some((column) => column.name === "service_status_json")) await rawRun("ALTER TABLE telemetry_samples ADD COLUMN service_status_json TEXT");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_monitoring_targets_enabled ON monitoring_targets(enabled,interval_seconds)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_probe_results_target_time ON monitoring_probe_results(target_id,checked_at DESC)");
      await rawRun("CREATE INDEX IF NOT EXISTS idx_hardware_history_agent_time ON hardware_change_history(agent_id,detected_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_software_history_agent_time ON software_change_history(agent_id,detected_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_software_history_name ON software_change_history(lower(software_name),detected_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_software_catalog_key ON software_version_catalog(name_key,publisher_key)");

    const telemetryColumns = await rawAll<any>("PRAGMA table_info(telemetry_samples)");
    if (!telemetryColumns.some((column) => column.name === "disk_health")) await rawRun("ALTER TABLE telemetry_samples ADD COLUMN disk_health TEXT");

    const eventColumns = await rawAll<any>("PRAGMA table_info(network_events)");
    const eventAdditions: Array<[string,string]> = [
      ["status", "TEXT NOT NULL DEFAULT 'New'"],
      ["dedupe_key", "TEXT"],
      ["occurrence_count", "INTEGER NOT NULL DEFAULT 1"],
      ["resolved_at", "TEXT"],
      ["suppressed_until", "TEXT"],
      ["updated_at", "TEXT"]
    ];
    for (const [name,type] of eventAdditions) {
      if (!eventColumns.some((column) => column.name === name)) await rawRun(`ALTER TABLE network_events ADD COLUMN ${name} ${type}`);
    }
    await rawRun("UPDATE network_events SET status=CASE WHEN acknowledged_at IS NOT NULL THEN 'Acknowledged' ELSE COALESCE(status,'New') END");
    await rawRun("UPDATE network_events SET updated_at=COALESCE(updated_at,created_at)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_events_status ON network_events(status,created_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_event_audit_event_time ON network_event_audit(event_id,created_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_events_dedupe ON network_events(dedupe_key,status)");

    const clients = await rawAll<any>("PRAGMA table_info(clients)");
    if (!clients.some((column) => column.name === "api_key_hash")) {
      await rawRun("ALTER TABLE clients ADD COLUMN api_key_hash TEXT");
    }

    // ستون‌های مشخصات سخت‌افزار (ارسالی از Agent)
    const hardwareColumns: Array<[string, string]> = [
      ["manufacturer", "TEXT"],
      ["model", "TEXT"],
      ["serial_number", "TEXT"],
      ["bios_version", "TEXT"],
      ["last_boot", "TEXT"],
      ["disk_total_gb", "REAL"],
      ["disk_free_gb", "REAL"],
      ["domain", "TEXT"],
      ["domain_joined", "INTEGER"]
    ];
    for (const [name, type] of hardwareColumns) {
      if (!clients.some((column) => column.name === name)) {
        await rawRun(`ALTER TABLE clients ADD COLUMN ${name} ${type}`);
      }
    }

    const heartbeats = await rawAll<any>("PRAGMA table_info(heartbeats)");
    if (!heartbeats.some((column) => column.name === "latency_ms")) {
      await rawRun("ALTER TABLE heartbeats ADD COLUMN latency_ms INTEGER");
    }

    const directoryComputers = await rawAll<any>("PRAGMA table_info(directory_computers)");
    if (!directoryComputers.some((column) => column.name === "ipv4_address")) {
      await rawRun("ALTER TABLE directory_computers ADD COLUMN ipv4_address TEXT");
    }

    const networkHosts = await rawAll<any>("PRAGMA table_info(network_hosts)");
    const additions: string[] = [];

    if (!networkHosts.some((column) => column.name === "username")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN username TEXT");
    }
    if (!networkHosts.some((column) => column.name === "mac")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN mac TEXT");
    }
    if (!networkHosts.some((column) => column.name === "adapter")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN adapter TEXT");
    }
    if (!networkHosts.some((column) => column.name === "subnet")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN subnet TEXT");
    }
    if (!networkHosts.some((column) => column.name === "method")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN method TEXT");
    }
    if (!networkHosts.some((column) => column.name === "identity_diagnostics")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN identity_diagnostics TEXT");
    }
    if (!networkHosts.some((column) => column.name === "device_type")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN device_type TEXT");
    }
    if (!networkHosts.some((column) => column.name === "services")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN services TEXT");
    }
    if (!networkHosts.some((column) => column.name === "first_seen")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN first_seen TEXT");
    }
    if (!networkHosts.some((column) => column.name === "last_seen")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN last_seen TEXT");
    }
    if (!networkHosts.some((column) => column.name === "missed_scans")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN missed_scans INTEGER NOT NULL DEFAULT 0");
    }
    if (!networkHosts.some((column) => column.name === "device_vendor")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN device_vendor TEXT");
    }
    if (!networkHosts.some((column) => column.name === "detection_confidence")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN detection_confidence REAL NOT NULL DEFAULT 0.1");
    }
    if (!networkHosts.some((column) => column.name === "evidence_json")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN evidence_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!networkHosts.some((column) => column.name === "identity_key")) {
      additions.push("ALTER TABLE network_hosts ADD COLUMN identity_key TEXT");
    }
    for (const sql of additions) await rawRun(sql);
    await rawRun("UPDATE network_hosts SET first_seen=COALESCE(first_seen, scanned_at), last_seen=COALESCE(last_seen, scanned_at)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_hosts_last_seen ON network_hosts(last_seen)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_events_created_at ON network_events(created_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_telemetry_agent_time ON telemetry_samples(agent_id,collected_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_telemetry_time ON telemetry_samples(collected_at)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_events_acknowledged ON network_events(acknowledged_at,created_at DESC)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_alert_rules_enabled ON alert_rules(enabled,metric)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_alert_rule_states_agent ON alert_rule_states(agent_id,updated_at)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_scan_runs_started_at ON network_scan_runs(started_at)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_scan_host_snapshots_run ON network_scan_host_snapshots(run_id,identity_key)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_scan_run_ranges_run ON network_scan_run_ranges(run_id,status)");
    await rawRun("CREATE INDEX IF NOT EXISTS idx_network_hosts_subnet_last_seen ON network_hosts(subnet,last_seen)");
  });
  await rawRun("CREATE INDEX IF NOT EXISTS idx_network_hosts_mac ON network_hosts(mac)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_network_hosts_identity_key ON network_hosts(identity_key)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_switch_ports_mac ON network_switch_ports(mac)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_snmp_probes_attempt ON network_snmp_probes(last_attempt,status)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_switch_ports_switch ON network_switch_ports(switch_ip,vlan_id)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_switch_neighbors_name ON network_switch_neighbors(remote_system_name)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_network_ranges_last_seen ON network_ranges(last_seen)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_directory_users_username ON directory_users(username)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_directory_computers_dns ON directory_computers(dns_host_name)");

  // ایندکس‌های لازم برای ۱۰۰۰ کلاینت
  await rawRun("CREATE INDEX IF NOT EXISTS idx_heartbeats_received_at ON heartbeats(received_at)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_heartbeats_agent_received ON heartbeats(agent_id,received_at DESC)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_clients_last_seen ON clients(last_seen)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_clients_ip ON clients(ip)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_clients_mac ON clients(mac)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_clients_hostname ON clients(hostname)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_clients_personnel ON clients(personnel_id)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_hardware_inventory_agent_type ON hardware_inventory(agent_id,component_type)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_inventory_agent_name ON software_inventory(agent_id,name)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_inventory_name_version ON software_inventory(name,version)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_publisher_architecture ON software_inventory(lower(publisher),architecture)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_publisher_architecture_exact ON software_inventory(publisher,architecture)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_install_date ON software_inventory(install_date)");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_collected_at ON software_inventory(collected_at DESC)");
  // Match the normalized date expressions used by the global software inventory filters.
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_install_date_normalized ON software_inventory((CASE WHEN length(install_date)=8 THEN substr(install_date,1,4)||'-'||substr(install_date,5,2)||'-'||substr(install_date,7,2) ELSE substr(COALESCE(install_date,''),1,10) END))");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_collected_date ON software_inventory(substr(collected_at,1,10))");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_agent_publisher ON software_inventory(agent_id,lower(publisher))");
  await rawRun("CREATE INDEX IF NOT EXISTS idx_software_publisher_catalog_key ON software_publisher_catalog(publisher_key,enabled)");
  // heartbeat با lower(username)=lower(?) جستجو می‌کند؛ ایندکس معمولی روی username استفاده نمی‌شود
  await rawRun("CREATE INDEX IF NOT EXISTS idx_directory_users_username_lower ON directory_users(lower(username))");

  });
  initialization = initialization.catch((error) => {
    initialization = null;
    throw error;
  });
  return initialization;
}
