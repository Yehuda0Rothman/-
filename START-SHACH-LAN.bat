@echo off
setlocal
cd /d "%~dp0"

if not exist "node-runtime\node.exe" (
  echo Missing the portable Node.js runtime. Please extract the complete ZIP again.
  pause
  exit /b 1
)

if not exist "node_modules\ws\package.json" (
  echo Missing server dependencies. Please extract the complete ZIP again.
  pause
  exit /b 1
)

echo.
echo Starting SHACH local server...
echo Keep this window open while playing.
echo When the addresses appear below, open the /lan address on both computers.
echo.

"node-runtime\node.exe" server.js

echo.
echo SHACH server stopped.
pause
