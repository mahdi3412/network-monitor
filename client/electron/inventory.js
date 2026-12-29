const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const HARDWARE_REFRESH_MS = 6 * 60 * 60 * 1000;
const SOFTWARE_REFRESH_MS = 24 * 60 * 60 * 1000;
const HARDWARE_RETRY_MS = 30 * 60 * 1000;
const SOFTWARE_RETRY_MS = 60 * 60 * 1000;
const nextAt = { hardware: 0, software: 0 };
const inFlight = { hardware: null, software: null };

// Persist collector diagnostics because the scheduled Agent runs without an interactive console.
function logInventory(message) {
  try {
    const base = process.env.ProgramData
      ? path.join(process.env.ProgramData, "NetworkMonitor")
      : path.join(process.env.TEMP || ".", "NetworkMonitor");
    fs.mkdirSync(base, { recursive: true });
    fs.appendFileSync(path.join(base, "inventory.log"), new Date().toISOString() + " " + String(message).slice(0, 1000) + "\n", "utf8");
  } catch {}
}

const HARDWARE_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$items=@()",
  "$cs=Get-CimInstance Win32_ComputerSystem",
  "if($cs){$items += [pscustomobject]@{componentType='system';componentKey='system';name=$cs.Name;manufacturer=$cs.Manufacturer;model=$cs.Model;serialNumber=$null;version=$null;capacityBytes=$null;details=@{domain=$cs.Domain;partOfDomain=[bool]$cs.PartOfDomain;systemType=$cs.SystemType;totalPhysicalMemory=$cs.TotalPhysicalMemory;userName=$cs.UserName}}}",
  "foreach($x in @(Get-CimInstance Win32_Processor)){$items += [pscustomobject]@{componentType='cpu';componentKey=[string]$x.DeviceID;name=$x.Name;manufacturer=$x.Manufacturer;model=$x.Name;serialNumber=$x.ProcessorId;version=$x.Caption;capacityBytes=$null;details=@{cores=$x.NumberOfCores;logicalProcessors=$x.NumberOfLogicalProcessors;maxClockMhz=$x.MaxClockSpeed;socket=$x.SocketDesignation;architecture=$x.Architecture}}}",
  "foreach($x in @(Get-CimInstance Win32_BaseBoard)){$items += [pscustomobject]@{componentType='baseboard';componentKey=([string]$x.Product+':'+[string]$x.Tag);name=$x.Product;manufacturer=$x.Manufacturer;model=$x.Product;serialNumber=$x.SerialNumber;version=$x.Version;capacityBytes=$null;details=@{slotLayout=$x.SlotLayout;hostingBoard=$x.HostingBoard}}}",
  "foreach($x in @(Get-CimInstance Win32_BIOS)){$items += [pscustomobject]@{componentType='bios';componentKey='bios';name=$x.Name;manufacturer=$x.Manufacturer;model=$null;serialNumber=$x.SerialNumber;version=$x.SMBIOSBIOSVersion;capacityBytes=$null;details=@{releaseDate=$x.ReleaseDate;biosCharacteristics=$x.BiosCharacteristics}}}",
  "foreach($x in @(Get-CimInstance Win32_PhysicalMemory)){$items += [pscustomobject]@{componentType='memory';componentKey=([string]$x.Tag+':'+[string]$x.DeviceLocator);name=$x.DeviceLocator;manufacturer=$x.Manufacturer;model=$x.PartNumber;serialNumber=$x.SerialNumber;version=$null;capacityBytes=$x.Capacity;details=@{speedMhz=$x.Speed;configuredClockMhz=$x.ConfiguredClockSpeed;memoryType=$x.MemoryType;formFactor=$x.FormFactor;bankLabel=$x.BankLabel}}}",
  "foreach($x in @(Get-CimInstance Win32_DiskDrive)){$items += [pscustomobject]@{componentType='disk';componentKey=[string]$x.Index;name=$x.Caption;manufacturer=$x.Manufacturer;model=$x.Model;serialNumber=$x.SerialNumber;version=$x.FirmwareRevision;capacityBytes=$x.Size;details=@{interfaceType=$x.InterfaceType;mediaType=$x.MediaType;status=$x.Status;deviceId=$x.DeviceID}}}",
  "foreach($x in @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3')){$items += [pscustomobject]@{componentType='partition';componentKey=[string]$x.DeviceID;name=$x.DeviceID;manufacturer=$null;model=$x.FileSystem;serialNumber=$null;version=$null;capacityBytes=$x.Size;details=@{freeBytes=$x.FreeSpace;volumeName=$x.VolumeName;fileSystem=$x.FileSystem;driveType=$x.DriveType}}}",
  "foreach($x in @(Get-CimInstance Win32_VideoController)){$items += [pscustomobject]@{componentType='gpu';componentKey=([string]$x.PNPDeviceID);name=$x.Name;manufacturer=$x.AdapterCompatibility;model=$x.VideoProcessor;serialNumber=$null;version=$x.DriverVersion;capacityBytes=([int64]$x.AdapterRAM);details=@{resolution=([string]$x.CurrentHorizontalResolution+'x'+[string]$x.CurrentVerticalResolution);refreshRate=$x.CurrentRefreshRate;status=$x.Status}}}",
  "foreach($x in @(Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True')){$items += [pscustomobject]@{componentType='network';componentKey=([string]$x.SettingID);name=$x.Description;manufacturer=$null;model=$x.Description;serialNumber=$x.MACAddress;version=$null;capacityBytes=$null;details=@{ipAddress=@($x.IPAddress);subnet=@($x.IPSubnet);gateway=@($x.DefaultIPGateway);dns=@($x.DNSServerSearchOrder);dhcpEnabled=$x.DHCPEnabled}}}",
  "foreach($x in @(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID)){$friendly=([char[]]($x.UserFriendlyName|Where-Object {$_ -ne 0}) -join '');$maker=([char[]]($x.ManufacturerName|Where-Object {$_ -ne 0}) -join '');$items += [pscustomobject]@{componentType='monitor';componentKey=[string]$x.InstanceName;name=$friendly;manufacturer=$maker;model=$friendly;serialNumber=([char[]]($x.SerialNumberID|Where-Object {$_ -ne 0}) -join '');version=$null;capacityBytes=$null;details=@{productCode=([char[]]($x.ProductCodeID|Where-Object {$_ -ne 0}) -join '');active=$x.Active}}}",
  "foreach($x in @(Get-CimInstance Win32_Battery)){$items += [pscustomobject]@{componentType='battery';componentKey=[string]$x.DeviceID;name=$x.Name;manufacturer=$x.Manufacturer;model=$x.Chemistry;serialNumber=$x.SerialNumber;version=$null;capacityBytes=$null;details=@{designCapacity=$x.DesignCapacity;fullChargeCapacity=$x.FullChargeCapacity;estimatedChargeRemaining=$x.EstimatedChargeRemaining;status=$x.Status}}}",
  "try{$t=Get-Tpm -ErrorAction Stop;if($t.TpmPresent){$items += [pscustomobject]@{componentType='tpm';componentKey='tpm';name='Trusted Platform Module';manufacturer=$t.ManufacturerIdTxt;model=$t.ManufacturerIdTxt;serialNumber=$null;version=$t.ManufacturerVersion;capacityBytes=$null;details=@{present=$t.TpmPresent;ready=$t.TpmReady;enabled=$t.TpmEnabled;activated=$t.TpmActivated;owned=$t.TpmOwned;specVersion=$t.SpecVersion}}}}catch{}",
  "foreach($x in @(Get-CimInstance Win32_Printer)){$key=if($x.PNPDeviceID){[string]$x.PNPDeviceID}else{[string]$x.Name};$items += [pscustomobject]@{componentType='printer';componentKey=$key;name=$x.Name;manufacturer=$x.Manufacturer;model=$x.DriverName;serialNumber=$null;version=$x.DriverVersion;capacityBytes=$null;details=@{driver=$x.DriverName;port=$x.PortName;isDefault=$x.Default;network=$x.Network;shared=$x.Shared;status=$x.PrinterStatus;workOffline=$x.WorkOffline}}}",
  "foreach($x in @(Get-CimInstance Win32_Keyboard)){$items += [pscustomobject]@{componentType='keyboard';componentKey=([string]$x.PNPDeviceID+'|'+[string]$x.DeviceID);name=$x.Name;manufacturer=$x.Manufacturer;model=$x.Description;serialNumber=$null;version=$null;capacityBytes=$null;details=@{layout=$x.Layout;functionKeys=$x.NumberOfFunctionKeys;status=$x.Status;pnpDeviceId=$x.PNPDeviceID}}}",
  "foreach($x in @(Get-CimInstance Win32_PnPEntity -Filter 'PNPDeviceID LIKE \"USB%\"')){$items += [pscustomobject]@{componentType='usb';componentKey=[string]$x.PNPDeviceID;name=$x.Name;manufacturer=$x.Manufacturer;model=$x.Caption;serialNumber=$null;version=$x.DriverVersion;capacityBytes=$null;details=@{pnpDeviceId=$x.PNPDeviceID;pnpClass=$x.PNPClass;service=$x.Service;status=$x.Status;classGuid=$x.ClassGuid;deviceId=$x.DeviceID}}}",
  "foreach($x in @(Get-CimInstance Win32_PointingDevice)){$items += [pscustomobject]@{componentType='mouse';componentKey=([string]$x.PNPDeviceID+'|'+[string]$x.DeviceID);name=$x.Name;manufacturer=$x.Manufacturer;model=$x.HardwareType;serialNumber=$null;version=$null;capacityBytes=$null;details=@{buttons=$x.NumberOfButtons;status=$x.Status;pnpDeviceId=$x.PNPDeviceID}}}",
  "$os=Get-CimInstance Win32_OperatingSystem",
  "if($os){$items += [pscustomobject]@{componentType='os';componentKey='os';name=$os.Caption;manufacturer=$os.Manufacturer;model=$os.OSArchitecture;serialNumber=$null;version=$os.Version;capacityBytes=$null;details=@{buildNumber=$os.BuildNumber;installDate=$os.InstallDate;lastBootUpTime=$os.LastBootUpTime;windowsDirectory=$os.WindowsDirectory;systemDrive=$os.SystemDrive}}}",
  "ConvertTo-Json -InputObject @($items) -Depth 6 -Compress"
].join("\n");

