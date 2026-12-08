# Launch PDF Studio by JS as a local 100% in-browser Web App on Windows
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $Root "frontend")

if (-not (Test-Path "node_modules")) {
    Write-Host "Installing web dependencies..." -ForegroundColor Cyan
    npm install
}

Write-Host "Starting PDF Studio by JS Web App (100% in-browser, zero uploads)..." -ForegroundColor Green
npm run dev:web
