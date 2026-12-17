$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
node dist/server/main.js --stop
exit $LASTEXITCODE
