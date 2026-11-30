# Removes the Aceva Windows helper for the CURRENT Windows user: the browser registrations and the installed files.
# Usage:  powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-Browsers Chrome,Edge,Chromium]
param(
  [ValidateSet('Chrome', 'Edge', 'Chromium')]
  [string[]]$Browsers = @('Chrome', 'Edge', 'Chromium'),
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Aceva\CompanionHelper')
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.aceva.companion'
$registryKeys = @{
  Chrome   = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
  Edge     = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
  Chromium = 'HKCU:\Software\Chromium\NativeMessagingHosts'
}
foreach ($browser in $Browsers) {
  $key = Join-Path $registryKeys[$browser] $hostName
  if (Test-Path $key) {
    Remove-Item -Path $key -Force
    Write-Host "Removed the registration for $browser"
  }
}

# Stop a helper that is still running, then delete the two files this installer created (nothing else in the folder).
Get-Process -Name 'AcevaCompanionHost' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$InstallDir*" } | Stop-Process -Force
foreach ($file in 'AcevaCompanionHost.exe', "$hostName.json", 'no-window-titles') {
  $path = Join-Path $InstallDir $file
  if (Test-Path $path) { Remove-Item -Path $path -Force; Write-Host "Deleted $path" }
}
if ((Test-Path $InstallDir) -and -not (Get-ChildItem $InstallDir -Force)) { Remove-Item -Path $InstallDir -Force }
Write-Host 'The Windows helper is removed.'
