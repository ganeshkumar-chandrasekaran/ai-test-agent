@echo off
rem Opens only the AI Test Agent desktop app (no terminal demo).
cd /d "%~dp0"
title AI Test Agent
if not exist "node_modules" (
  echo Dependencies are not installed yet. Double-click "Run Demo.bat" once first.
  pause
  exit /b 1
)
echo Starting the AI Test Agent desktop app - close its window, or press Ctrl+C here, to stop...
call npm run desktop
if errorlevel 1 pause
