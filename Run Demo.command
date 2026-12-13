#!/bin/bash
# AI Test Agent – one-click local demo for macOS.
# Double-click this file in Finder. First run installs dependencies (a few minutes).
cd "$(dirname "$0")" || exit 1
clear
echo "=============================================="
echo "  AI Test Agent – local demo"
echo "=============================================="

if ! command -v node >/dev/null 2>&1; then
  echo
  echo "Node.js is not installed."
  echo "Install the LTS version from https://nodejs.org, then double-click this file again."
  read -r -p "Press Enter to close..."
  exit 1
fi
echo "Node $(node -v), npm $(npm -v)"

# One-time setup for this Mac (the folder was first prepared on Linux)
if [ ! -f node_modules/.macos-ready ]; then
  echo
  echo "[1/3] Installing dependencies for macOS (first run only)..."
  npm ci --no-audit --no-fund || { echo "npm install failed"; read -r -p "Press Enter to close..."; exit 1; }
  echo
  echo "[2/3] Installing the Chromium browser used for testing (first run only)..."
  npx playwright install chromium || { echo "Browser install failed"; read -r -p "Press Enter to close..."; exit 1; }
  touch node_modules/.macos-ready
fi

echo
echo "[3/3] Terminal demo: DemoShop v1 -> plan + scripts -> deploy UI v2 -> run -> repair -> report"
echo "----------------------------------------------"
npm run demo
echo "----------------------------------------------"
LATEST_REPORT=$(ls -td output/run-* 2>/dev/null | head -1)/report/report.html
if [ -f "$LATEST_REPORT" ]; then
  echo "Opening the HTML report: $LATEST_REPORT"
  open "$LATEST_REPORT"
fi

echo
echo "Starting the desktop app (close its window, or press Ctrl+C here, to stop)..."
if ! npm run desktop; then
  echo
  echo "The desktop app could not start; opening the same UI in your browser instead."
  (sleep 3 && open "http://localhost:5174") &
  npm run ui
fi
