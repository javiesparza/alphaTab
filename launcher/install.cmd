@echo off
rem Installs the alphaTab desktop launcher for the current user. See README.md.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set result=%errorlevel%
pause
exit /b %result%
