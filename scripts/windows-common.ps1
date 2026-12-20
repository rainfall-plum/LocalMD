$ErrorActionPreference = 'Stop'
$script:LocalMDRoot = Split-Path -Parent $PSScriptRoot

function Get-LocalMDNode {
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$node) { throw '未找到 Node.js。请安装 Node.js 24.11 或更新版本，并重新打开终端。' }
    $version = & $node.Source -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^([0-9]+)\.([0-9]+)\.') { throw '无法识别 Node.js 版本。' }
    if ([int]$Matches[1] -lt 24 -or ([int]$Matches[1] -eq 24 -and [int]$Matches[2] -lt 11)) {
        throw "当前 Node.js 是 $version，需要 24.11 或更新版本。"
    }
    $node.Source
}

function Get-LocalMDNpm {
    $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$npm) { throw '未找到 npm。请检查 Node.js 安装，然后重新打开终端。' }
    $npm.Source
}

function Assert-LocalMDProfile {
    if ($env:LOCALMD_CONFIG -and !(Test-Path -LiteralPath $env:LOCALMD_CONFIG -PathType Leaf)) {
        throw 'LOCALMD_CONFIG 指定的配置文件不存在。请检查路径或清除此环境变量。'
    }
}

function Assert-LocalMDBuild([switch]$StopOnly) {
    if (!(Test-Path -LiteralPath 'dist/server/main.js' -PathType Leaf) -or
        (!$StopOnly -and (!(Test-Path -LiteralPath 'dist/web/index.html' -PathType Leaf) -or
        !(Test-Path -LiteralPath 'dist/web/editor.sha256' -PathType Leaf) -or
        !(Test-Path -LiteralPath 'node_modules/fastify' -PathType Container)))) {
        throw '缺少有效构建或依赖。第一次使用请运行 setup.bat，更新源码后请运行 npm run build。'
    }
}

function Initialize-LocalMDProfile([string]$Node) {
    Assert-LocalMDProfile
    if (!$env:LOCALMD_CONFIG -and !(Test-Path -LiteralPath 'localmd.yaml' -PathType Leaf)) {
        & $Node scripts/init.mjs
        if ($LASTEXITCODE -ne 0) { throw '无法生成默认配置。已有笔记不会被覆盖。' }
    }
}

function Clear-LocalMDBuild {
    $root = (Resolve-Path -LiteralPath $LocalMDRoot).ProviderPath
    $want = Join-Path $root 'dist'
    if (!(Test-Path -LiteralPath $want)) { return }
    $directory = Get-Item -LiteralPath $want -Force
    if (!$directory.PSIsContainer -or $directory.FullName -ine $want) {
        throw '目标不是项目下的 dist 目录，已取消清理。'
    }
    $pending = [Collections.Generic.Stack[IO.FileSystemInfo]]::new()
    $pending.Push($directory)
    while ($pending.Count -gt 0) {
        $item = $pending.Pop()
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'dist 中存在链接或联接点，已取消清理。'
        }
        if ($item.PSIsContainer) {
            foreach ($child in Get-ChildItem -LiteralPath $item.FullName -Force) { $pending.Push($child) }
        }
    }
    Write-Host '正在清除项目中的旧 dist 构建……'
    Remove-Item -LiteralPath $want -Recurse -Force
    if (Test-Path -LiteralPath $want) { throw '未能清除旧 dist 目录。' }
}
