@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0start.ps1"
set "rc=%errorlevel%"
if not "%rc%"=="0" pause
exit /b %rc%
