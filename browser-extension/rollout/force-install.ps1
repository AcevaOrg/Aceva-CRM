# Makes Google Chrome install the Aceva browser companion BY ITSELF on this computer (Chrome's own company policy
# "ExtensionInstallForcelist"). Chrome adds it for every Windows user of this computer, keeps it up to date, and the user
# cannot turn it off or remove it. Chrome then shows "Managed by your organisation".
#
# ONLY for computers the company owns, and only after staff have been told in writing what the companion records
# (docs/BROWSER-COMPANION.md). Never run it on someone's own computer.
#
# The extension must be published in the Chrome Web Store first (it can be "Unlisted").
#
# Run once per computer in a PowerShell opened with "Run as administrator":
#   powershell -ExecutionPolicy Bypass -File force-install.ps1 -ExtensionId <the Item ID from the Web Store>
# Take it off again:   ... -ExtensionId <id> -Remove
# See what it would do, changing nothing:   ... -ExtensionId <id> -WhatIf
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  # The Item ID the Chrome Web Store shows for the published extension (32 letters, a to p).
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-p]{32}$')]
  [string]$ExtensionId,
  [switch]$Remove,
  # Where Chrome reads its policy. Change it only to try the script out (for example under HKCU:).
  [string]$PolicyRoot = 'HKLM:\SOFTWARE\Policies\Google\Chrome'
)

$ErrorActionPreference = 'Stop'
$entry = "$ExtensionId;https://clients2.google.com/service/update2/crx"
$key = Join-Path $PolicyRoot 'ExtensionInstallForcelist'

if ($PolicyRoot -like 'HKLM:*' -and -not $WhatIfPreference) {
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell with "Run as administrator" and run this again.'
  }
}

# The list may already hold other extensions: each is a value named 1, 2, 3... Only ours is ever touched.
$values = @{}
if (Test-Path $key) {
  $item = Get-Item $key
  foreach ($name in $item.GetValueNames()) { $values[$name] = [string]$item.GetValue($name) }
}
$ours = @($values.Keys | Where-Object { $values[$_] -eq $ExtensionId -or $values[$_] -like "$ExtensionId;*" })

if ($Remove) {
  foreach ($name in $ours) {
    if ($PSCmdlet.ShouldProcess("$key value $name", 'Remove the Aceva companion')) { Remove-ItemProperty -Path $key -Name $name }
  }
  if ($ours.Count -eq 0) { Write-Host 'The Aceva companion was not on the list. Nothing to remove.' }
  elseif (-not $WhatIfPreference) { Write-Host 'Removed. Chrome uninstalls the extension the next time it reads its policy (restart Chrome).' }
  return
}

if ($ours.Count -gt 0) {
  $slot = $ours[0]
}
else {
  $number = 1
  while ($values.ContainsKey("$number")) { $number++ }
  $slot = "$number"
}

if ($PSCmdlet.ShouldProcess("$key value $slot", "Set to $entry")) {
  # New-Item -Force would empty an existing key, so it is only used when there is none.
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  New-ItemProperty -Path $key -Name $slot -Value $entry -PropertyType String -Force | Out-Null
  Write-Host 'Done. Close every Chrome window and open Chrome again: the Aceva companion is added by itself.'
  Write-Host 'To check: chrome://policy shows ExtensionInstallForcelist, and chrome://extensions shows the companion.'
}
