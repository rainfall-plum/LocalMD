param()
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts/windows-common.ps1')
Push-Location -LiteralPath $LocalMDRoot
try {
    $node = Get-LocalMDNode
    $npm = Get-LocalMDNpm
    Assert-LocalMDProfile
    & $node scripts/check-running.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host '正在安装锁定的依赖……'
    & $npm ci --no-audit --no-fund --registry=https://registry.npmjs.org
    if ($LASTEXITCODE -ne 0) { throw 'npm 依赖安装失败。请查看上方错误，检查网络和可用磁盘空间后重试。' }
    Write-Host '正在检查离线图表组件……'
    & $node scripts/vendor.mjs
    if ($LASTEXITCODE -ne 0) { throw '无法准备离线图表组件。请查看上方错误后重试。' }
    Write-Host '正在构建 LocalMD……'
    & $npm run build
    if ($LASTEXITCODE -ne 0) { throw '构建失败。请查看上方错误后重试。' }
    Initialize-LocalMDProfile $node
    Write-Host '准备完成。运行 start.bat 启动。'
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    Pop-Location
}
