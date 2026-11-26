# Launch PDF Studio by JS on Windows
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Write-Host "Creating Python virtual environment..." -ForegroundColor Cyan
    if (Get-Command py -ErrorAction SilentlyContinue) {
        py -3 -m venv .venv
    } else {
        python -m venv .venv
    }
    .\.venv\Scripts\python.exe -m pip install --upgrade pip
    .\.venv\Scripts\python.exe -m pip install -r requirements.txt
}

if (-not (Test-Path "frontend\dist\index.html")) {
    Write-Host "Building frontend UI..." -ForegroundColor Cyan
    Push-Location frontend
    if (-not (Test-Path "node_modules")) {
        npm install
    }
    npm run build
    Pop-Location
}

if (-not (Test-Path "assets\icon.ico")) {
    .\.venv\Scripts\python.exe scripts\generate_icons.py
}

.\.venv\Scripts\python.exe app.py @args
