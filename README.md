# PDF Studio by JS

A lightweight, 100% offline, lossless desktop PDF suite for **Windows and macOS** designed for everyday work and effortless sharing with friends.

---

## Why One Combined Cross-Platform App?

Rather than splitting into two separate Windows and macOS codebases, **PDF Studio by JS** uses a single ultra-lightweight native-webview architecture:

- **Native OS WebView (`pywebview`)**: Uses Microsoft Edge **WebView2** on Windows and Apple **WKWebView** on macOS — zero 200 MB Electron/Chromium bloat.
- **Native C PDF Engine (`PyMuPDF` / MuPDF)**: Blazing-fast HiDPI rendering and **100% lossless PDF object manipulation** — never rasterizes pages or re-compresses embedded photos.
- **Modern Studio UI (Light & Dark Mode)**: Built with React, TypeScript, and Tailwind CSS compiled into compact static assets — friends who receive your packaged app need **nothing** installed (no Python, no Node.js).

---

## Key Features

### 1. Edit & Annotate PDF (Lossless)
- **Edit Existing Text**: Detect and click any native PDF text line to replace it cleanly with matched font/size/color and optional permanent redaction of the old text.
- **Add Text & Notes**: Vector text boxes with Helvetica, Times, or Courier fonts, bold/italic, alignment, text color, background fill, opacity, and rotation.
- **Highlight, Draw & Shapes**: Translucent highlighter strips, freehand vector ink pen, rectangles, ovals, lines, arrows, full-resolution image insertion, and vector rubber stamps (`APPROVED`, `CONFIDENTIAL`, `DRAFT`, `FINAL`, `PAID`, `REVIEWED`).
- **Whiteout & Permanent Redaction**: Safely strip sensitive underlying text from the PDF stream without touching surrounding images or vector art.
- **Page Organizer**: Drag-and-drop reorder pages, rotate 90°, duplicate pages, insert blank pages, delete pages, full Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), and 300 DPI PNG export.

### 2. Merge PDFs (Lossless)
- **Files Mode**: Drag-and-drop multiple PDFs, reorder files, and specify custom page ranges per file (e.g., `1-3, 5`).
- **Mix Individual Pages Mode**: Expand all added PDFs into a color-coded visual thumbnail grid to interleave, reorder, rotate, or drop individual pages across documents before merging.
- Optional automatic Table of Contents bookmarks per merged source file.

### 3. Split & Extract Pages (Lossless)
- **Extract Pages**: Click (or Shift+Click) thumbnails with All / None / Odd / Even / Invert shortcuts; save as one combined PDF or separate single-page PDFs.
- **Split by Ranges**: Enter comma-separated ranges like `1-3, 4-6, 7-10` with live color-coded visual badges.
- **Split Every N Pages**: Burst every 1, 2, or N pages into clean PDFs.
- **Visual Cut Points**: Click scissors dividers directly between page cards to slice visually.

### 4. Watermark Studio (Live WYSIWYG Preview)
- **Text or Image/Logo Watermarks** rendered live by the real PDF engine before saving.
- Custom font, size, color, opacity, rotation angle, **9-point single anchor** or **Tiled Repeat Grid**, **Over or Behind content**, auto white-background removal for logos, and flexible page scope (`All`, `First`, `Last`, `Odd`, `Even`, or custom range).

### 5. Sign PDF & Local Signature Vault
- **Draw** smooth Bezier-interpolated signatures with pen thickness and ink color options.
- **Type** stylish script/calligraphy signatures in 4 distinct styles.
- **Upload Photo** of a handwritten signature on paper with automatic **White Background Removal** and ink recoloring.
- **Reusable Vault**: Signatures save locally (`~/.pdf-studio/signatures/`) for instant 1-click reuse.
- Place signatures, Today's Date, Full Name, Initials, or Checkmarks (`✓`), resize cleanly, and duplicate to all pages with one click.

### 6. Compress & Optimize PDF
- **4 Smart Presets**: **Lossless Cleanup (100% Original)**, **High Quality (200 DPI / 86%)**, **Balanced (150 DPI / 75%)**, and **Maximum Compression (105 DPI / 60%)**, plus fine-tune sliders and optional Grayscale conversion.
- Keeps vector text, fonts, and transparent logos crisp while optimizing only oversized raster photos (and skipping any image that wouldn't shrink).
- Live before/after file size readout, embedded image breakdown, and toggleable **Original vs Compressed** visual preview before saving.

### 7. Password Protection & Unlocking (AES-256 / AES-128)
- **Protect PDF**: Encrypt with **AES-256** or **AES-128** Open Password, optional separate Permissions (Owner) Password, and granular Printing, Copy, Edit, and Comment permission controls — 100% lossless.
- **Unlock PDF**: Verify password, preview page count & current permissions, and save a clean decrypted PDF copy (also auto-detects password-protected PDFs opened anywhere in the app).

---

## Quick Start (Development / Direct Run)

### Windows
```powershell
.\scripts\run.ps1
```

### macOS
```bash
chmod +x scripts/run.sh
./scripts/run.sh
```

---

## Building Standalone Installers for Friends

### Windows (`.exe` + portable `.zip`)
```powershell
.\scripts\build_windows.ps1
```
Outputs:
- `dist/PDF Studio by JS/PDF Studio by JS.exe` — double-click to launch directly
- `dist/PDF-Studio-by-JS-Windows-x64.zip` — zip ready to share with Windows friends

### macOS (`.app` + `.dmg`)
Run on your MacBook:
```bash
chmod +x scripts/build_macos.sh
./scripts/build_macos.sh
```
Outputs:
- `dist/PDF Studio by JS.app` — native signed macOS app bundle
- `dist/PDF-Studio-by-JS-macOS-<arch>.dmg` — drag-to-Applications installer

### Automated Builds for Both OSes (GitHub Actions)
Push a tag (e.g., `git tag v1.0.0 && git push --tags`) or manually trigger **Build Windows & macOS Releases** in `.github/workflows/build-release.yml` to build Windows x64, macOS Apple Silicon (`arm64`), and macOS Intel (`x64`) releases automatically.

---

## 100% In-Browser Web App (Free Static Hosting — Zero Server)

**PDF Studio by JS** also compiles into a standalone **static Web App** powered by **MuPDF WebAssembly (`mupdf`)**. Every PDF stays 100% inside the visitor's browser — **no files are ever uploaded to any server**, and saved signatures stay privately in each user's browser `localStorage`.

> The Desktop build (`npm run build`) automatically tree-shakes the WASM engine out so Windows `.exe` and macOS `.app` installers stay ultra-lightweight (~36 MB).

### Run Web App Locally
```powershell
# Windows
.\scripts\run_web.ps1

# macOS
chmod +x scripts/run_web.sh
./scripts/run_web.sh
```

### Deploy Free Forever (1-Click Options)
- **GitHub Pages (Auto-Configured)**:
  1. Push your repo to GitHub.
  2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
  3. `.github/workflows/deploy-web.yml` automatically builds and publishes `https://<your-username>.github.io/PDF-Studio-by-JS/` on every push to `main`!
- **Vercel**:
  1. Import your GitHub repository on [vercel.com/new](https://vercel.com/new).
  2. `vercel.json` is already preconfigured (`npm run build:web` → `frontend/dist-web`) — just click **Deploy**!

---

## Running Tests

```powershell
# Windows
.\.venv\Scripts\python.exe -m pytest -v

# macOS
.venv/bin/python3 -m pytest -v
```
