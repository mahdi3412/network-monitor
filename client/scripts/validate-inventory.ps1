$ErrorActionPreference = "Stop"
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
Write-Host "Deployment scripts parse and ProgramData preservation checks passed"
