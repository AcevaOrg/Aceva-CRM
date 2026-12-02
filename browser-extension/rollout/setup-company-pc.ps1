# One-time setup of a COMPANY computer. After it, nobody on the computer installs anything:
#   1. the Windows helper is installed for every Windows account (windows-helper\install.ps1 -AllUsers)
#   2. Chrome adds the Aceva browser companion by itself (force-install.ps1), for every account
# Both then switch on by themselves whenever someone signs in to Aceva.
#
# ONLY for computers the company owns, and only after staff have been told in writing what is recorded
# (docs/BROWSER-COMPANION.md). The extension must be published in the Chrome Web Store first.
#
# Run once per computer in a PowerShell opened with "Run as administrator" (or as a computer start-up script through Group
# Policy or Intune), with the whole browser-extension folder available:
#   powershell -ExecutionPolicy Bypass -File setup-company-pc.ps1 -ExtensionId <the Item ID from the Web Store>
#   ... -WithoutWindowTitles     program names only
#   ... -Remove                  take both off again
#   ... -WhatIf                  say what it would do, changing nothing
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-p]{32}$')]
  [string]$ExtensionId,
  [switch]$WithoutWindowTitles,
  [switch]$Remove,
  # The next three are only for trying the script out away from the real places.
  [string]$InstallDir,
  [string]$RegistryRoot,
  [string]$PolicyRoot
)

$ErrorActionPreference = 'Stop'
$helper = Join-Path (Split-Path $PSScriptRoot -Parent) 'windows-helper'

$places = @{ AllUsers = $true }
if ($InstallDir) { $places.InstallDir = $InstallDir }
if ($RegistryRoot) { $places.RegistryRoot = $RegistryRoot }
$policy = @{ ExtensionId = $ExtensionId; WhatIf = [bool]$WhatIfPreference }
if ($PolicyRoot) { $policy.PolicyRoot = $PolicyRoot }

# Ask for administrator rights before anything is changed, so the setup never stops half-way.
$testRun = $InstallDir -and $RegistryRoot -and $PolicyRoot
if (-not $WhatIfPreference -and -not $testRun) {
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell with "Run as administrator" and run this again.'
  }
}

if ($Remove) {
  & (Join-Path $PSScriptRoot 'force-install.ps1') @policy -Remove
  if ($PSCmdlet.ShouldProcess('Windows helper (all accounts)', 'Remove')) { & (Join-Path $helper 'uninstall.ps1') @places }
  return
}

# The helper first: when Chrome adds the extension, the helper it looks for is already there.
if ($PSCmdlet.ShouldProcess('Windows helper (all accounts)', 'Install')) {
  & (Join-Path $helper 'install.ps1') @places -ExtensionId $ExtensionId -WithoutWindowTitles:$WithoutWindowTitles
}
& (Join-Path $PSScriptRoot 'force-install.ps1') @policy
if (-not $WhatIfPreference) {
  Write-Host ''
  Write-Host 'This computer is ready. Close every Chrome window; the next time Chrome opens, it adds the companion by itself.'
}