const SOFTWARE_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$roots=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
  "try { Get-ChildItem Registry::HKEY_USERS -ErrorAction Stop | Where-Object {$_.PSChildName -match '^S-1-5-21-'} | ForEach-Object {",
  "  $sid=$_.PSChildName",
  "  $roots += 'Registry::HKEY_USERS\\'+$sid+'\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
  "  $roots += 'Registry::HKEY_USERS\\'+$sid+'\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
  "} } catch {}",
  "$apps = @()",
  "foreach($root in $roots) {",
  "  $entries = @(Get-ItemProperty -Path $root -ErrorAction SilentlyContinue)",
  "  foreach($entry in $entries) {",
  "    if(-not $entry.DisplayName -or $entry.SystemComponent -eq 1 -or $entry.ParentKeyName) { continue }",
  "    $installDate = $null",
  "    if([string]$entry.InstallDate -match '^\\d{8}$') { try { $installDate = [datetime]::ParseExact([string]$entry.InstallDate,'yyyyMMdd',[Globalization.CultureInfo]::InvariantCulture).ToString('yyyy-MM-dd') } catch {} }",
  "    $arch = if($root -like '*WOW6432Node*') { 'x86' } else { 'x64-or-native' }",
  "    $source = if($root -like '*HKEY_USERS*') { 'per-user-registry' } else { 'windows-uninstall-registry' }",
  "    $apps += [pscustomobject]@{ softwareKey=([string]$root+'|'+[string]$entry.PSChildName); name=[string]$entry.DisplayName; version=[string]$entry.DisplayVersion; publisher=[string]$entry.Publisher; installDate=$installDate; architecture=$arch; installLocation=[string]$entry.InstallLocation; source=$source }",
  "  }",
  "}",
  "$apps = @($apps | Sort-Object -Property softwareKey -Unique | Select-Object -First 3000)",
  "ConvertTo-Json -InputObject @($apps) -Depth 4 -Compress"
].join("\n");

