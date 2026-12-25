#Requires -Version 5.1
<#
.SYNOPSIS
  Remove the TERMCATU agent scheduled task created by install-windows.ps1.
#>
[CmdletBinding()]
param(
  [string]$TaskName = 'Agent'
)

$ErrorActionPreference = 'Stop'

$removed = $false
try {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop
  Write-Host ('Stopped scheduled task: ' + $TaskName)
} catch {
  # Task may not be running or may not exist; handled below.
}

try {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
  $removed = $true
  Write-Host ('Removed scheduled task: ' + $TaskName)
} catch {
  Write-Host ('Scheduled task not removed: ' + $_.Exception.Message)
}

if ($removed) {
  Write-Host 'Done. Connection code file (if any) was kept at %USERPROFILE%\.termcatu\code.txt'
}
