$ErrorActionPreference = "Stop"
# Windows CI validates the live collector scripts and simulates deployment lifecycle operations.
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\\..")
$payload = & node -e "const s=require('./client/electron/inventory').__test; process.stdout.write(JSON.stringify(s))"
if ($LASTEXITCODE -ne 0 -or -not $payload) { throw "Could not load inventory scripts from inventory.js" }
$scripts = $payload | ConvertFrom-Json

foreach ($name in @("HARDWARE_SCRIPT", "SOFTWARE_SCRIPT")) {
  $tokens = $null
  $parseErrors = $null
  [void][System.Management.Automation.Language.Parser]::ParseInput([string]$scripts.$name, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count -gt 0) {
    $details = ($parseErrors | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }) -join "; "
    throw "$name PowerShell parse failed: $details"
  }
  $output = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([string]$scripts.$name))) 2>&1
  if ($LASTEXITCODE -ne 0) { throw "$name execution failed: $($output -join ' ')" }
  $json = ($output -join "`n") | ConvertFrom-Json
  $count = @($json).Count
  if ($count -lt 1) { throw "$name returned an empty inventory snapshot" }
  Write-Host "$name OK: $count items collected"
}

$deployFiles = @(
  (Join-Path $repoRoot "deploy\\install-agent.ps1"),
  (Join-Path $repoRoot "deploy\\uninstall-agent.ps1")
)
foreach ($file in $deployFiles) {
  $tokens = $null
  $parseErrors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count -gt 0) { throw "Deployment script parse failed: $file" }
}
$installer = Get-Content $deployFiles[0] -Raw
$uninstaller = Get-Content $deployFiles[1] -Raw
if ($installer -notmatch 'robocopy\s+\$SourcePath\s+\$InstallDir\s+/MIR') { throw "Installer must mirror only the application directory" }
if ($installer -notmatch 'agent-id' -or $installer -notmatch 'Test-Path\s+\$idFile') { throw "Installer must preserve an existing Agent identity" }
if ($uninstaller -notmatch '\[switch\]\$RemoveData') { throw "Uninstaller must require an explicit switch to remove ProgramData" }

# Exercise the actual installer and uninstaller with Windows side effects mocked.
# This verifies install -> upgrade -> uninstall while keeping ProgramData unless explicitly requested.
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ("NetworkMonitorDeployTest-" + [guid]::NewGuid().ToString("N"))
$testSource = Join-Path $testRoot "source"
$testInstall = Join-Path $testRoot "installed"
$testProgramData = Join-Path $testRoot "ProgramData"
New-Item -ItemType Directory -Force -Path $testSource | Out-Null
Set-Content -Path (Join-Path $testSource "NetworkMonitorAgent.exe") -Value "test-agent-v1"
$script:SourcePath = $testSource
$script:MockSourceVersion = "2.2.1"
$script:MockInstalledVersion = "2.2.1"
$script:RegisteredTaskCount = 0
$env:ProgramData = $testProgramData

function Get-Item {
  param([string]$Path)
  if ($Path.StartsWith($script:SourcePath, [StringComparison]::OrdinalIgnoreCase)) {
    return [pscustomobject]@{ VersionInfo = [pscustomobject]@{ FileVersion = $script:MockSourceVersion } }
  }
  return [pscustomobject]@{ VersionInfo = [pscustomobject]@{ FileVersion = $script:MockInstalledVersion } }
}
function robocopy {
  param([string]$Source, [string]$Destination, [Parameter(ValueFromRemainingArguments=$true)][string[]]$Options)
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null
  Copy-Item -Path (Join-Path $Source "*") -Destination $Destination -Recurse -Force
  $global:LASTEXITCODE = 0
}
function icacls { $global:LASTEXITCODE = 0 }
function Get-Process { param($Name,$ErrorAction) return @() }
function Stop-Process { param([switch]$Force) }
function Start-Sleep { param($Seconds) }
function New-ScheduledTaskAction { param($Execute) return [pscustomobject]@{ Execute=$Execute } }
function New-ScheduledTaskTrigger { param([switch]$AtLogOn) return [pscustomobject]@{ AtLogOn=$AtLogOn.IsPresent } }
function New-ScheduledTaskPrincipal { param($GroupId,$RunLevel) return [pscustomobject]@{ GroupId=$GroupId; RunLevel=$RunLevel } }
function New-ScheduledTaskSettingsSet { param([switch]$AllowStartIfOnBatteries,[switch]$DontStopIfGoingOnBatteries,$ExecutionTimeLimit,$MultipleInstances,$RestartCount,$RestartInterval) return [pscustomobject]@{} }
function Register-ScheduledTask { param($TaskName,$Action,$Trigger,$Principal,$Settings,[switch]$Force) $script:RegisteredTaskCount++ }
function Unregister-ScheduledTask { param($TaskName,$Confirm,$ErrorAction) }

try {
  $installerText = (Get-Content $deployFiles[0] -Raw).Replace("exit 0", "return 0").Replace("exit 1", "return 1")
  $installerBlock = [scriptblock]::Create($installerText)
  $firstResult = & $installerBlock -ServerUrl "http://monitor.test:3000" -SourcePath $testSource -InstallDir $testInstall -TaskName "NetworkMonitorAgentTest" -EnrollmentToken ("t" * 40)
  if ($firstResult -ne 0) { throw "Installer first-run simulation failed" }
  $idFile = Join-Path $testProgramData "NetworkMonitor\agent-id"
  $configFile = Join-Path $testProgramData "NetworkMonitor\config.json"
  if (-not (Test-Path $idFile) -or -not (Test-Path $configFile) -or -not (Test-Path (Join-Path $testInstall "NetworkMonitorAgent.exe"))) {
    throw "Installer did not create expected app and ProgramData files"
  }
  $originalAgentId = Get-Content $idFile -Raw

  Set-Content -Path (Join-Path $testSource "NetworkMonitorAgent.exe") -Value "test-agent-v2"
  $script:MockSourceVersion = "2.2.2"
  $script:MockInstalledVersion = "2.2.1"
  $upgradeResult = & $installerBlock -ServerUrl "http://monitor-upgrade.test:3000" -SourcePath $testSource -InstallDir $testInstall -TaskName "NetworkMonitorAgentTest" -EnrollmentToken ("u" * 40)
  if ($upgradeResult -ne 0) { throw "Installer upgrade simulation failed" }
  if ((Get-Content $idFile -Raw) -ne $originalAgentId) { throw "Agent identity changed during upgrade" }
  if ($script:RegisteredTaskCount -ne 2) { throw "Scheduled Task was not registered during install and upgrade" }

  $uninstallerText = (Get-Content $deployFiles[1] -Raw)
  $uninstallerBlock = [scriptblock]::Create($uninstallerText)
  & $uninstallerBlock -InstallDir $testInstall -TaskName "NetworkMonitorAgentTest"
  if (-not (Test-Path $idFile)) { throw "Default uninstall unexpectedly removed ProgramData" }
  if (Test-Path $testInstall) { throw "Uninstaller did not remove the application directory" }

  & $uninstallerBlock -InstallDir $testInstall -TaskName "NetworkMonitorAgentTest" -RemoveData
  if (Test-Path (Join-Path $testProgramData "NetworkMonitor")) { throw "Explicit RemoveData did not remove ProgramData" }
  Write-Host "Installer, upgrade, uninstall, and ProgramData preservation simulations passed"
}
finally {
  Remove-Item -Path $testRoot -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item Env:ProgramData -ErrorAction SilentlyContinue
}

Write-Host "Deployment scripts parse and ProgramData preservation checks passed"
