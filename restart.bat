@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0restart.ps1" %*
set "rc=%errorlevel%"
if not "%rc%"=="0" if not defined LOCALMD_NO_PAUSE pause
exit /b %rc%
