@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\check-cas.ps1" -Interactive
set "checkResult=%errorlevel%"
pause
exit /b %checkResult%
