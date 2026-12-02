$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Get-Command node.exe,npm.cmd | Out-Null
if ((node.exe -p 'Number(process.versions.node.split(".")[0])') -lt 22) {
  throw 'AGV FMS cần Node.js phiên bản 22 trở lên.'
}
Push-Location $root
try {
  if (!(Test-Path .env) -and !(Test-Path .env.local) -and !(Test-Path server/.env)) {
    Copy-Item -LiteralPath .env.example -Destination .env
    Write-Host 'Đã tạo .env mẫu. Điền cấu hình của PostgreSQL Windows.'
  }
  npm.cmd install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & (Join-Path $PSScriptRoot 'check-environment.ps1')
} finally { Pop-Location }
