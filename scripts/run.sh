#!/usr/bin/env bash
# Launch PDF Studio by JS on macOS
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ ! -x ".venv/bin/python3" ]; then
  echo "Creating Python virtual environment..."
  python3 -m venv .venv
  .venv/bin/python3 -m pip install --upgrade pip
  .venv/bin/python3 -m pip install -r requirements.txt
fi

if [ ! -f "frontend/dist/index.html" ]; then
  echo "Building frontend UI..."
  (
    cd frontend
    if [ ! -d "node_modules" ]; then
      npm install
    fi
    npm run build
  )
fi

if [ ! -f "assets/icon.png" ]; then
  .venv/bin/python3 scripts/generate_icons.py
fi

exec .venv/bin/python3 app.py "$@"
