# Aceva Windows helper: read-only check. Changes nothing, sends nothing. Prints OK or PROBLEM for each thing that must be true.
$id = 'cdhabffohblknlpmlkanedcgginhapdi'
$hostName = 'com.aceva.companion'
function Say($ok, $text) { if ($ok) { Write-Host "  OK       $text" -ForegroundColor Green } else { Write-Host "  PROBLEM  $text" -ForegroundColor Red } }

# Where is the helper registered for a browser? For this account, or for every account (a 64-bit Windows keeps the
# every-account registration in a 64-bit and a 32-bit registry view; Chrome and Edge may look in either).
function Find-Registration($browserKey) {
  $sub = "SOFTWARE\$browserKey\$hostName"
  $places = @(New-Object psobject -Property @{ Where = 'this account'; Hive = 'CurrentUser'; View = 'Default' })
  if ([Environment]::Is64BitOperatingSystem) {
    $places += New-Object psobject -Property @{ Where = 'every account, 64-bit registry'; Hive = 'LocalMachine'; View = 'Registry64' }
    $places += New-Object psobject -Property @{ Where = 'every account, 32-bit registry'; Hive = 'LocalMachine'; View = 'Registry32' }
  } else {
    $places += New-Object psobject -Property @{ Where = 'every account'; Hive = 'LocalMachine'; View = 'Default' }
  }
  foreach ($p in $places) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($p.Hive, $p.View)
    try {
      $k = $base.OpenSubKey($sub)
      if ($k) { $v = $k.GetValue(''); $k.Close(); if ($v) { return New-Object psobject -Property @{ Where = $p.Where; Path = [string]$v } } }
    } finally { $base.Close() }
  }
  return $null
}

Write-Host "`n0. This computer"
Write-Host "  Windows is $(if ([Environment]::Is64BitOperatingSystem) { '64-bit' } else { '32-bit' }); this PowerShell window is $(if ([Environment]::Is64BitProcess) { '64-bit' } else { '32-bit' }). The helper works with either."

Write-Host "`n1. Who is who"
$me = whoami
Write-Host "  This window runs as: $me"
$chromeProcs = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue)
$chromeUsers = @($chromeProcs | ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue; if ($o -and $o.User) { "$($o.Domain)\$($o.User)" } } | Sort-Object -Unique)
if ($chromeProcs.Count -eq 0) { Write-Host "  Chrome is not running right now." }
elseif ($chromeUsers.Count -eq 0) { Write-Host "  Chrome is running (its Windows account could not be read)." }
else { Write-Host "  Chrome runs as:      $($chromeUsers -join ', ')"; Say ($chromeUsers.Count -eq 1 -and $chromeUsers[0] -ieq $me) 'Chrome runs under the same Windows account as this window (the helper was installed for THIS account)' }

Write-Host "`n2. The helper is registered for this Windows account (or for every account)"
$regPath = $null
foreach ($b in @(@('Chrome', 'Google\Chrome\NativeMessagingHosts'), @('Edge', 'Microsoft\Edge\NativeMessagingHosts'))) {
  $found = Find-Registration $b[1]
  Say ([bool]$found) "$($b[0]): registered$(if ($found) { " ($($found.Where)) -> $($found.Path)" })"
  if ($b[0] -eq 'Chrome' -and $found) { $regPath = $found.Path }
}
$exe = $null
if ($regPath) {
  $fileThere = Test-Path -LiteralPath $regPath
  Say $fileThere "The registration file exists"
  if ($fileThere) {
    try {
      $m = Get-Content -LiteralPath $regPath -Raw | ConvertFrom-Json
      Say ($m.allowed_origins -contains "chrome-extension://$id/") "It allows the Aceva extension ($id)"
      $exe = $m.path
      Say (Test-Path -LiteralPath $exe) "The helper program exists: $exe"
    } catch { Say $false "The registration file is not valid JSON: $($_.Exception.Message)" }
  }
}

