#!/bin/bash
# Opens only the AI Test Agent desktop app (no terminal demo).
cd "$(dirname "$0")" || exit 1
echo "Starting the AI Test Agent desktop app (close its window, or press Ctrl+C here, to stop)..."
npm run desktop
