@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0setup.ps1"
set "rc=%errorlevel%"
if not "%rc%"=="0" pause
exit /b %rc%
