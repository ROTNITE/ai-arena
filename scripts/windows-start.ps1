$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'arena-pnpm.ps1')
$arenaRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $arenaRoot
try {
    Assert-ArenaNode
    if (-not (Test-Path -LiteralPath 'dist/web/index.html')) { throw 'Сначала запустите scripts/windows-build.ps1.' }
    $arenaPort = if ($env:AI_ARENA_PORT) { [int]$env:AI_ARENA_PORT } else { 4173 }
    if ($arenaPort -lt 1 -or $arenaPort -gt 65535) { throw 'Некорректный AI_ARENA_PORT.' }
    $arenaUrl = 'http://127.0.0.1:' + $arenaPort
    Write-Host ('AI Arena: ' + $arenaUrl)
    $arenaOpen = Start-Job -ScriptBlock {
        param($arenaTarget)
        Remove-Item Env:AI_ARENA_OPENAI_API_KEY, Env:AI_ARENA_ZAI_API_KEY, Env:AI_ARENA_DEEPSEEK_API_KEY -ErrorAction SilentlyContinue
        for ($arenaAttempt = 0; $arenaAttempt -lt 30; $arenaAttempt++) {
            try {
                $arenaHealth = Invoke-RestMethod -Uri ($arenaTarget + '/health') -TimeoutSec 1
                if ($arenaHealth.ok -and $arenaHealth.appVersion -eq '1.0.0') {
                    Start-Process -FilePath $arenaTarget
                    return
                }
            } catch {}
            Start-Sleep -Milliseconds 350
        }
    } -ArgumentList $arenaUrl
    & node 'dist/server/apps/server/src/index.js'
    if ($LASTEXITCODE -ne 0) { throw ('Сервер завершился с кодом ' + $LASTEXITCODE) }
} finally {
    if ($arenaOpen) { Remove-Job -Job $arenaOpen -Force -ErrorAction SilentlyContinue }
    Pop-Location
}
