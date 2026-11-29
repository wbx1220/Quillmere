@echo off
setlocal DisableDelayedExpansion
if not exist "%~dp0scripts\start-quillmere.ps1" (
  echo Please extract the entire Quillmere ZIP into a folder before launching Quillmere.cmd.
  pause
  exit /b 1
)
start "" "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\start-quillmere.ps1"
