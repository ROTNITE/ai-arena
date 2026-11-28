param(
    [ValidateSet('Both','OpenAI','Zai')][string]$Provider = 'Both',
    [ValidateRange(1,65535)][int]$ArenaPort,
    [ValidateRange(1,65535)][int]$DesktopPort
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'arena-pnpm.ps1')

function Read-ArenaApiKey {
    param([string]$Label)
    $secret = Read-Host ("Ключ разработчика для " + $Label) -AsSecureString
    try {
        $secretAddress = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
        try {
            $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretAddress).Trim()
            if ([string]::IsNullOrWhiteSpace($key)) { throw ("Пустой ключ для " + $Label + ".") }
            if (($key -like 'sk-bridge-*') -or ($key.StartsWith('eyJ') -and ($key -match '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'))) {
                throw 'Нужен ключ API разработчика. Ключи Cookie Bridge и токены веб-сессии не подходят.'
            }
            return $key
        } finally {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretAddress)
        }
    } finally { $secret.Dispose() }
}

$arenaRoot = Split-Path -Parent $PSScriptRoot
$priorOpenAI = $env:AI_ARENA_OPENAI_API_KEY
$priorZai = $env:AI_ARENA_ZAI_API_KEY
$priorArenaPort = $env:AI_ARENA_PORT
$priorDesktopPort = $env:AI_ARENA_DESKTOP_PORT
$binding = $PSBoundParameters
Push-Location -LiteralPath $arenaRoot
try {
    Assert-ArenaNode
    if (-not (Test-Path -LiteralPath 'node_modules/.pnpm')) {
        Invoke-ArenaPnpm 'install' '--frozen-lockfile'
    }
    Invoke-ArenaPnpm 'build'

    if ($binding.ContainsKey('ArenaPort')) { $env:AI_ARENA_PORT = [string]$ArenaPort }
    if ($binding.ContainsKey('DesktopPort')) { $env:AI_ARENA_DESKTOP_PORT = [string]$DesktopPort }
    if ($Provider -in @('Both','OpenAI') -and [string]::IsNullOrWhiteSpace($priorOpenAI)) {
        $env:AI_ARENA_OPENAI_API_KEY = Read-ArenaApiKey 'OpenAI Platform'
    }
    if ($Provider -in @('Both','Zai') -and [string]::IsNullOrWhiteSpace($priorZai)) {
        $env:AI_ARENA_ZAI_API_KEY = Read-ArenaApiKey 'Z.ai API'
    }
    Write-Host 'Откройте «Участники → ChatGPT, Z.ai и DeepSeek» и импортируйте API-профили.'
    & (Join-Path $PSScriptRoot 'windows-start.ps1')
} finally {
    $env:AI_ARENA_OPENAI_API_KEY = $priorOpenAI
    $env:AI_ARENA_ZAI_API_KEY = $priorZai
    $env:AI_ARENA_PORT = $priorArenaPort
    $env:AI_ARENA_DESKTOP_PORT = $priorDesktopPort
    Pop-Location
}
