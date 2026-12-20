param([switch]$Build, [switch]$CleanBuild, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/windows-common.ps1')
$savedNoBrowser = $env:LOCALMD_NO_BROWSER
if ($NoBrowser) { $env:LOCALMD_NO_BROWSER = '1' }
Push-Location -LiteralPath $LocalMDRoot
try {
    $node = Get-LocalMDNode
    Assert-LocalMDProfile
    Assert-LocalMDBuild -StopOnly
    if ($Build -or $CleanBuild) { $npm = Get-LocalMDNpm }
    else { Assert-LocalMDBuild }
    & $node dist/server/main.js --stop
    if ($LASTEXITCODE -ne 0) { throw '未能确认旧服务已经停止，已取消重启。' }
    if ($Build -or $CleanBuild) {
        & $node scripts/check-running.mjs
        if ($LASTEXITCODE -ne 0) { throw '仍有 LocalMD 服务运行，已取消构建。' }
        if ($CleanBuild) { Clear-LocalMDBuild }
        Write-Host '正在重新构建 LocalMD……'
        & $npm run build
        if ($LASTEXITCODE -ne 0) { throw '重新构建失败，服务未启动；请处理构建错误后再运行 start.bat。' }
    }
    Assert-LocalMDBuild
    Initialize-LocalMDProfile $node
    Write-Host '正在启动 LocalMD……'
    & $node dist/server/main.js
    exit $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    $env:LOCALMD_NO_BROWSER = $savedNoBrowser
    Pop-Location
}
