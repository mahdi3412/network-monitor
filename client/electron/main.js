const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const os = require("os");
const fs = require("fs");
const crypto = require("crypto");
const { execFile } = require("child_process");
const dns = require("dns");

// نسخه از client/package.json خوانده می‌شود (نسخه فایل exe هم از همین‌جاست)
let AGENT_VERSION = "2.0.0";
try { AGENT_VERSION = require("../package.json").version || AGENT_VERSION; } catch {}

const hiddenMode = process.argv.includes("--hidden");
// بدون پنجره، شتاب‌دهنده گرافیکی لازم نیست و مصرف منابع را کم می‌کند
if (hiddenMode) app.disableHardwareAcceleration();

// پوشه مشترک کل سیستم (همه کاربران ویندوز): شناسه و کلید ایجنت و تنظیمات سراسری.
// با این کار هر کامپیوتر فقط یک رکورد دارد، حتی اگر چند کاربر لاگین کنند.
// اسکریپت نصب این پوشه را با دسترسی لازم می‌سازد؛ اگر قابل نوشتن نبود از پوشه کاربر استفاده می‌شود.
const machineDir = process.env.ProgramData ? path.join(process.env.ProgramData, "NetworkMonitor") : "";
const userDir = app.getPath("userData");
const userConfigPath = path.join(userDir, "config.json");
const machineConfigPath = machineDir ? path.join(machineDir, "config.json") : "";

let cachedStateDir = null;
function stateDir() {
  if (cachedStateDir) return cachedStateDir;
  if (machineDir) {
    try {
      fs.mkdirSync(machineDir, { recursive: true });
      fs.accessSync(machineDir, fs.constants.W_OK);
      cachedStateDir = machineDir;
      return cachedStateDir;
    } catch {}
  }
  cachedStateDir = userDir;
  return cachedStateDir;
}

function readJsonFile(file) {
  try {
    // BOM احتمالی (فایل ساخته‌شده با PowerShell) حذف می‌شود
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
}

// نام، نام خانوادگی و شماره پرسنلی دیگر در ایجنت وارد نمی‌شوند؛
// سرور آن‌ها را بر اساس username کاربر لاگین‌شده از Active Directory پیدا می‌کند.
const defaults = {
  serverUrl: "http://localhost:3000",
  heartbeatSeconds: 60,
  enrollmentToken: ""
};

let mainWindow = null;
let heartbeatTimer = null;
let networkInfo = { gateway: "", interfaceIp: "", dns: "" };
let osInfo = { version: "" };
// آخرین مشخصات سخت‌افزاری موفق (تا اولین جمع‌آوری null است و ارسال نمی‌شود)
let hardware = null;
let hardwareNextAt = 0;
let hardwareLoading = false;
let fullHardwareNextAt = 0;
let softwareNextAt = 0;
let fullHardwareLoading = false;
let softwareLoading = false;
const HARDWARE_REFRESH_MS = 6 * 60 * 60 * 1000;
const SOFTWARE_REFRESH_MS = 24 * 60 * 60 * 1000;
const HARDWARE_RETRY_MS = 30 * 60 * 1000;
const SOFTWARE_RETRY_MS = 60 * 60 * 1000;
let runtime = {
  connected: false,
  lastAttempt: null,
  lastSuccess: null,
  lastError: "",
  lastLatencyMs: null,
  nextHeartbeat: null,
  serverIntervalSeconds: null,
  adIdentity: null
};

/* ---------- ذخیره‌سازی محلی ---------- */

// خواندن مقدار ذخیره‌شده؛ اگر فقط در پوشه قدیمی کاربر باشد به پوشه مشترک منتقل می‌شود
function readState(name) {
  const primary = stateDir();
  for (const dir of [primary, userDir]) {
    try {
      const value = fs.readFileSync(path.join(dir, name), "utf8").replace(/^\uFEFF/, "").trim();
      if (!value) continue;
      if (dir !== primary) {
        try { fs.writeFileSync(path.join(primary, name), value, { flag: "wx" }); } catch {}
      }
      return value;
    } catch {}
  }
  return "";
}
function writeState(name, value) {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(path.join(stateDir(), name), value);
}

function getKey() {
  return readState("agent-key");
}
function saveKey(key) {
  if (key) writeState("agent-key", key);
}

// تنظیمات: پیش‌فرض < تنظیمات کاربر < تنظیمات سراسری (که اسکریپت نصب می‌نویسد)
// پس آدرس سرور را مدیر به‌صورت مرکزی کنترل می‌کند و کاربر نمی‌تواند عوضش کند.
function getConfig() {
  return {
    ...defaults,
    ...readJsonFile(userConfigPath),
    ...(machineConfigPath ? readJsonFile(machineConfigPath) : {})
  };
}
function saveConfig(config) {
  fs.mkdirSync(path.dirname(userConfigPath), { recursive: true });
  fs.writeFileSync(userConfigPath, JSON.stringify(config, null, 2));
}

// ساخت شناسه با فلگ wx: اگر هم‌زمان دو کاربر اولین‌بار اجرا کنند، فقط یک شناسه ساخته می‌شود
function getAgentId() {
  const existing = readState("agent-id");
  if (existing) return existing;
  const id = crypto.randomUUID();
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.writeFileSync(path.join(stateDir(), "agent-id"), id, { flag: "wx" });
    return id;
  } catch {
    return readState("agent-id") || id;
  }
}

