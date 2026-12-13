#!/bin/bash
# Installs Cypress (first run only) and runs the demo with Cypress + Playwright.
# Everything is also written to cypress-check.log in this folder.
cd "$(dirname "$0")" || exit 1
clear
{
  echo "=============================================="
  echo "  AI Test Agent – Cypress check  ($(date))"
  echo "=============================================="
  if [ ! -d node_modules/cypress ]; then
    echo "[1/3] Installing Cypress 16 (first run only, downloads ~250 MB)..."
    npm install -D cypress@16 --no-audit --no-fund || { echo "CYPRESS_INSTALL_FAILED"; exit 1; }
  else
    echo "[1/3] Cypress already installed: $(npx cypress --version 2>/dev/null | head -1)"
  fi
  echo
  echo "[2/3] Verifying the Cypress app..."
  npx cypress verify || { echo "CYPRESS_VERIFY_FAILED"; exit 1; }
  echo
  echo "[3/3] Demo with Cypress and Playwright (UI v2 deployed before the run)"
  echo "----------------------------------------------"
  npm run demo -- --frameworks cypress,playwright
  echo "----------------------------------------------"
  echo "CYPRESS_CHECK_DONE"
} 2>&1 | tee cypress-check.log
echo
read -r -p "Press Enter to close..."
