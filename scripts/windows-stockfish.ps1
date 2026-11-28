param(
    [string]$ZipPath,
    [ValidateSet('avx2','sse41-popcnt','x86-64')][string]$Variant = 'avx2'
)
$ErrorActionPreference = 'Stop'
$arenaRoot = Split-Path -Parent $PSScriptRoot
$arenaTools = Join-Path $arenaRoot 'engines'
$arenaTmp = Join-Path ([IO.Path]::GetTempPath()) ('ai-arena-stockfish-' + [Guid]::NewGuid().ToString('N'))
$releaseTag = 'sf_18'
try {
    New-Item -ItemType Directory -Path $arenaTmp -Force | Out-Null
    if ($ZipPath) {
        $zip = (Resolve-Path -LiteralPath $ZipPath).Path
    } else {
        $arch = if ($Variant -eq 'x86-64') { 'x86-64' } else { 'x86-64-' + $Variant }
        $name = 'stockfish-windows-' + $arch + '.zip'
        $headers = @{ 'User-Agent' = 'AI-Arena-Stockfish-Setup'; 'Accept' = 'application/vnd.github+json' }
        $release = Invoke-RestMethod -Uri ('https://api.github.com/repos/official-stockfish/Stockfish/releases/tags/' + $releaseTag) -Headers $headers -TimeoutSec 30
        $asset = $release.assets | Where-Object { $_.name -eq $name } | Select-Object -First 1
        $url = 'https://github.com/official-stockfish/Stockfish/releases/download/' + $releaseTag + '/' + $name
        if (-not $asset -or $asset.browser_download_url -ne $url -or $asset.digest -notmatch '^sha256:[a-fA-F0-9]{64}$') {
            throw 'Official asset or SHA-256 is unavailable. Download the Windows ZIP from stockfishchess.org/download/ and pass -ZipPath.'
        }
        $expected = $asset.digest.Substring(7)
        $zip = Join-Path $arenaTmp $name
        Write-Host ('Downloading Stockfish 18 - ' + $arch)
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $zip -TimeoutSec 180
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) { throw 'Stockfish archive SHA-256 mismatch.' }
    }
    $unpack = Join-Path $arenaTmp 'unpack'
    Expand-Archive -LiteralPath $zip -DestinationPath $unpack -Force
    $binary = Get-ChildItem -LiteralPath $unpack -Recurse -File | Where-Object { $_.Name -match '^stockfish.*\.exe$' } | Select-Object -First 1
    if (-not $binary) { throw 'No Stockfish executable found in the archive.' }
    New-Item -ItemType Directory -Path $arenaTools -Force | Out-Null
    Copy-Item -LiteralPath $binary.FullName -Destination (Join-Path $arenaTools 'stockfish.exe') -Force
    Write-Host 'Stockfish installed. Restart AI Arena and open a chess match.'
} finally {
    if (Test-Path -LiteralPath $arenaTmp) { Remove-Item -LiteralPath $arenaTmp -Recurse -Force }
}