function runPowerShell(script, timeout) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(String(stderr || error.message || "PowerShell failed").slice(0, 500)));
        resolve(String(stdout || "").trim());
      }
    );
  });
}

async function collect(script, timeout) {
  const output = await runPowerShell(script, timeout);
  if (!output) throw new Error("inventory collector returned no data");
  const parsed = JSON.parse(output);
  return Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : []);
}

async function send(serverUrl, agentId, agentKey, inventoryType, items) {
  const response = await fetch(String(serverUrl).replace(/\/$/, "") + "/api/endpoint-inventory", {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-key": agentKey },
    body: JSON.stringify({ agentId, inventoryType, collectedAt: new Date().toISOString(), items }),
    signal: AbortSignal.timeout(45000)
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("inventory HTTP " + response.status + (detail ? ": " + detail.slice(0, 300) : ""));
  }
  const result = await response.json().catch(() => ({}));
  if (result?.ok !== true) throw new Error("inventory API did not confirm acceptance");
  const accepted = Number(result?.itemCount);
  if (!Number.isInteger(accepted) || accepted < 1 || accepted > items.length) {
    throw new Error("inventory API returned an invalid accepted item count: " + String(result?.itemCount));
  }
  return result;
}

async function refreshOne(type, serverUrl, agentId, agentKey) {
  if (inFlight[type]) return inFlight[type];
  if (Date.now() < nextAt[type]) return;
  inFlight[type] = (async () => {
    try {
      const hardware = type === "hardware";
      const items = await collect(hardware ? HARDWARE_SCRIPT : SOFTWARE_SCRIPT, hardware ? 60000 : 90000);
      // An empty snapshot can mean a temporary WMI/registry failure; never let it erase server data.
      if (!items.length) throw new Error(type + " inventory collector returned an empty snapshot");
      const result = await send(serverUrl, agentId, agentKey, type, items);
      logInventory(type + " inventory uploaded: collected=" + items.length + ", accepted=" + (Number(result?.itemCount) || 0));
      nextAt[type] = Date.now() + (hardware ? HARDWARE_REFRESH_MS : SOFTWARE_REFRESH_MS);
    } catch (error) {
      nextAt[type] = Date.now() + (type === "hardware" ? HARDWARE_RETRY_MS : SOFTWARE_RETRY_MS);
      logInventory(type + " inventory FAILED: " + (error?.stack || error?.message || error));
      throw error;
    } finally {
      inFlight[type] = null;
    }
  })();
  return inFlight[type];
}

async function refreshEndpointInventory({ serverUrl, agentId, agentKey }) {
  if (process.platform !== "win32" || !serverUrl || !agentId || !agentKey) return;
  const results = await Promise.allSettled([
    refreshOne("hardware", serverUrl, agentId, agentKey),
    refreshOne("software", serverUrl, agentId, agentKey)
  ]);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

module.exports = { refreshEndpointInventory, __test: { HARDWARE_SCRIPT, SOFTWARE_SCRIPT, collect, send } };
