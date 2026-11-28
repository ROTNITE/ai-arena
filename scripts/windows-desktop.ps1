param(
    [string]$DesktopExe,
    [ValidateRange(1,65535)][int]$DesktopPort = 19651,
    [ValidateRange(1,65535)][int]$ArenaPort = 4173,
    [switch]$WithStockfish
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'arena-pnpm.ps1')
if ($DesktopPort -eq $ArenaPort) { throw 'Arena Desktop и AI Arena должны использовать разные порты.' }
$root = Split-Path -Parent $PSScriptRoot
$oldDesktopPort = $env:ARENA_PORT
$oldBridgePort = $env:AI_ARENA_DESKTOP_PORT
$oldArenaPort = $env:AI_ARENA_PORT
Push-Location -LiteralPath $root
try {
    if ($DesktopExe -and -not (Test-Path -LiteralPath $DesktopExe -PathType Leaf)) {
        throw "Arena Desktop EXE не найден: $DesktopExe. Укажите фактический путь (Свойства ярлыка → Объект), либо запустите клиент на известном порту и не передавайте -DesktopExe."
    }
    Assert-ArenaNode
    if ($WithStockfish -and -not (Test-Path -LiteralPath 'engines/stockfish.exe')) {
        & (Join-Path $PSScriptRoot 'windows-stockfish.ps1')
    }
    if (-not (Test-Path -LiteralPath 'node_modules/.pnpm')) {
        Invoke-ArenaPnpm 'install' '--frozen-lockfile'
    }
    Invoke-ArenaPnpm 'build'

    $env:ARENA_PORT = [string]$DesktopPort
    $env:AI_ARENA_DESKTOP_PORT = [string]$DesktopPort
    $env:AI_ARENA_PORT = [string]$ArenaPort
    if ($DesktopExe) {
        $knownPath = (Resolve-Path -LiteralPath $DesktopExe).Path
        if (-not (Test-Path -LiteralPath $knownPath -PathType Leaf) -or [IO.Path]::GetExtension($knownPath) -ne '.exe') {
            throw 'Укажите путь к Arena-Desktop.exe.'
        }
        Start-Process -FilePath $knownPath -WorkingDirectory (Split-Path -Parent $knownPath)
    }
    Write-Host ('Arena Desktop: локальный порт ' + $DesktopPort)
    Write-Host 'Для первого запуска войдите в Arena Desktop. Потом откройте «Участники» и проверьте импорт.'
    & (Join-Path $PSScriptRoot 'windows-start.ps1')
} finally {
    $env:ARENA_PORT = $oldDesktopPort
    $env:AI_ARENA_DESKTOP_PORT = $oldBridgePort
    $env:AI_ARENA_PORT = $oldArenaPort
    Pop-Location
}
