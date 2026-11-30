# Installs the Aceva Windows helper for the CURRENT Windows user (no administrator rights needed).
#   - builds AcevaCompanionHost.exe from the source next to this script (so you can read what you install)
#   - copies it to %LOCALAPPDATA%\Aceva\CompanionHelper
#   - tells Chrome and Edge that the Aceva browser companion (and only it) may start it
# It does not run anything at start-up: the browser starts the helper only while a signed-in Aceva tab is open.
#
# Window titles: by default the helper also reports the TITLE of the program's window (hiding links, emails and long numbers;
# never for browsers and password managers). Use -WithoutWindowTitles to report program names only.
#
# Usage:  powershell -ExecutionPolicy Bypass -File install.ps1 [-ExtensionId <id>] [-Browsers Chrome,Edge] [-WithoutWindowTitles]
param(
  # The ID of the Aceva browser companion. This one is fixed by the "key" in manifest.json; change it only if you publish the
  # extension under another ID.
  [string]$ExtensionId = 'cdhabffohblknlpmlkanedcgginhapdi',
  [ValidateSet('Chrome', 'Edge', 'Chromium')]
  [string[]]$Browsers = @('Chrome', 'Edge'),
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Aceva\CompanionHelper'),
  [switch]$WithoutWindowTitles
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.aceva.companion'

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
  Chrome   = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
  Edge     = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
  Chromium = 'HKCU:\Software\Chromium\NativeMessagingHosts'
}
foreach ($browser in $Browsers) {
  $key = Join-Path $registryKeys[$browser] $hostName
  New-Item -Path $key -Force | Out-Null
  Set-ItemProperty -Path $key -Name '(default)' -Value $manifestPath
  Write-Host "Registered for $browser ($key)"
}

Write-Host ''
Write-Host "Installed in $InstallDir"
if ($WithoutWindowTitles) { Write-Host 'Window titles are switched OFF: program names only.' }
else { Write-Host 'Window titles are ON (links, emails and long numbers hidden; none for browsers and password managers).' }
Write-Host "Only the extension with ID $ExtensionId may start it. Restart the browser, then open Aceva and sign in:"
Write-Host 'Activity > My activity > Browser companion shows "Windows helper: connected".'
