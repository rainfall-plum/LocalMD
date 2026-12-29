param([switch]$NoBrowser, [ValidateSet('Default', 'Edge', 'Chrome', 'Manual')][string]$Browser = 'Default')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/windows-common.ps1')
$savedNoBrowser = $env:LOCALMD_NO_BROWSER
if ($NoBrowser) { $env:LOCALMD_NO_BROWSER = '1' }
Push-Location -LiteralPath $LocalMDRoot
try {
    $node = Get-LocalMDNode
    Assert-LocalMDBuild
    Initialize-LocalMDProfile $node
    if ($PSBoundParameters.ContainsKey('Browser')) {
        & $node dist/server/main.js ("--browser=" + $Browser.ToLowerInvariant())
    } else {
        & $node dist/server/main.js
    }
    exit $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    $env:LOCALMD_NO_BROWSER = $savedNoBrowser
    Pop-Location
}
