$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'arena-pnpm.ps1')
$arenaRoot = Split-Path -Parent $PSScriptRoot
$arenaPriorData = $env:AI_ARENA_DATA_DIR
Push-Location -LiteralPath $arenaRoot
try {
    Assert-ArenaNode
    Invoke-ArenaPnpm 'install' '--frozen-lockfile'
    Invoke-ArenaPnpm 'build'
    $env:AI_ARENA_DATA_DIR = Join-Path ([IO.Path]::GetTempPath()) ('ai-arena-smoke-' + [guid]::NewGuid())
    Invoke-ArenaPnpm 'db:migrate'
    @'
import { createServer } from './dist/server/apps/server/src/api.js';
const { app } = createServer();
try {
  const health = await app.inject('/health');
  const root = await app.inject({ url: '/dashboard', headers: { accept: 'text/html' } });
  if (health.statusCode !== 200 || !health.json().ok || root.statusCode !== 200) throw new Error('Smoke check failed');
  console.log('Smoke: SQLite, health and production HTML OK');
} finally { await app.close(); }
'@ | node --input-type=module
    if ($LASTEXITCODE -ne 0) { throw 'Проверка production-сборки завершилась ошибкой.' }
    Write-Host ('Сборка: ' + (Join-Path $arenaRoot 'dist'))
} finally {
    $env:AI_ARENA_DATA_DIR = $arenaPriorData
    Pop-Location
}
