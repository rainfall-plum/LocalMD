$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Get-Command node -ErrorAction SilentlyContinue)) { throw '未找到 Node.js，无法通知 LocalMD 停止。' }
if (!(Test-Path -LiteralPath 'dist/server/main.js' -PathType Leaf)) { throw '缺少 LocalMD 启动程序，请确认项目位置。' }
node dist/server/main.js --stop
exit $LASTEXITCODE
