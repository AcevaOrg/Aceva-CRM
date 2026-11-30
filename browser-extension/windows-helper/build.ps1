# Builds AcevaCompanionHost.exe from AcevaCompanionHost.cs with the C# compiler that ships with Windows (no SDK needed).
# Usage:  powershell -ExecutionPolicy Bypass -File build.ps1 [-Output <folder>]
param([string]$Output = $PSScriptRoot)

$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw 'The Windows C# compiler (csc.exe, .NET Framework 4) was not found.' }

New-Item -ItemType Directory -Force -Path $Output | Out-Null
$exe = Join-Path $Output 'AcevaCompanionHost.exe'
& $csc /nologo /target:exe /optimize+ /warn:4 "/out:$exe" (Join-Path $PSScriptRoot 'AcevaCompanionHost.cs')
if ($LASTEXITCODE -ne 0) { throw "Build failed (csc exit code $LASTEXITCODE)." }
Write-Host "Built $exe"