/* ---------- ابزارهای سیستمی ---------- */

function run(cmd, args, timeout = 3000) {
  return new Promise(resolve => {
    execFile(cmd, args, { windowsHide: true, timeout }, (error, stdout) => {
      resolve(error ? "" : String(stdout || ""));
    });
  });
}

// Gateway و IP کارت شبکه‌ای که default route از آن عبور می‌کند (کمترین metric)
async function getDefaultRoute() {
  if (process.platform !== "win32") return { gateway: "", interfaceIp: "" };
  const out = await run("route", ["print", "-4"], 3000);
  let best = null;
  for (const line of out.split(/\r?\n/)) {
    const m = line.trim().match(/^0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+)/);
    if (!m) continue;
    const metric = Number(m[3]);
    if (!best || metric < best.metric) best = { gateway: m[1], interfaceIp: m[2], metric };
  }
  return best
    ? { gateway: best.gateway, interfaceIp: best.interfaceIp }
    : { gateway: "", interfaceIp: "" };
}

function getDnsServers() {
  try { return dns.getServers().join(", "); } catch { return ""; }
}

const VIRTUAL_NAME = /vethernet|vmware|virtualbox|vbox|hyper-v|loopback|hamachi|tap-|tailscale|wireguard|zerotier|docker|wsl|bluetooth|npcap/i;
const VIRTUAL_OUI = ["00:50:56", "00:0c:29", "00:05:69", "00:15:5d", "08:00:27", "0a:00:27"];

function isVirtualAdapter(n) {
  const mac = String(n.mac || "").toLowerCase();
  return VIRTUAL_NAME.test(n.name) || VIRTUAL_OUI.some(prefix => mac.startsWith(prefix));
}

function getNetworkInterfaces() {
  const result = [];
  for (const [name, items] of Object.entries(os.networkInterfaces())) {
    for (const n of items || []) {
      if (n.internal || n.family !== "IPv4" || !n.address) continue;
      if (n.address.startsWith("169.254.")) continue; // APIPA
      result.push({ ...n, name });
    }
  }
  return result;
}

// کارت اصلی: اول کارت default route، بعد اولین کارت غیرمجازی، در نهایت اولین کارت
function pickPrimary(nets) {
  return (
    nets.find(n => networkInfo.interfaceIp && n.address === networkInfo.interfaceIp) ||
    nets.find(n => !isVirtualAdapter(n)) ||
    nets[0] ||
    {}
  );
}

