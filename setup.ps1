$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
node -e "if (parseInt(process.versions.node)<24) process.exit(1)"
if ($LASTEXITCODE) { throw 'Node.js 24.11 or newer required.' }
npm.cmd ci --no-audit --no-fund --registry=https://registry.npmjs.org
if ($LASTEXITCODE) { throw 'npm ci failed.' }
node scripts/vendor.mjs
if ($LASTEXITCODE) { throw 'PlantUML download failed.' }
npm.cmd run build
if ($LASTEXITCODE) { throw 'Build failed.' }
node scripts/init.mjs
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Write-Host 'Ready. Edit localmd.yaml and run start.bat.'
