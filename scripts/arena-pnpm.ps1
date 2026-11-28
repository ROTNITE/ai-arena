function Assert-ArenaNode {
    $arenaNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $arenaNode) { throw 'Установите Node.js версии 22.16 или новее и откройте новый PowerShell.' }
    $arenaNodeVersion = & $arenaNode.Source '-p' 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or ([version]$arenaNodeVersion) -lt [version]'22.16.0') {
        throw ('Нужен Node.js версии 22.16 или новее. Обнаружена версия: ' + $arenaNodeVersion)
    }
}

function Invoke-ArenaPnpm {
    $arenaPnpmArgs = @($args)
    $arenaPnpm = Get-Command 'pnpm.cmd', 'pnpm.exe', 'pnpm' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($arenaPnpm) {
        & $arenaPnpm.Source @arenaPnpmArgs
    } else {
        $arenaNpm = Get-Command 'npm.cmd' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $arenaNpm) { throw 'Не найден ни pnpm, ни npm.cmd. Установите Node.js вместе с npm и откройте новый PowerShell.' }
        $arenaPackage = Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json
        $arenaPnpmSpec = $arenaPackage.packageManager
        if ($arenaPnpmSpec -notmatch '^pnpm@\d+\.\d+\.\d+$') { throw 'В package.json не закреплена версия pnpm.' }
        Write-Host ('pnpm не найден в PATH. Используется ' + $arenaPnpmSpec + ' через кэш npm.')
        & $arenaNpm.Source 'exec' '--yes' "--package=$arenaPnpmSpec" '--' 'pnpm' @arenaPnpmArgs
    }
    if ($LASTEXITCODE -ne 0) {
        throw ('Команда pnpm ' + ($arenaPnpmArgs -join ' ') + ' завершилась с кодом ' + $LASTEXITCODE)
    }
}
