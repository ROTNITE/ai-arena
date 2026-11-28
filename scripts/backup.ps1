$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'arena-pnpm.ps1')
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    Assert-ArenaNode
    Invoke-ArenaPnpm 'db:backup'
} finally { Pop-Location }