Write-Host "`n3. Windows lets the helper run"
if ($exe -and (Test-Path -LiteralPath $exe)) {
  try {
    $front = (& $exe --once) 2>&1 | Out-String
    Say ($LASTEXITCODE -eq 0) "The helper started and answered: $($front.Trim())"
  } catch { Say $false "The helper could not be started: $($_.Exception.Message) (antivirus or a Windows policy may be blocking it)" }
}
$det = @(Get-MpThreatDetection -ErrorAction SilentlyContinue | Where-Object { $_.Resources -like '*Aceva*' })
Say ($det.Count -eq 0) "Windows Defender has not flagged any Aceva file$(if ($det.Count) { ' (' + $det.Count + ' detection(s): ' + (($det | Select-Object -First 2 -ExpandProperty Resources) -join '; ') + ')' })"

Write-Host "`n4. Is the helper running right now? (it runs only while a signed-in Aceva tab is open)"
$run = @(Get-Process AcevaCompanionHost -ErrorAction SilentlyContinue)
if ($run.Count -eq 0) { Write-Host '  Not running right now' }
else {
  # How Windows runs it: as 64-bit on a 64-bit Windows, as 32-bit on a 32-bit Windows (WOW64 = a 32-bit program on 64-bit Windows).
  Add-Type -Namespace Aceva -Name Win -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern bool IsWow64Process(System.IntPtr process, out bool wow64);' -ErrorAction SilentlyContinue
  $mode = ''
  try {
    $w = $false
    if ([Aceva.Win]::IsWow64Process($run[0].Handle, [ref]$w)) {
      $mode = if ($w -or -not [Environment]::Is64BitOperatingSystem) { ', as a 32-bit program' } else { ', as a 64-bit program' }
    }
  } catch { }
  Write-Host "  Running (started $($run[0].StartTime)$mode)"
}

Write-Host "`n5. The extension inside Chrome"
Add-Type -AssemblyName System.Web.Extensions
$js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$js.MaxJsonLength = [int]::MaxValue
$found = $false
$userData = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
if (-not (Test-Path $userData)) { Write-Host "  No Chrome profile folder for this Windows account ($userData)." }
else {
  foreach ($profile in Get-ChildItem $userData -Directory | Where-Object { $_.Name -eq 'Default' -or $_.Name -like 'Profile *' }) {
    foreach ($file in 'Secure Preferences', 'Preferences') {
      $p = Join-Path $profile.FullName $file
      if (-not (Test-Path $p)) { continue }
      try {
        $fs = [IO.File]::Open($p, 'Open', 'Read', 'ReadWrite'); $sr = New-Object IO.StreamReader($fs); $text = $sr.ReadToEnd(); $sr.Dispose(); $fs.Dispose()
        $o = $js.DeserializeObject($text)
        $ext = $o['extensions']
        $all = if ($ext -and $ext['settings']) { $ext['settings'] } else { $null }
        $s = if ($all -and $all.ContainsKey($id)) { $all[$id] } else { $null }
      } catch { Write-Host "  (could not read $file of profile '$($profile.Name)': $($_.Exception.Message))"; continue }
      if ($s) {
        $found = $true
        $api = @($s['active_permissions']['api']) + @($s['granted_permissions']['api'])
        $off = $s['disable_reasons']
        $isOff = $off -and (@($off) | Where-Object { $_ -ne 0 }).Count -gt 0
        Write-Host "  Chrome profile '$($profile.Name)' has the extension"
        Write-Host "    loaded from folder: $($s['path'])"
        Say (Test-Path -LiteralPath $s['path']) "That folder exists"
        Say (-not $isOff) "The extension is switched on (not disabled)"
        Say ($api -contains 'nativeMessaging') "It has the permission to talk to the Windows helper (nativeMessaging)"
        break
      }
    }
  }
  if (-not $found) { Write-Host "  The extension with ID $id was not found in any Chrome profile of this Windows account." }
}
Write-Host "`nDone. Nothing was changed."
