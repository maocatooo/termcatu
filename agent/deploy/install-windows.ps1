#Requires -Version 5.1
<#
.SYNOPSIS
  Install TERMCATU agent as a Windows Scheduled Task (starts at logon, restarts on failure).

.DESCRIPTION
  Usage:
    powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Name "My PC"

  Options:
    -ServerUrl  Worker URL (https://... or http://... for local dev)   [default: https://term.catu.cc]
    -Name       Display name shown on the web page                    [default: computer name]
    -Code       12-char fixed connection code (optional; random per start if omitted)
    -TaskName   Scheduled task name                                   [default: Agent]
    -Hidden     Run without a console window (uses a wscript launcher)
    -DryRun     Print what would be registered, do not create the task

  Uninstall: powershell -ExecutionPolicy Bypass -File uninstall-windows.ps1
#>
[CmdletBinding()]
param(
  [string]$ServerUrl = 'https://term.catu.cc',
  [string]$Name = $env:COMPUTERNAME,
  [string]$Code = '',
  [string]$TaskName = 'Agent',
  [switch]$Hidden,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

if ($ServerUrl -notmatch '^https?://') {
  throw "ServerUrl must start with http:// or https://"
}

$AgentDir = Split-Path -Parent $PSScriptRoot
$AgentScript = Join-Path $AgentDir 'agent.js'
if (-not (Test-Path -LiteralPath $AgentScript)) {
  throw "agent.js not found in $AgentDir"
}

$NodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $NodeCmd) { $NodeCmd = Get-Command node -ErrorAction SilentlyContinue }
if (-not $NodeCmd) { throw 'node.exe not found in PATH. Install Node.js 18+ first.' }
$NodeExe = $NodeCmd.Source

if (-not (Test-Path -LiteralPath (Join-Path $AgentDir 'node_modules\ws'))) {
  $npmCmd = Join-Path (Split-Path -Parent $NodeExe) 'npm.cmd'
  if (-not (Test-Path -LiteralPath $npmCmd)) { throw "npm.cmd not found next to node.exe; run 'npm install --omit=dev' in $AgentDir manually." }
  Write-Host "Installing agent dependencies in $AgentDir ..."
  Push-Location -LiteralPath $AgentDir
  try {
    & $npmCmd install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
  } finally {
    Pop-Location
  }
}

function Quote-Arg {
  param([string]$Value)
  if ($Value -match '[\s"]') {
    return '"' + ($Value -replace '"', '\"') + '"'
  }
  return $Value
}

$CodeDir = Join-Path $HOME '.termcatu'
if (-not (Test-Path -LiteralPath $CodeDir)) {
  New-Item -ItemType Directory -Path $CodeDir -Force | Out-Null
}
$CodeFile = Join-Path $CodeDir 'code.txt'

$argParts = @((Quote-Arg $AgentScript), '--server', (Quote-Arg $ServerUrl), '--name', (Quote-Arg $Name))
if ($Code) { $argParts += @('--code', (Quote-Arg $Code)) }
$argParts += @('--code-file', (Quote-Arg $CodeFile))
$argString = $argParts -join ' '

if ($Hidden) {
  $vbsPath = Join-Path $CodeDir 'run-hidden.vbs'
  $cmdLine = (Quote-Arg $NodeExe) + ' ' + $argString
  $vbsLines = @(
    'Option Explicit',
    'Dim sh',
    'Set sh = CreateObject("WScript.Shell")',
    ('sh.CurrentDirectory = "' + ($AgentDir -replace '"', '""') + '"'),
    ('sh.Run "' + ($cmdLine -replace '"', '""') + '", 0, False')
  )
  if (-not $DryRun) {
    Set-Content -LiteralPath $vbsPath -Value $vbsLines -Encoding Unicode
  }
  $TaskExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $TaskArgs = '"' + $vbsPath + '"'
} else {
  $TaskExe = $NodeExe
  $TaskArgs = $argString
}

$User = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

Write-Host ''
Write-Host 'TERMCATU Agent scheduled task:'
Write-Host ("  Task name : " + $TaskName)
Write-Host ("  Run as    : " + $User + " (interactive, non-elevated)")
Write-Host ("  Trigger   : at logon")
Write-Host ("  Execute   : " + $TaskExe)
Write-Host ("  Arguments : " + $TaskArgs)
Write-Host ("  Work dir  : " + $AgentDir)
Write-Host ("  Code file : " + $CodeFile)
Write-Host ''

if ($DryRun) {
  Write-Host 'Dry run: nothing was registered.'
  exit 0
}

$actionParams = @{
  Execute    = $TaskExe
  Argument   = $TaskArgs
  WorkingDirectory = $AgentDir
}
$action = New-ScheduledTaskAction @actionParams

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $User

$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 999 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew

$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited

try {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'TERMCATU Agent - expose local terminal through Cloudflare Worker' -Force | Out-Null
} catch {
  throw ("Failed to register scheduled task: " + $_.Exception.Message + " (try running PowerShell as Administrator; the task still runs as your normal, non-elevated account)")
}

try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch {}
if (Test-Path -LiteralPath $CodeFile) { Remove-Item -LiteralPath $CodeFile -Force -ErrorAction SilentlyContinue }
Start-ScheduledTask -TaskName $TaskName

for ($i = 0; $i -lt 30; $i++) {
  if (Test-Path -LiteralPath $CodeFile) { break }
  Start-Sleep -Milliseconds 500
}

Write-Host ('Scheduled task "' + $TaskName + '" registered and started.')
if (Test-Path -LiteralPath $CodeFile) {
  $current = (Get-Content -LiteralPath $CodeFile -Raw).Trim()
  Write-Host ('Connection code: ' + $current)
  Write-Host ('Code file      : ' + $CodeFile)
} else {
  Write-Host 'No code file yet (agent may still be starting). Check the task state with:'
  Write-Host ('  Get-ScheduledTaskInfo -TaskName ' + $TaskName)
  Write-Host ('  Get-Content "' + $CodeFile + '"')
}
Write-Host 'Uninstall: powershell -ExecutionPolicy Bypass -File uninstall-windows.ps1'
