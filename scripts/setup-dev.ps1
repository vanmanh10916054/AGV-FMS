$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Get-Command node.exe,npm.cmd | Out-Null
if ((node.exe -p 'const [major,minor]=process.versions.node.split(".").map(Number); Number(major > 22 || major === 22 && minor >= 13)') -ne 1) {
  throw 'AGV FMS cần Node.js phiên bản 22.13 trở lên.'
}
Push-Location $root
try {
  if (!(Test-Path .env)) {
    if ((Test-Path .env.local) -or (Test-Path server/.env)) {
      node.exe scripts/env-check.js --migrate
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } else {
      Copy-Item -LiteralPath .env.example -Destination .env
      Write-Host 'Đã tạo .env mẫu. Điền cấu hình của PostgreSQL Windows.'
    }
  }
  npm.cmd install
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & (Join-Path $PSScriptRoot 'check-environment.ps1')
} finally { Pop-Location }