// نام و نسخه واقعی ویندوز از رجیستری (مثلاً: Windows 11 Pro 23H2 (build 22631.4602))
async function loadOsInfo() {
  if (process.platform !== "win32") {
    osInfo = { version: `${os.type()} ${os.release()}` };
    return;
  }
  const out = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"], 4000);
  const get = key => {
    const m = out.match(new RegExp("^\\s*" + key + "\\s+REG_\\w+\\s+(.+)$", "mi"));
    return m ? m[1].trim() : "";
  };
  let product = get("ProductName");
  const build = Number(get("CurrentBuildNumber") || get("CurrentBuild")) || 0;
  const display = get("DisplayVersion") || get("ReleaseId");
  const ubrRaw = get("UBR");
  const ubr = ubrRaw ? Number(ubrRaw) : NaN; // مقدار hex مثل 0x1a2b هم توسط Number پشتیبانی می‌شود

  // ویندوز ۱۱ هنوز ProductName را «Windows 10 ...» ثبت می‌کند
  if (build >= 22000) product = product.replace(/Windows 10/i, "Windows 11");

  const name = [product || `Windows ${os.release()}`, display].filter(Boolean).join(" ");
  const buildText = build ? `${build}${Number.isFinite(ubr) ? "." + ubr : ""}` : "";
  osInfo = { version: buildText ? `${name} (build ${buildText})` : name };
}

// مشخصات سخت‌افزار (سازنده، مدل، سریال، BIOS، آخرین بوت، دیسک، دامنه) با یک فراخوانی PowerShell.
// هر ۶ ساعت یک‌بار تازه می‌شود؛ اسکریپت با -EncodedCommand ارسال می‌شود تا مشکل quote نداشته باشد.
const HARDWARE_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$cs=Get-CimInstance Win32_ComputerSystem",
  "$bios=Get-CimInstance Win32_BIOS",
  "$os=Get-CimInstance Win32_OperatingSystem",
  "$d=Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DeviceID -eq $env:SystemDrive }",
  "$boot=$null; if ($os.LastBootUpTime) { $boot=$os.LastBootUpTime.ToUniversalTime().ToString('o') }",
  "[pscustomobject]@{",
  "manufacturer=$cs.Manufacturer;model=$cs.Model;domain=$cs.Domain;partOfDomain=[bool]$cs.PartOfDomain;",
  "serial=$bios.SerialNumber;biosVersion=$bios.SMBIOSBIOSVersion;",
  "lastBoot=$boot;",
  "diskTotalGb=[math]::Round($d.Size/1GB,1);diskFreeGb=[math]::Round($d.FreeSpace/1GB,1)",
  "} | ConvertTo-Json -Compress"
].join("\n");

// پس‌زمینه اجرا می‌شود (heartbeat منتظرش نمی‌ماند)؛ در صورت شکست ۳۰ دقیقه بعد دوباره تلاش می‌شود
async function loadHardware() {
  if (process.platform !== "win32" || hardwareLoading) return;
  hardwareLoading = true;
  try {
    const encoded = Buffer.from(HARDWARE_SCRIPT, "utf16le").toString("base64");
    const out = await run("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], 20000);
    let parsed = null;
    try { parsed = JSON.parse(out.trim()); } catch {}
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.keys(parsed).length) {
      hardware = parsed;
      hardwareNextAt = Date.now() + HARDWARE_REFRESH_MS;
    } else {
      hardwareNextAt = Date.now() + HARDWARE_RETRY_MS;
    }
  } finally {
    hardwareLoading = false;
  }
}


