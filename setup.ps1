$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (!(Get-Command node -ErrorAction SilentlyContinue) -or !(Get-Command npm.cmd -ErrorAction SilentlyContinue)) { throw '未找到 Node.js 或 npm，请先准备 Node.js 24.11 或更高版本。' }
node -e "const [major,minor]=process.versions.node.split('.').map(Number); if(major<24||(major===24&&minor<11)) process.exit(1)"
if ($LASTEXITCODE) { throw '需要 Node.js 24.11 或更高版本。' }
npm.cmd ci --no-audit --no-fund --registry=https://registry.npmjs.org
if ($LASTEXITCODE) { throw 'npm ci failed.' }
node scripts/vendor.mjs
if ($LASTEXITCODE) { throw 'PlantUML download failed.' }
npm.cmd run build
if ($LASTEXITCODE) { throw 'Build failed.' }
node scripts/init.mjs
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Write-Host 'Ready. Edit localmd.yaml and run start.bat.'
