# Installs the Aceva Windows helper for the CURRENT Windows user (no administrator rights needed), or with -AllUsers for
# EVERY Windows account on this computer (run once as administrator; for company computers).
#   - builds AcevaCompanionHost.exe from the source next to this script (so you can read what you install)
#   - copies it to %LOCALAPPDATA%\Aceva\CompanionHelper (with -AllUsers: to Program Files\Aceva\CompanionHelper)
#   - tells Chrome and Edge that the Aceva browser companion (and only it) may start it
# It does not run anything at start-up: the browser starts the helper only while a signed-in Aceva tab is open.
#
# Window titles: by default the helper also reports the TITLE of the program's window (hiding links, emails and long numbers;
# never for browsers and password managers). Use -WithoutWindowTitles to report program names only.
#
# Usage:  powershell -ExecutionPolicy Bypass -File install.ps1 [-AllUsers] [-ExtensionId <id>] [-Browsers Chrome,Edge] [-WithoutWindowTitles]
param(
  # The ID of the Aceva browser companion. This one is fixed by the "key" in manifest.json; change it only if you publish the
  # extension under another ID.
  [string]$ExtensionId = 'cdhabffohblknlpmlkanedcgginhapdi',
  [ValidateSet('Chrome', 'Edge', 'Chromium')]
  [string[]]$Browsers = @('Chrome', 'Edge'),
  [switch]$AllUsers,
  [string]$InstallDir,
  # Where the browsers look. Change it only to try the script out.
  [string]$RegistryRoot,
  [switch]$WithoutWindowTitles
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.aceva.companion'

if (-not $RegistryRoot) { $RegistryRoot = if ($AllUsers) { 'HKLM:\SOFTWARE' } else { 'HKCU:\Software' } }
if (-not $InstallDir) {
  $base = if ($AllUsers) { $env:ProgramFiles } else { $env:LOCALAPPDATA }
  $InstallDir = Join-Path $base 'Aceva\CompanionHelper'
}

if ($AllUsers -and $RegistryRoot -like 'HKLM:*') {
  # Every account will start this program, so it must sit where only an administrator can replace it.
  $full = [System.IO.Path]::GetFullPath($InstallDir)
  $protected = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramW6432) | Where-Object { $_ }
  if (-not ($protected | Where-Object { $full.StartsWith("$_\", [System.StringComparison]::OrdinalIgnoreCase) })) {
    throw "With -AllUsers the helper must be installed under Program Files, not in $full."
  }
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'To install for all users, open PowerShell with "Run as administrator" and run this again.'
  }
}

# A running copy holds its file open, which would stop an update.
Get-Process -Name 'AcevaCompanionHost' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$InstallDir\*" } | Stop-Process -Force

& (Join-Path $PSScriptRoot 'build.ps1') -Output $InstallDir

# The helper reads no window titles at all while this file sits next to it.
$noTitles = Join-Path $InstallDir 'no-window-titles'
if ($WithoutWindowTitles) { Set-Content -Path $noTitles -Value 'Program names only: no window titles are read.' }
elseif (Test-Path $noTitles) { Remove-Item $noTitles -Force }

$manifestPath = Join-Path $InstallDir "$hostName.json"
$manifest = [ordered]@{
  name            = $hostName
  description     = 'Aceva browser companion: Windows helper (tells the browser the name of the program in front)'
  path            = (Join-Path $InstallDir 'AcevaCompanionHost.exe')
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
}
# UTF-8 without a byte-order mark: the browsers read this file as plain JSON.
[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))

$registryKeys = @{
  Chrome   = 'Google\Chrome\NativeMessagingHosts'
  Edge     = 'Microsoft\Edge\NativeMessagingHosts'
  Chromium = 'Chromium\NativeMessagingHosts'
}
foreach ($browser in $Browsers) {
  $key = Join-Path (Join-Path $RegistryRoot $registryKeys[$browser]) $hostName
  New-Item -Path $key -Force | Out-Null
  Set-ItemProperty -Path $key -Name '(default)' -Value $manifestPath
  Write-Host "Registered for $browser ($key)"
}

Write-Host ''
Write-Host "Installed in $InstallDir"
if ($AllUsers) { Write-Host 'Installed for every Windows account on this computer.' }
if ($WithoutWindowTitles) { Write-Host 'Window titles are switched OFF: program names only.' }
else { Write-Host 'Window titles are ON (links, emails and long numbers hidden; none for browsers and password managers).' }
Write-Host "Only the extension with ID $ExtensionId may start it. Restart the browser, then open Aceva and sign in:"
Write-Host 'Activity > My activity > Browser companion shows "Windows helper: connected".'
