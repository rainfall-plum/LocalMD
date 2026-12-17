$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Get-Command node -ErrorAction SilentlyContinue)) { throw '未找到 Node.js，请先准备 Node.js 24.11 或更高版本。' }
node -e "const [major,minor]=process.versions.node.split('.').map(Number); if(major<24||(major===24&&minor<11)) process.exit(1)"
if ($LASTEXITCODE) { throw '需要 Node.js 24.11 或更高版本。' }
if (!(Test-Path -LiteralPath 'dist/server/main.js') -or !(Test-Path -LiteralPath 'dist/web/index.html') -or !(Test-Path -LiteralPath 'node_modules/fastify')) { throw '缺少构建或依赖，请先运行 setup.bat。' }
if ($env:LOCALMD_CONFIG) {
  if (!(Test-Path -LiteralPath $env:LOCALMD_CONFIG -PathType Leaf)) { throw '指定的 LOCALMD_CONFIG 文件不存在。' }
} elseif (!(Test-Path -LiteralPath 'localmd.yaml')) {
  node scripts/init.mjs; if ($LASTEXITCODE) { exit $LASTEXITCODE }
}
node dist/server/main.js
exit $LASTEXITCODE
