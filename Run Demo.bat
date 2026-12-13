@echo off
rem AI Test Agent - one-click local demo for Windows.
rem Double-click this file in File Explorer. The first run installs dependencies (a few minutes).
setlocal
cd /d "%~dp0"
title AI Test Agent - local demo
echo ==============================================
echo   AI Test Agent - local demo
echo ==============================================

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is not installed.
  echo Install the LTS version from https://nodejs.org, then double-click this file again.
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo Node %%v

if not exist "node_modules\.windows-ready" (
  echo.
  echo [1/3] Installing dependencies - first run only...
  call npm ci --no-audit --no-fund
  if errorlevel 1 goto :fail
  echo.
  echo [2/3] Installing the Chromium browser used for testing - first run only...
  call npx playwright install chromium
  if errorlevel 1 goto :fail
  type nul > "node_modules\.windows-ready"
)

echo.
echo [3/3] Terminal demo: DemoShop v1 - plan and scripts - deploy UI v2 - run - repair - report
echo ----------------------------------------------
call npm run demo
echo ----------------------------------------------

set "LATEST="
for /f "delims=" %%d in ('dir /b /ad /o-d "output\run-*" 2^>nul') do if not defined LATEST set "LATEST=%%d"
if defined LATEST if exist "output\%LATEST%\report\report.html" (
  echo Opening the HTML report: output\%LATEST%\report\report.html
  start "" "output\%LATEST%\report\report.html"
)

echo.
echo Starting the desktop app - close its window, or press Ctrl+C here, to stop...
call npm run desktop
if errorlevel 1 (
  echo The desktop app could not start; opening the same UI in your browser instead.
  start "" http://localhost:5174
  call npm run ui
)
goto :eof

:fail
echo.
echo Setup failed - see the messages above.
pause
exit /b 1
