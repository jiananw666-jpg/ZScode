@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist "node_modules\typescript\bin\tsc" (
  echo Run npm ci --ignore-scripts for development. 1>&2
  popd
  exit /b 1
)
if exist "vendor\node\node.exe" (
  "vendor\node\node.exe" "node_modules\typescript\bin\tsc" --project tsconfig.json
) else (
  node "node_modules\typescript\bin\tsc" --project tsconfig.json
)
set "zsexit=%ERRORLEVEL%"
popd
exit /b %zsexit%
