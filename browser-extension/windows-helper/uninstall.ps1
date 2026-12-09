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
  # Same place as install.ps1 uses, from a 64-bit or a 32-bit PowerShell window.
  $programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles }
  $base = if ($AllUsers) { $programFiles } else { $env:LOCALAPPDATA }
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
# For every account the registration sits in both registry views of a 64-bit Windows (see install.ps1): remove both.
$bothViews = $AllUsers -and -not $PSBoundParameters.ContainsKey('RegistryRoot')
$views = if ([Environment]::Is64BitOperatingSystem) { @('Registry64', 'Registry32') } else { @('Default') }
foreach ($browser in $Browsers) {
  if ($bothViews) {
    $removed = $false
    foreach ($view in $views) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', $view)
      try {
        $sub = "SOFTWARE\$($registryKeys[$browser])\$hostName"
        $existing = $base.OpenSubKey($sub)
        if ($existing) { $existing.Close(); $base.DeleteSubKeyTree($sub, $false); $removed = $true }
      }
      finally { $base.Close() }
    }
    if ($removed) { Write-Host "Removed the registration for $browser" }
  }
  else {
    $key = Join-Path (Join-Path $RegistryRoot $registryKeys[$browser]) $hostName
    if (Test-Path $key) {
      Remove-Item -Path $key -Force
      Write-Host "Removed the registration for $browser"
    }
  }
}

# Stop a helper that is still running, then delete the three files this installer creates (nothing else in the folder).
# Found through Windows' process list (CIM): a 32-bit PowerShell window cannot read where a running 64-bit program lives.
$installPrefix = [System.IO.Path]::GetFullPath($InstallDir).TrimEnd('\') + '\'
Get-CimInstance Win32_Process -Filter "Name='AcevaCompanionHost.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installPrefix, [System.StringComparison]::OrdinalIgnoreCase) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 300
foreach ($file in 'AcevaCompanionHost.exe', "$hostName.json", 'no-window-titles') {
  $path = Join-Path $InstallDir $file
  if (Test-Path $path) { Remove-Item -Path $path -Force; Write-Host "Deleted $path" }
}
if ((Test-Path $InstallDir) -and -not (Get-ChildItem $InstallDir -Force)) { Remove-Item -Path $InstallDir -Force }
Write-Host 'The Windows helper is removed.'
