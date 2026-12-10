# Makes the zip to upload to the Chrome Web Store.
#   - only the files the extension needs (no tests, no Windows helper, no scripts)
#   - without the development addresses (localhost): the published extension works on the real Aceva site only
#   - without the "key" field: the Web Store gives the published extension its ID (see docs/BROWSER-COMPANION.md)
#
# Usage:  powershell -ExecutionPolicy Bypass -File browser-extension\rollout\package.ps1
param(
  [string]$OutDir = (Join-Path (Split-Path $PSScriptRoot -Parent) 'dist')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$source = Split-Path $PSScriptRoot -Parent
$manifest = Get-Content (Join-Path $source 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json

$sites = @($manifest.content_scripts[0].matches | Where-Object { $_ -like 'https://*' })
if ($sites.Count -eq 0) { throw 'manifest.json lists no https:// address of the Aceva site (content_scripts[0].matches).' }
$manifest.content_scripts[0].matches = $sites
$manifest.host_permissions = @($manifest.host_permissions | Where-Object { $_ -like 'https://*' })
$manifest.PSObject.Properties.Remove('key')
if ($manifest.description.Length -gt 132) { throw "The description is $($manifest.description.Length) characters; the Web Store allows 132." }

$files = @('background.js', 'content.js', 'lib.js', 'popup.html', 'popup.js') +
  @(Get-ChildItem (Join-Path $source 'icons') -Filter '*.png' | ForEach-Object { "icons/$($_.Name)" })

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$zipPath = Join-Path (Resolve-Path $OutDir).Path "aceva-companion-$($manifest.version).zip"
$stream = [System.IO.File]::Open($zipPath, [System.IO.FileMode]::Create)
$zip = New-Object System.IO.Compression.ZipArchive($stream, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  # Entry names use "/" (Compress-Archive in Windows PowerShell writes "\", which the store can reject).
  $entry = $zip.CreateEntry('manifest.json')
  $writer = New-Object System.IO.StreamWriter($entry.Open(), (New-Object System.Text.UTF8Encoding($false)))
  $writer.Write(($manifest | ConvertTo-Json -Depth 10))
  $writer.Dispose()
  foreach ($file in $files) {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $source $file), $file) | Out-Null
  }
}
finally {
  $zip.Dispose()
  $stream.Dispose()
}

Write-Host "Made $zipPath"
Write-Host "It works on: $($sites -join ', ')"
