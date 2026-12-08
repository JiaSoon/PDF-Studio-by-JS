#!/usr/bin/env bash
# Launch PDF Studio by JS as a local 100% in-browser Web App on macOS
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/frontend"

if [ ! -d "node_modules" ]; then
  echo "Installing web dependencies..."
  npm install
fi

echo "Starting PDF Studio by JS Web App (100% in-browser, zero uploads)..."
exec npm run dev:web
