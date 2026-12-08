@echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules\ws\package.json" (
  echo Missing server dependencies. Please extract the complete ZIP again.
  pause
  exit /b 1
)

if not exist "node_modules\chess.js\package.json" (
  echo Missing server dependencies. Please extract the complete ZIP again.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found in PATH.
  echo Install Node.js or add its installation folder to PATH, then try again.
  pause
  exit /b 1
)

echo.
echo Starting SHACH local server...
echo Keep this window open while playing.
echo When the addresses appear below, open the /lan address on both computers.
echo.

node server.js

echo.
echo SHACH server stopped.
pause
