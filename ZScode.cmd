@echo off
setlocal DisableDelayedExpansion
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_COMPILE_CACHE="
set "NODE_NO_WARNINGS="
if /i "%~1"=="--set-key" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File "%~dp0scripts\save-key.ps1"
  exit /b
)
set "ZSNODE=%~dp0vendor\node\node.exe"
if not exist "%ZSNODE%" (
  set "ZSNODE="
  for %%P in (node.exe) do set "ZSNODE=%%~$PATH:P"
)
if not defined ZSNODE (
  echo ZScode: install Node.js 24.13+ or download the Windows x64 portable package. 1>&2
  exit /b 1
)
"%ZSNODE%" "%~dp0src\cli.ts" %*
exit /b %ERRORLEVEL%
