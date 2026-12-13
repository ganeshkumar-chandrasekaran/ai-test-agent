@echo off
rem Installs Cypress 16 (first run only) and runs the demo with Cypress and Playwright.
cd /d "%~dp0"
title AI Test Agent - Cypress check
if not exist "node_modules" (
  echo Dependencies are not installed yet. Double-click "Run Demo.bat" once first.
  pause
  exit /b 1
)
if not exist "node_modules\cypress" (
  echo [1/3] Installing Cypress 16 - first run only, downloads about 250 MB...
  call npm install -D cypress@16 --no-audit --no-fund
  if errorlevel 1 goto :fail
) else (
  echo [1/3] Cypress is already installed.
)
echo.
echo [2/3] Verifying the Cypress app...
call npx cypress verify
if errorlevel 1 goto :fail
echo.
echo [3/3] Demo with Cypress and Playwright - UI v2 deployed before the run
call npm run demo -- --frameworks cypress,playwright
pause
goto :eof

:fail
echo Cypress setup failed - see the messages above.
pause
exit /b 1
