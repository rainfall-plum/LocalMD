$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Test-Path -LiteralPath 'dist/server/main.js') -or !(Test-Path -LiteralPath 'dist/web/index.html') -or !(Test-Path -LiteralPath 'node_modules/fastify')) { throw 'Run setup.bat first.' }
if (!(Test-Path -LiteralPath 'localmd.yaml')) { node scripts/init.mjs; if ($LASTEXITCODE) { exit $LASTEXITCODE } }
node dist/server/main.js
exit $LASTEXITCODE
