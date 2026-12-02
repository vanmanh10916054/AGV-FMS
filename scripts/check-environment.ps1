param([int]$PostgresPort = 5433, [int]$WebPort = 3000, [switch]$CheckDatabase)
$ErrorActionPreference = 'Stop'
Get-Command node.exe,npm.cmd | Select-Object Name,Source
node.exe --version
Get-Service -Name '*postgres*' -ErrorAction SilentlyContinue | Select-Object Name,Status
Get-NetTCPConnection -State Listen -LocalPort $PostgresPort,$WebPort -ErrorAction SilentlyContinue |
  Select-Object LocalAddress,LocalPort,OwningProcess
if ($CheckDatabase) {
  $root = Split-Path -Parent $PSScriptRoot
  npm.cmd --prefix $root run db:check
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
