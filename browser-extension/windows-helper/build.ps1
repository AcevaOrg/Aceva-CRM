# Builds AcevaCompanionHost.exe from AcevaCompanionHost.cs with the C# compiler that ships with Windows (no SDK needed).
#
# 32-bit and 64-bit: by default ("anycpu") this makes ONE program that Windows runs as 64-bit on a 64-bit Windows and as 32-bit
# on a 32-bit Windows, so the same file and the same install work on both. Use -Platform x86 or x64 only to test one of them.
# (The compiler's own bit size does not matter: both csc.exe copies make the same program.)
#
# Usage:  powershell -ExecutionPolicy Bypass -File build.ps1 [-Output <folder>] [-Platform anycpu|x86|x64]
param(
  [string]$Output = $PSScriptRoot,
  [ValidateSet('anycpu', 'x86', 'x64')]
  [string]$Platform = 'anycpu'
)

$ErrorActionPreference = 'Stop'
# A 64-bit Windows has both compilers, a 32-bit Windows only the second one.
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw 'The Windows C# compiler (csc.exe, .NET Framework 4) was not found.' }

New-Item -ItemType Directory -Force -Path $Output | Out-Null
$exe = Join-Path $Output 'AcevaCompanionHost.exe'
& $csc /nologo /target:exe /optimize+ /warn:4 "/platform:$Platform" "/out:$exe" (Join-Path $PSScriptRoot 'AcevaCompanionHost.cs')
if ($LASTEXITCODE -ne 0) { throw "Build failed (csc exit code $LASTEXITCODE)." }
Write-Host "Built $exe ($Platform)"
