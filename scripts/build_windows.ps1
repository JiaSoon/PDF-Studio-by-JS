# Build standalone portable Windows desktop app for PDF Studio by JS
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$AppName = "PDF Studio by JS"

Write-Host "==> Building frontend UI..." -ForegroundColor Cyan
Push-Location frontend
if (-not (Test-Path "node_modules")) {
    npm install
}
npm run build
Pop-Location

$Py = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Py)) {
    Write-Host "==> Setting up build virtual environment..." -ForegroundColor Cyan
    if (Get-Command py -ErrorAction SilentlyContinue) {
        py -3 -m venv .venv
    } else {
        python -m venv .venv
    }
    & $Py -m pip install --upgrade pip
    & $Py -m pip install -r requirements-dev.txt
}

Write-Host "==> Ensuring crisp app icons..." -ForegroundColor Cyan
& $Py scripts\generate_icons.py

Write-Host "==> Packaging $AppName for Windows with PyInstaller..." -ForegroundColor Cyan
if (Test-Path "dist\$AppName") { Remove-Item -Recurse -Force "dist\$AppName" }
if (Test-Path "dist\PDF Studio") { Remove-Item -Recurse -Force "dist\PDF Studio" }
if (Test-Path "dist\PDF-Studio-Windows-x64.zip") { Remove-Item -Force "dist\PDF-Studio-Windows-x64.zip" }
if (Test-Path "PDF Studio.spec") { Remove-Item -Force "PDF Studio.spec" }
if (Test-Path "build") { Remove-Item -Recurse -Force "build" }

& $Py -m PyInstaller `
    --noconfirm `
    --clean `
    --windowed `
    --onedir `
    --name "$AppName" `
    --icon "assets\icon.ico" `
    --add-data "frontend\dist;frontend\dist" `
    --add-data "assets\icon.ico;assets" `
    --add-data "assets\icon.png;assets" `
    --collect-all "pymupdf" `
    --collect-all "webview" `
    --collect-all "clr_loader" `
    --collect-all "pythonnet" `
    --exclude-module "tkinter" `
    --exclude-module "matplotlib" `
    --exclude-module "scipy" `
    --exclude-module "numpy" `
    --exclude-module "pandas" `
    app.py

$ZipPath = Join-Path $Root "dist\PDF-Studio-by-JS-Windows-x64.zip"
if (Test-Path $ZipPath) { Remove-Item -Force $ZipPath }
Write-Host "==> Creating portable shareable zip: $ZipPath" -ForegroundColor Cyan
Compress-Archive -Path "dist\$AppName" -DestinationPath $ZipPath -CompressionLevel Optimal

$SizeMB = [math]::Round((Get-Item $ZipPath).Length / 1MB, 1)
Write-Host ""
Write-Host "Build complete!" -ForegroundColor Green
Write-Host "  App folder : $Root\dist\$AppName\$AppName.exe"
Write-Host "  Share zip  : $ZipPath ($SizeMB MB)"
