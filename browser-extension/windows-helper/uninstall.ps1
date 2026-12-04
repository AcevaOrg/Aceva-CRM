# Removes the Aceva Windows helper for the CURRENT Windows user, or with -AllUsers the one installed for every account (as
# administrator): the browser registrations and the installed files.
# Usage:  powershell -ExecutionPolicy Bypass -File uninstall.ps1 [-AllUsers] [-Browsers Chrome,Edge,Chromium]
param(
  [ValidateSet('Chrome', 'Edge', 'Chromium')]
  [string[]]$Browsers = @('Chrome', 'Edge', 'Chromium'),
  [switch]$AllUsers,
  [string]$InstallDir,
  # Where the browsers look. Change it only to try the script out.
  [string]$RegistryRoot
)

$ErrorActionPreference = 'Stop'
$hostName = 'com.aceva.companion'

if (-not $RegistryRoot) { $RegistryRoot = if ($AllUsers) { 'HKLM:\SOFTWARE' } else { 'HKCU:\Software' } }
if (-not $InstallDir) {
  $base = if ($AllUsers) { $env:ProgramFiles } else { $env:LOCALAPPDATA }
  $InstallDir = Join-Path $base 'Aceva\CompanionHelper'
}
if ($AllUsers -and $RegistryRoot -like 'HKLM:*') {
  $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'To remove it for all users, open PowerShell with "Run as administrator" and run this again.'
  }
}

$registryKeys = @{
  Chrome   = 'Google\Chrome\NativeMessagingHosts'
  Edge     = 'Microsoft\Edge\NativeMessagingHosts'
  Chromium = 'Chromium\NativeMessagingHosts'
}
foreach ($browser in $Browsers) {
  $key = Join-Path (Join-Path $RegistryRoot $registryKeys[$browser]) $hostName
  if (Test-Path $key) {
    Remove-Item -Path $key -Force
    Write-Host "Removed the registration for $browser"
  }
}

# Stop a helper that is still running, then delete the three files this installer creates (nothing else in the folder).
Get-Process -Name 'AcevaCompanionHost' -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$InstallDir\*" } | Stop-Process -Force
Start-Sleep -Milliseconds 300
foreach ($file in 'AcevaCompanionHost.exe', "$hostName.json", 'no-window-titles') {
  $path = Join-Path $InstallDir $file
  if (Test-Path $path) { Remove-Item -Path $path -Force; Write-Host "Deleted $path" }
}
if ((Test-Path $InstallDir) -and -not (Get-ChildItem $InstallDir -Force)) { Remove-Item -Path $InstallDir -Force }
Write-Host 'The Windows helper is removed.'
