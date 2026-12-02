param([int]$PostgresPort = 5433, [int]$WebPort = 3000, [switch]$CheckDatabase)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Get-Command node.exe,npm.cmd | Select-Object Name,Source
node.exe --version
Get-Command psql.exe,pg_dump.exe -ErrorAction SilentlyContinue | Select-Object Name,Source
Get-Service -Name '*postgres*' -ErrorAction SilentlyContinue | Select-Object Name,Status
foreach ($candidate in '.env.local','.env','server/.env') {
  [PSCustomObject]@{ Config = $candidate; Exists = Test-Path (Join-Path $root $candidate) }
}
Write-Host "Frontend, API và WebSocket dùng cùng cổng $WebPort."
Get-NetTCPConnection -State Listen -LocalPort $PostgresPort,$WebPort -ErrorAction SilentlyContinue |
  Select-Object LocalAddress,LocalPort,OwningProcess
Push-Location (Join-Path $root 'server')
try {
  node.exe -e "require.resolve('express'); require.resolve('pg'); require.resolve('ws'); console.log('Dependencies: OK')"
  if ($LASTEXITCODE -ne 0) { Write-Host 'Chạy npm install từ thư mục gốc.' }
} finally { Pop-Location }
if ($CheckDatabase) {
  npm.cmd --prefix $root run db:check
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
