param([int]$PostgresPort, [int]$WebPort, [switch]$CheckDatabase)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Get-Command node.exe,npm.cmd | Select-Object Name,Source
node.exe --version
Get-Command psql.exe,pg_dump.exe -ErrorAction SilentlyContinue | Select-Object Name,Source
Get-Service -Name '*postgres*' -ErrorAction SilentlyContinue | Select-Object Name,Status
[PSCustomObject]@{ Config = '.env'; Exists = Test-Path (Join-Path $root '.env') }
$ports = node.exe (Join-Path $PSScriptRoot 'env-check.js') --ports
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$ports = $ports | ConvertFrom-Json
if (!$PSBoundParameters.ContainsKey('WebPort')) { $WebPort = $ports.web }
if (!$PSBoundParameters.ContainsKey('PostgresPort')) { $PostgresPort = $ports.postgres }
Write-Host "Frontend, API và WebSocket dùng cùng cổng $WebPort."
$listenPorts = @($PostgresPort,$WebPort | Where-Object { $_ -gt 0 } | Select-Object -Unique)
if ($listenPorts.Count) {
  Get-NetTCPConnection -State Listen -LocalPort $listenPorts -ErrorAction SilentlyContinue |
    Select-Object LocalAddress,LocalPort,OwningProcess
}
Push-Location (Join-Path $root 'server')
try {
  node.exe -e "require.resolve('express'); require.resolve('pg'); require.resolve('ws'); console.log('Dependencies: OK')"
  if ($LASTEXITCODE -ne 0) { Write-Host 'Chạy npm install từ thư mục gốc.' }
} finally { Pop-Location }
if ($CheckDatabase) {
  npm.cmd --prefix $root run db:check
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