// Inventory is sent through a dedicated authenticated endpoint, not on every heartbeat.
const FULL_HARDWARE_SCRIPT = String.raw\`
$ErrorActionPreference='SilentlyContinue'
$items=@()
$cs=Get-CimInstance Win32_ComputerSystem
if($cs){ $items += [pscustomobject]@{componentType='system';componentKey='system';name=$cs.Name;manufacturer=$cs.Manufacturer;model=$cs.Model;serialNumber=$null;version=$null;capacityBytes=$null;details=@{domain=$cs.Domain;partOfDomain=[bool]$cs.PartOfDomain;systemType=$cs.SystemType;totalPhysicalMemory=$cs.TotalPhysicalMemory;userName=$cs.UserName}} }
foreach($x in @(Get-CimInstance Win32_Processor)){ $items += [pscustomobject]@{componentType='cpu';componentKey=[string]$x.DeviceID;name=$x.Name;manufacturer=$x.Manufacturer;model=$x.Name;serialNumber=$x.ProcessorId;version=$x.Caption;capacityBytes=$null;details=@{cores=$x.NumberOfCores;logicalProcessors=$x.NumberOfLogicalProcessors;maxClockMhz=$x.MaxClockSpeed;socket=$x.SocketDesignation;architecture=$x.Architecture}} }
foreach($x in @(Get-CimInstance Win32_BaseBoard)){ $items += [pscustomobject]@{componentType='baseboard';componentKey=([string]$x.Product+':'+[string]$x.Tag);name=$x.Product;manufacturer=$x.Manufacturer;model=$x.Product;serialNumber=$x.SerialNumber;version=$x.Version;capacityBytes=$null;details=@{slotLayout=$x.SlotLayout;hostingBoard=$x.HostingBoard}} }
foreach($x in @(Get-CimInstance Win32_BIOS)){ $items += [pscustomobject]@{componentType='bios';componentKey='bios';name=$x.Name;manufacturer=$x.Manufacturer;model=$null;serialNumber=$x.SerialNumber;version=$x.SMBIOSBIOSVersion;capacityBytes=$null;details=@{releaseDate=$x.ReleaseDate;biosCharacteristics=$x.BiosCharacteristics}} }
foreach($x in @(Get-CimInstance Win32_PhysicalMemory)){ $items += [pscustomobject]@{componentType='memory';componentKey=([string]$x.Tag+':'+[string]$x.DeviceLocator);name=$x.DeviceLocator;manufacturer=$x.Manufacturer;model=$x.PartNumber;serialNumber=$x.SerialNumber;version=$null;capacityBytes=$x.Capacity;details=@{speedMhz=$x.Speed;configuredClockMhz=$x.ConfiguredClockSpeed;memoryType=$x.MemoryType;formFactor=$x.FormFactor;bankLabel=$x.BankLabel}} }
foreach($x in @(Get-CimInstance Win32_DiskDrive)){ $items += [pscustomobject]@{componentType='disk';componentKey=[string]$x.Index;name=$x.Caption;manufacturer=$x.Manufacturer;model=$x.Model;serialNumber=$x.SerialNumber;version=$x.FirmwareRevision;capacityBytes=$x.Size;details=@{interfaceType=$x.InterfaceType;mediaType=$x.MediaType;status=$x.Status;deviceId=$x.DeviceID}} }
foreach($x in @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3')){ $items += [pscustomobject]@{componentType='partition';componentKey=[string]$x.DeviceID;name=$x.DeviceID;manufacturer=$null;model=$x.FileSystem;serialNumber=$null;version=$null;capacityBytes=$x.Size;details=@{freeBytes=$x.FreeSpace;volumeName=$x.VolumeName;fileSystem=$x.FileSystem;driveType=$x.DriveType}} }
foreach($x in @(Get-CimInstance Win32_VideoController)){ $items += [pscustomobject]@{componentType='gpu';componentKey=([string]$x.PNPDeviceID);name=$x.Name;manufacturer=$x.AdapterCompatibility;model=$x.VideoProcessor;serialNumber=$null;version=$x.DriverVersion;capacityBytes=([int64]$x.AdapterRAM);details=@{resolution=([string]$x.CurrentHorizontalResolution+'x'+[string]$x.CurrentVerticalResolution);refreshRate=$x.CurrentRefreshRate;status=$x.Status}} }
foreach($x in @(Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True')){ $items += [pscustomobject]@{componentType='network';componentKey=([string]$x.SettingID);name=$x.Description;manufacturer=$null;model=$x.Description;serialNumber=$x.MACAddress;version=$null;capacityBytes=$null;details=@{ipAddress=@($x.IPAddress);subnet=@($x.IPSubnet);gateway=@($x.DefaultIPGateway);dns=@($x.DNSServerSearchOrder);dhcpEnabled=$x.DHCPEnabled}} }
foreach($x in @(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID)){ $friendly=([char[]]($x.UserFriendlyName | Where-Object {$_ -ne 0}) -join ''); $maker=([char[]]($x.ManufacturerName | Where-Object {$_ -ne 0}) -join ''); $items += [pscustomobject]@{componentType='monitor';componentKey=[string]$x.InstanceName;name=$friendly;manufacturer=$maker;model=$friendly;serialNumber=([char[]]($x.SerialNumberID | Where-Object {$_ -ne 0}) -join '');version=$null;capacityBytes=$null;details=@{productCode=([char[]]($x.ProductCodeID | Where-Object {$_ -ne 0}) -join '');active=$x.Active}} }
foreach($x in @(Get-CimInstance Win32_Battery)){ $items += [pscustomobject]@{componentType='battery';componentKey=[string]$x.DeviceID;name=$x.Name;manufacturer=$x.Manufacturer;model=$x.Chemistry;serialNumber=$x.SerialNumber;version=$null;capacityBytes=$null;details=@{designCapacity=$x.DesignCapacity;fullChargeCapacity=$x.FullChargeCapacity;estimatedChargeRemaining=$x.EstimatedChargeRemaining;status=$x.Status}} }
try{$t=Get-Tpm -ErrorAction Stop;if($t.TpmPresent){$items += [pscustomobject]@{componentType='tpm';componentKey='tpm';name='Trusted Platform Module';manufacturer=$t.ManufacturerIdTxt;model=$t.ManufacturerIdTxt;serialNumber=$null;version=$t.ManufacturerVersion;capacityBytes=$null;details=@{present=$t.TpmPresent;ready=$t.TpmReady;enabled=$t.TpmEnabled;activated=$t.TpmActivated;owned=$t.TpmOwned;specVersion=$t.SpecVersion}}}}catch{}
$os=Get-CimInstance Win32_OperatingSystem
if($os){$items += [pscustomobject]@{componentType='os';componentKey='os';name=$os.Caption;manufacturer=$os.Manufacturer;model=$os.OSArchitecture;serialNumber=$null;version=$os.Version;capacityBytes=$null;details=@{buildNumber=$os.BuildNumber;installDate=$os.InstallDate;lastBootUpTime=$os.LastBootUpTime;windowsDirectory=$os.WindowsDirectory;systemDrive=$os.SystemDrive}}}
ConvertTo-Json -InputObject @($items) -Depth 6 -Compress
\`;

const SOFTWARE_SCRIPT = String.raw\`
$ErrorActionPreference='SilentlyContinue'
$roots=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')
$apps=@(foreach($root in $roots){Get-ItemProperty -Path $root -ErrorAction SilentlyContinue | Where-Object {$_.DisplayName -and $_.SystemComponent -ne 1 -and $_.ParentKeyName -eq $null} | ForEach-Object {
  $installDate=$null
  if($_.InstallDate -match '^\\d{8}

/* ---------- جمع‌آوری اطلاعات ---------- */

function collect() {
  const primary = pickPrimary(getNetworkInterfaces());
  return {
    agentId: getAgentId(),
    ip: primary.address || "",
    mac: String(primary.mac || "").toUpperCase(),
    adapter: primary.name || "",
    hostname: os.hostname(),
    // نام کاربری ویندوز (sAMAccountName) و دامنه؛ سرور از روی آن‌ها اطلاعات AD را پیدا می‌کند
    username: os.userInfo().username,
    domain: process.env.USERDOMAIN || "",
    os: process.platform,
    osVersion: osInfo.version,
    cpu: os.cpus()[0]?.model || "",
    ramMb: Math.round(os.totalmem() / 1024 / 1024),
    gateway: networkInfo.gateway,
    dns: networkInfo.dns,
    ...(hardware ? { hardware } : {}),
    agentVersion: AGENT_VERSION
  };
}

function getState() {
  return { config: getConfig(), data: collect(), runtime: { ...runtime } };
}

function publish() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("agent-state", getState());
}

/* ---------- Heartbeat ---------- */

async function heartbeat() {
  const c = getConfig();
  const started = Date.now();
  runtime.lastAttempt = new Date().toISOString();
  runtime.lastError = "";
  publish();
  try {
    await refreshNetworkInfo();
    if (Date.now() >= hardwareNextAt) loadHardware().catch(() => {});
    const response = await fetch(String(c.serverUrl).replace(/\/$/, "") + "/api/heartbeat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(getKey() ? { "x-agent-key": getKey() } : {}),
        ...(c.enrollmentToken ? { "x-agent-enrollment-token": String(c.enrollmentToken) } : {})
      },
      body: JSON.stringify({ ...collect(), latencyMs: runtime.lastLatencyMs }),
      signal: AbortSignal.timeout(15000)
    });
    runtime.lastLatencyMs = Date.now() - started;
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error("HTTP " + response.status + (body ? " - " + body : ""));
    }
    const data = await response.json();
    if (data.agentKey) saveKey(data.agentKey);
    // هویت پرسنلی از AD توسط سرور resolve می‌شود؛ Agent فقط آن را برای نمایش دریافت می‌کند.
    if (data.identity && typeof data.identity === "object") {
      runtime.adIdentity = {
        firstName: String(data.identity.firstName || ""),
        lastName: String(data.identity.lastName || ""),
        personnelId: String(data.identity.personnelId || "")
      };
    }
    // فاصله heartbeat را سرور تعیین می‌کند (برای کنترل مرکزی بار در ۱۰۰۰ کلاینت)
    const serverInterval = Number(data.heartbeatSeconds);
    if (Number.isFinite(serverInterval) && serverInterval > 0) {
      runtime.serverIntervalSeconds = Math.min(600, Math.max(10, serverInterval));
    }
    runtime.connected = true;
    runtime.lastSuccess = new Date().toISOString();
    // Detailed hardware is refreshed every 6 hours; installed software once per day.
    // This is deliberately separate from heartbeat so large payloads never delay liveness updates.
    if (process.platform === "win32" && getKey()) {
      refreshEndpointInventory("hardware").catch(() => {});
      refreshEndpointInventory("software").catch(() => {});
    }
  } catch (e) {
    runtime.connected = false;
    runtime.lastError = e?.message || "خطای ناشناخته";
  }
  scheduleHeartbeat();
  publish();
}

function scheduleHeartbeat() {
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  const base = runtime.serverIntervalSeconds || Math.max(10, Number(getConfig().heartbeatSeconds) || 60);
  // ±10% جابه‌جایی تصادفی تا ایجنت‌ها هم‌زمان درخواست نفرستند
  const seconds = base * (0.9 + Math.random() * 0.2);
  runtime.nextHeartbeat = new Date(Date.now() + seconds * 1000).toISOString();
  heartbeatTimer = setTimeout(heartbeat, seconds * 1000);
}

/* ---------- پنجره و IPC ---------- */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 620, height: 640, minWidth: 560, minHeight: 520,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, "ui.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

ipcMain.handle("get-state", () => getState());
ipcMain.handle("save-config", (_, incoming) => {
  const current = getConfig();
  let serverUrl = String(incoming?.serverUrl || current.serverUrl).trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(serverUrl)) serverUrl = "http://" + serverUrl;
  saveConfig({
    serverUrl,
    heartbeatSeconds: Math.max(10, Number(incoming?.heartbeatSeconds) || 60)
  });
  scheduleHeartbeat();
  heartbeat();
  return getState();
});
ipcMain.on("heartbeat-now", () => heartbeat());

/* ---------- چرخه عمر برنامه ---------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });

  app.whenReady().then(async () => {
    await loadOsInfo();
    await refreshNetworkInfo();
    // با --hidden ایجنت بدون پنجره و در پس‌زمینه اجرا می‌شود (برای استقرار با GPO)
    if (!hiddenMode) createWindow();
    // در حالت پس‌زمینه، شروع heartbeat با تأخیر تصادفی (تا ۳۰ ثانیه) تا بعد از راه‌اندازی هم‌زمان سیستم‌ها فشار ناگهانی به سرور نیاید
    if (hiddenMode) setTimeout(heartbeat, Math.random() * 30000);
    else heartbeat();
  });

  app.on("window-all-closed", () => {
    if (!hiddenMode && process.platform !== "darwin") app.quit();
  });
}
){try{$installDate=[datetime]::ParseExact($_.InstallDate,'yyyyMMdd',$null).ToString('yyyy-MM-dd')}catch{}}
  $arch=if($root -like '*WOW6432Node*'){'x86'}else{'x64-or-native'}
  [pscustomobject]@{softwareKey=([string]$root+'|'+[string]$_.PSChildName);name=[string]$_.DisplayName;version=[string]$_.DisplayVersion;publisher=[string]$_.Publisher;installDate=$installDate;architecture=$arch;installLocation=[string]$_.InstallLocation;source='windows-uninstall-registry'}
}} | Sort-Object softwareKey -Unique | Select-Object -First 3000)
ConvertTo-Json -InputObject @($apps) -Depth 4 -Compress
\`;

async function runInventoryScript(script, timeout = 60000) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const output = await run("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], timeout);
  if (!output.trim()) throw new Error("inventory collector returned no data");
  const parsed = JSON.parse(output.trim());
  return Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : []);
}

async function sendEndpointInventory(inventoryType, items) {
  const key = getKey();
  if (!key) return false;
  const config = getConfig();
  const response = await fetch(String(config.serverUrl).replace(/\\/$/, "") + "/api/endpoint-inventory", {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-key": key },
    body: JSON.stringify({ agentId: getAgentId(), inventoryType, collectedAt: new Date().toISOString(), items }),
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) throw new Error("inventory HTTP " + response.status);
  return true;
}

async function refreshEndpointInventory(inventoryType) {
  if (process.platform !== "win32") return;
  const isHardware = inventoryType === "hardware";
  if (isHardware ? fullHardwareLoading || Date.now() < fullHardwareNextAt : softwareLoading || Date.now() < softwareNextAt) return;
  if (isHardware) fullHardwareLoading = true; else softwareLoading = true;
  try {
    const items = await runInventoryScript(isHardware ? FULL_HARDWARE_SCRIPT : SOFTWARE_SCRIPT, isHardware ? 60000 : 90000);
    await sendEndpointInventory(inventoryType, items);
    if (isHardware) fullHardwareNextAt = Date.now() + HARDWARE_REFRESH_MS;
    else softwareNextAt = Date.now() + SOFTWARE_REFRESH_MS;
  } catch (error) {
    if (isHardware) fullHardwareNextAt = Date.now() + HARDWARE_RETRY_MS;
    else softwareNextAt = Date.now() + SOFTWARE_RETRY_MS;
    console.warn(inventoryType + " inventory refresh failed:", error?.message || error);
  } finally {
    if (isHardware) fullHardwareLoading = false; else softwareLoading = false;
  }
}

async function refreshNetworkInfo() {
  const route = await getDefaultRoute();
  networkInfo.gateway = route.gateway;
  networkInfo.interfaceIp = route.interfaceIp;
  networkInfo.dns = getDnsServers();
}

/* ---------- جمع‌آوری اطلاعات ---------- */

function collect() {
  const primary = pickPrimary(getNetworkInterfaces());
  return {
    agentId: getAgentId(),
    ip: primary.address || "",
    mac: String(primary.mac || "").toUpperCase(),
    adapter: primary.name || "",
    hostname: os.hostname(),
    // نام کاربری ویندوز (sAMAccountName) و دامنه؛ سرور از روی آن‌ها اطلاعات AD را پیدا می‌کند
    username: os.userInfo().username,
    domain: process.env.USERDOMAIN || "",
    os: process.platform,
    osVersion: osInfo.version,
    cpu: os.cpus()[0]?.model || "",
    ramMb: Math.round(os.totalmem() / 1024 / 1024),
    gateway: networkInfo.gateway,
    dns: networkInfo.dns,
    ...(hardware ? { hardware } : {}),
    agentVersion: AGENT_VERSION
  };
}

function getState() {
  return { config: getConfig(), data: collect(), runtime: { ...runtime } };
}

function publish() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("agent-state", getState());
}

/* ---------- Heartbeat ---------- */

async function heartbeat() {
  const c = getConfig();
  const started = Date.now();
  runtime.lastAttempt = new Date().toISOString();
  runtime.lastError = "";
  publish();
  try {
    await refreshNetworkInfo();
    if (Date.now() >= hardwareNextAt) loadHardware().catch(() => {});
    const response = await fetch(String(c.serverUrl).replace(/\/$/, "") + "/api/heartbeat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(getKey() ? { "x-agent-key": getKey() } : {}),
        ...(c.enrollmentToken ? { "x-agent-enrollment-token": String(c.enrollmentToken) } : {})
      },
      body: JSON.stringify({ ...collect(), latencyMs: runtime.lastLatencyMs }),
      signal: AbortSignal.timeout(15000)
    });
    runtime.lastLatencyMs = Date.now() - started;
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error("HTTP " + response.status + (body ? " - " + body : ""));
    }
    const data = await response.json();
    if (data.agentKey) saveKey(data.agentKey);
    // هویت پرسنلی از AD توسط سرور resolve می‌شود؛ Agent فقط آن را برای نمایش دریافت می‌کند.
    if (data.identity && typeof data.identity === "object") {
      runtime.adIdentity = {
        firstName: String(data.identity.firstName || ""),
        lastName: String(data.identity.lastName || ""),
        personnelId: String(data.identity.personnelId || "")
      };
    }
    // فاصله heartbeat را سرور تعیین می‌کند (برای کنترل مرکزی بار در ۱۰۰۰ کلاینت)
    const serverInterval = Number(data.heartbeatSeconds);
    if (Number.isFinite(serverInterval) && serverInterval > 0) {
      runtime.serverIntervalSeconds = Math.min(600, Math.max(10, serverInterval));
    }
    runtime.connected = true;
    runtime.lastSuccess = new Date().toISOString();
  } catch (e) {
    runtime.connected = false;
    runtime.lastError = e?.message || "خطای ناشناخته";
  }
  scheduleHeartbeat();
  publish();
}

function scheduleHeartbeat() {
  if (heartbeatTimer) clearTimeout(heartbeatTimer);
  const base = runtime.serverIntervalSeconds || Math.max(10, Number(getConfig().heartbeatSeconds) || 60);
  // ±10% جابه‌جایی تصادفی تا ایجنت‌ها هم‌زمان درخواست نفرستند
  const seconds = base * (0.9 + Math.random() * 0.2);
  runtime.nextHeartbeat = new Date(Date.now() + seconds * 1000).toISOString();
  heartbeatTimer = setTimeout(heartbeat, seconds * 1000);
}

/* ---------- پنجره و IPC ---------- */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 620, height: 640, minWidth: 560, minHeight: 520,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, "ui.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

ipcMain.handle("get-state", () => getState());
ipcMain.handle("save-config", (_, incoming) => {
  const current = getConfig();
  let serverUrl = String(incoming?.serverUrl || current.serverUrl).trim().replace(/\/$/, "");
  if (!/^https?:\/\//i.test(serverUrl)) serverUrl = "http://" + serverUrl;
  saveConfig({
    serverUrl,
    heartbeatSeconds: Math.max(10, Number(incoming?.heartbeatSeconds) || 60)
  });
  scheduleHeartbeat();
  heartbeat();
  return getState();
});
ipcMain.on("heartbeat-now", () => heartbeat());

/* ---------- چرخه عمر برنامه ---------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else {
      createWindow();
    }
  });

  app.whenReady().then(async () => {
    await loadOsInfo();
    await refreshNetworkInfo();
    // با --hidden ایجنت بدون پنجره و در پس‌زمینه اجرا می‌شود (برای استقرار با GPO)
    if (!hiddenMode) createWindow();
    // در حالت پس‌زمینه، شروع heartbeat با تأخیر تصادفی (تا ۳۰ ثانیه) تا بعد از راه‌اندازی هم‌زمان سیستم‌ها فشار ناگهانی به سرور نیاید
    if (hiddenMode) setTimeout(heartbeat, Math.random() * 30000);
    else heartbeat();
  });

  app.on("window-all-closed", () => {
    if (!hiddenMode && process.platform !== "darwin") app.quit();
  });
}
