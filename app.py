"""PDF Studio by JS desktop application launcher (Windows & macOS)."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Optional

import webview
from webview.dom import DOMEventHandler

from pdf_studio import __app_name__
from pdf_studio.api import DesktopApi


def get_resource_root() -> Path:
    """Resolve asset root both during development and inside PyInstaller bundles."""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent


def resolve_frontend_entry(dev_url: Optional[str] = None) -> tuple[str, bool]:
    """Return (url_or_path, use_http_server)."""
    if dev_url:
        return dev_url, False

    root = get_resource_root()
    dist_index = root / "frontend" / "dist" / "index.html"
    if not dist_index.exists():
        raise FileNotFoundError(
            f"Frontend bundle not found at {dist_index}. "
            "Run 'npm run build' inside the frontend/ directory first."
        )
    return str(dist_index), True


def resolve_app_icon() -> Optional[str]:
    """Return platform-appropriate icon path if available."""
    root = get_resource_root()
    assets = root / "assets"
    if sys.platform == "win32":
        ico = assets / "icon.ico"
        if ico.exists():
            return str(ico)
    png = assets / "icon.png"
    if png.exists():
        return str(png)
    return None


def bind_native_drag_and_drop(window: webview.Window, api: DesktopApi) -> None:
    """
    Hook native PyWebView DOM drop events so Windows (WebView2) and macOS (WKWebView)
    deliver real local filesystem paths for dropped PDF files and folders.
    """

    def on_drag_noop(_event: dict) -> None:
        return None

    def on_drop(event: dict) -> None:
        files = (event or {}).get("dataTransfer", {}).get("files", [])
        paths: list[str] = []
        for entry in files:
            full_path = entry.get("pywebviewFullPath")
            if full_path:
                paths.append(full_path)
        if paths:
            api.handle_dropped_paths(paths)

    def _attach() -> None:
        try:
            doc = window.dom.document
            doc.events.dragenter += DOMEventHandler(on_drag_noop, True, False)
            doc.events.dragover += DOMEventHandler(on_drag_noop, True, False)
            doc.events.drop += DOMEventHandler(on_drop, True, False)
        except Exception:
            pass

    window.events.loaded += _attach


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="PDF Studio by JS Desktop App")
    parser.add_argument(
        "--dev",
        action="store_true",
        help="Load frontend from Vite dev server (http://localhost:5173) with DevTools enabled.",
    )
    parser.add_argument(
        "--dev-url",
        default="http://localhost:5173",
        help="Custom Vite dev server URL when using --dev.",
    )
    parser.add_argument(
        "paths",
        nargs="*",
        help="Optional PDF files to open on launch.",
    )
    args = parser.parse_args(argv)

    # Filter out macOS Finder -psn_* arguments when launched as .app bundle
    initial_paths = [p for p in args.paths if not p.startswith("-psn_") and os.path.exists(p)]

    entry, use_http_server = resolve_frontend_entry(args.dev_url if args.dev else None)
    api = DesktopApi(initial_paths=initial_paths)

    window = webview.create_window(
        title=__app_name__,
        url=entry,
        js_api=api,
        width=1240,
        height=800,
        min_size=(960, 620),
        background_color="#F8FAFC",
        text_select=False,
    )
    api.bind_window(window)
    bind_native_drag_and_drop(window, api)

    icon_path = resolve_app_icon()
    start_kwargs: dict = {
        "debug": args.dev,
        "http_server": use_http_server,
        "private_mode": False,
    }
    if icon_path:
        start_kwargs["icon"] = icon_path

    webview.start(**start_kwargs)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
