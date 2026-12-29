@echo off
setlocal
set "LOCALMD_LAUNCH_BROWSER=manual"
set "LOCALMD_NO_BROWSER="
call "%~dp0start.bat"
exit /b %errorlevel%
