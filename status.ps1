param()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/windows-common.ps1')
Push-Location -LiteralPath $LocalMDRoot
try {
    $node = Get-LocalMDNode
    Assert-LocalMDProfile
    Assert-LocalMDBuild -StopOnly
    & $node dist/server/main.js --status
    exit $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    Pop-Location
}
