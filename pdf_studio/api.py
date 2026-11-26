"""Desktop API bridge exposed to the React UI via pywebview js_api."""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from typing import Any, Optional

import pymupdf
import webview

from . import __app_name__, __version__
from .engine import (
    analyze_pdf_compression,
    apply_signatures,
    apply_watermark,
    compress_pdf,
    export_pages_as_png,
    extract_page_text_blocks,
    inspect_pdf,
    inspect_pdf_security,
    merge_pdfs,
    preview_watermark_page,
    protect_pdf,
    render_page_image,
    render_thumbnails,
    save_edited_pdf,
    split_pdf,
    unlock_pdf,
)
from .signatures import SignatureVault
from .utils import (
    collect_dropped_pdfs,
    encode_png_data_url,
    get_app_data_dir,
    reveal_in_file_manager,
)


def _ok(**data: Any) -> dict[str, Any]:
    return {"ok": True, **data}


def _err(exc: Exception | str) -> dict[str, Any]:
    return {"ok": False, "error": str(exc)}


class DesktopApi:
    """Methods exposed on `window.pywebview.api` inside the desktop webview."""

    def __init__(self, initial_paths: Optional[list[str]] = None) -> None:
        self._window: Optional[webview.Window] = None
        self._initial_paths: list[str] = collect_dropped_pdfs(initial_paths or [])
        self._vault = SignatureVault()
        self._settings_path = get_app_data_dir() / "settings.json"

    def bind_window(self, window: webview.Window) -> None:
        self._window = window

    # ------------------------------------------------------------------
    # Settings & App Metadata
    # ------------------------------------------------------------------

    def _read_settings(self) -> dict[str, Any]:
        if not self._settings_path.exists():
            return {"theme": "light", "recentFiles": []}
        try:
            data = json.loads(self._settings_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
        return {"theme": "light", "recentFiles": []}

    def _write_settings(self, settings: dict[str, Any]) -> None:
        try:
            self._settings_path.write_text(
                json.dumps(settings, indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass

    def _record_recent(self, path: str) -> None:
        resolved = str(Path(path).resolve())
        settings = self._read_settings()
        recents = [p for p in settings.get("recentFiles", []) if p != resolved and Path(p).exists()]
        recents.insert(0, resolved)
        settings["recentFiles"] = recents[:8]
        self._write_settings(settings)

    def get_app_info(self) -> dict[str, Any]:
        settings = self._read_settings()
        recents = []
        for p_str in settings.get("recentFiles", []):
            p = Path(p_str)
            if p.exists() and p.is_file():
                recents.append(
                    {
                        "path": str(p),
                        "name": p.name,
                        "sizeBytes": p.stat().st_size,
                    }
                )
        return _ok(
            appName=__app_name__,
            version=__version__,
            platform=sys.platform,
            engineVersion=pymupdf.__doc__.splitlines()[0] if pymupdf.__doc__ else "PyMuPDF",
            theme=settings.get("theme", "light"),
            recentFiles=recents,
            initialPaths=self._initial_paths,
        )

    def set_theme(self, theme: str) -> dict[str, Any]:
        settings = self._read_settings()
        settings["theme"] = "dark" if theme == "dark" else "light"
        self._write_settings(settings)
        return _ok(theme=settings["theme"])

    def clear_recent_files(self) -> dict[str, Any]:
        settings = self._read_settings()
        settings["recentFiles"] = []
        self._write_settings(settings)
        return _ok()

    # ------------------------------------------------------------------
    # Native Drag & Drop + File/Folder Dialogs
    # ------------------------------------------------------------------

    def handle_dropped_paths(self, paths: list[str]) -> None:
        pdfs = collect_dropped_pdfs(paths)
        if not pdfs or self._window is None:
            return
        payload = json.dumps(pdfs)
        try:
            self._window.evaluate_js(
                f"window.__pdfStudioOnDrop && window.__pdfStudioOnDrop({payload});"
            )
        except Exception:
            pass

    def pick_pdf_file(self) -> dict[str, Any]:
        if self._window is None:
            return _err("Window is not ready.")
        try:
            res = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=("PDF Documents (*.pdf)", "All files (*.*)"),
            )
            if not res:
                return _ok(cancelled=True, path=None)
            chosen = res[0] if isinstance(res, (list, tuple)) else str(res)
            return _ok(cancelled=False, path=chosen)
        except Exception as exc:
            return _err(exc)

    def pick_pdf_files(self) -> dict[str, Any]:
        if self._window is None:
            return _err("Window is not ready.")
        try:
            res = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=True,
                file_types=("PDF Documents (*.pdf)", "All files (*.*)"),
            )
            if not res:
                return _ok(cancelled=True, paths=[])
            paths = list(res) if isinstance(res, (list, tuple)) else [str(res)]
            return _ok(cancelled=False, paths=paths)
        except Exception as exc:
            return _err(exc)

    def pick_image_file(self) -> dict[str, Any]:
        if self._window is None:
            return _err("Window is not ready.")
        try:
            res = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=False,
                file_types=("Images (*.png;*.jpg;*.jpeg;*.webp;*.bmp)", "All files (*.*)"),
            )
            if not res:
                return _ok(cancelled=True, path=None)
            chosen = res[0] if isinstance(res, (list, tuple)) else str(res)
            raw = Path(chosen).read_bytes()
            ext = Path(chosen).suffix.lower().lstrip(".")
            mime = {
                "png": "image/png",
                "jpg": "image/jpeg",
                "jpeg": "image/jpeg",
                "webp": "image/webp",
                "bmp": "image/bmp",
            }.get(ext, "image/png")
            data_url = f"data:{mime};base64," + base64.b64encode(raw).decode("ascii")
            return _ok(
                cancelled=False,
                path=chosen,
                name=Path(chosen).name,
                dataUrl=data_url,
            )
        except Exception as exc:
            return _err(exc)

    def pick_save_pdf_path(self, default_dir: str = "", default_name: str = "output.pdf") -> dict[str, Any]:
        if self._window is None:
            return _err("Window is not ready.")
        try:
            if not default_name.lower().endswith(".pdf"):
                default_name = f"{default_name}.pdf"
            directory = default_dir if default_dir and Path(default_dir).exists() else ""
            res = self._window.create_file_dialog(
                webview.FileDialog.SAVE,
                directory=directory,
                save_filename=default_name,
                file_types=("PDF Document (*.pdf)",),
            )
            if not res:
                return _ok(cancelled=True, path=None)
            chosen = res[0] if isinstance(res, (list, tuple)) else str(res)
            if not chosen.lower().endswith(".pdf"):
                chosen += ".pdf"
            return _ok(cancelled=False, path=chosen)
        except Exception as exc:
            return _err(exc)

    def pick_output_folder(self, default_dir: str = "") -> dict[str, Any]:
        if self._window is None:
            return _err("Window is not ready.")
        try:
            directory = default_dir if default_dir and Path(default_dir).exists() else ""
            res = self._window.create_file_dialog(
                webview.FileDialog.FOLDER,
                directory=directory,
            )
            if not res:
                return _ok(cancelled=True, path=None)
            chosen = res[0] if isinstance(res, (list, tuple)) else str(res)
            return _ok(cancelled=False, path=chosen)
        except Exception as exc:
            return _err(exc)

    def reveal_path(self, target_path: str) -> dict[str, Any]:
        return _ok(revealed=reveal_in_file_manager(target_path))

    # ------------------------------------------------------------------
    # PDF Inspection & Rendering
    # ------------------------------------------------------------------

    def inspect_pdf(self, path: str) -> dict[str, Any]:
        try:
            info = inspect_pdf(path)
            self._record_recent(path)
            return _ok(document=info)
        except Exception as exc:
            return _err(exc)

    def render_page(
        self,
        path: str,
        page_index: int,
        max_width: int = 1280,
        rotation_delta: int = 0,
    ) -> dict[str, Any]:
        try:
            result = render_page_image(
                path,
                int(page_index),
                max_width=int(max_width),
                rotation_delta=int(rotation_delta),
            )
            return _ok(**result)
        except Exception as exc:
            return _err(exc)

    def render_thumbnails(
        self,
        path: str,
        max_dim: int = 240,
        page_indices: Optional[list[int]] = None,
    ) -> dict[str, Any]:
        try:
            thumbs = render_thumbnails(path, max_dim=int(max_dim), page_indices=page_indices)
            return _ok(thumbnails=thumbs)
        except Exception as exc:
            return _err(exc)

    def extract_text_blocks(
        self,
        path: str,
        page_index: int,
        rotation_delta: int = 0,
    ) -> dict[str, Any]:
        try:
            blocks = extract_page_text_blocks(
                path,
                int(page_index),
                rotation_delta=int(rotation_delta),
            )
            return _ok(blocks=blocks)
        except Exception as exc:
            return _err(exc)

    # ------------------------------------------------------------------
    # Edit / Merge / Split / Watermark / Sign Operations
    # ------------------------------------------------------------------

    def save_edited_pdf(
        self,
        source_path: str,
        output_path: str,
        page_plan: list[dict[str, Any]],
    ) -> dict[str, Any]:
        try:
            res = save_edited_pdf(source_path, output_path, page_plan)
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def merge_pdfs(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            res = merge_pdfs(
                payload["outputPath"],
                files=payload.get("files"),
                page_items=payload.get("pageItems"),
                add_bookmarks=bool(payload.get("addBookmarks", True)),
            )
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def split_pdf(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            res = split_pdf(
                payload["sourcePath"],
                payload["outputDir"],
                mode=payload.get("mode", "extract_combined"),
                selected_pages=payload.get("selectedPages"),
                ranges_spec=payload.get("rangesSpec", ""),
                every_n=int(payload.get("everyN", 1)),
                cut_after_pages=payload.get("cutAfterPages"),
                prefix=payload.get("prefix"),
                combined_output_path=payload.get("combinedOutputPath"),
            )
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def preview_watermark(
        self,
        source_path: str,
        page_index: int,
        config: dict[str, Any],
        max_width: int = 920,
    ) -> dict[str, Any]:
        try:
            res = preview_watermark_page(source_path, int(page_index), config, max_width=int(max_width))
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def apply_watermark(
        self,
        source_path: str,
        output_path: str,
        config: dict[str, Any],
    ) -> dict[str, Any]:
        try:
            res = apply_watermark(source_path, output_path, config)
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def apply_signatures(
        self,
        source_path: str,
        output_path: str,
        placements: list[dict[str, Any]],
    ) -> dict[str, Any]:
        try:
            res = apply_signatures(source_path, output_path, placements)
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def export_pages_png(
        self,
        source_path: str,
        output_dir: str,
        page_indices: Optional[list[int]] = None,
        dpi: int = 300,
    ) -> dict[str, Any]:
        try:
            res = export_pages_as_png(source_path, output_dir, page_indices=page_indices, dpi=int(dpi))
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    # ------------------------------------------------------------------
    # Compress & Security (Lock / Unlock)
    # ------------------------------------------------------------------

    def analyze_compression(self, source_path: str) -> dict[str, Any]:
        try:
            res = analyze_pdf_compression(source_path)
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def preview_compression(
        self,
        source_path: str,
        options: dict[str, Any],
        page_index: int = 0,
    ) -> dict[str, Any]:
        try:
            res = compress_pdf(
                source_path,
                output_path=None,
                options=options,
                preview_page_index=int(page_index),
            )
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def compress_pdf(
        self,
        source_path: str,
        output_path: str,
        options: dict[str, Any],
    ) -> dict[str, Any]:
        try:
            res = compress_pdf(source_path, output_path=output_path, options=options)
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def inspect_security(self, source_path: str, password: str = "") -> dict[str, Any]:
        try:
            res = inspect_pdf_security(source_path, password=password or "")
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def protect_pdf(self, payload: dict[str, Any]) -> dict[str, Any]:
        try:
            res = protect_pdf(
                payload["sourcePath"],
                payload["outputPath"],
                user_password=payload.get("userPassword", ""),
                owner_password=payload.get("ownerPassword", ""),
                encryption=payload.get("encryption", "aes256"),
                permissions=payload.get("permissions"),
                current_password=payload.get("currentPassword", ""),
            )
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    def unlock_pdf(self, source_path: str, output_path: str, password: str = "") -> dict[str, Any]:
        try:
            res = unlock_pdf(source_path, output_path, password=password or "")
            self._record_recent(res["outputPath"])
            return _ok(**res)
        except Exception as exc:
            return _err(exc)

    # ------------------------------------------------------------------
    # Signature Vault
    # ------------------------------------------------------------------

    def list_signatures(self) -> dict[str, Any]:
        try:
            return _ok(signatures=self._vault.list_signatures())
        except Exception as exc:
            return _err(exc)

    def save_signature(
        self,
        data_url: str,
        name: str = "My Signature",
        kind: str = "drawn",
    ) -> dict[str, Any]:
        try:
            sig = self._vault.save_signature(data_url, name=name, kind=kind)
            return _ok(signature=sig)
        except Exception as exc:
            return _err(exc)

    def delete_signature(self, sig_id: str) -> dict[str, Any]:
        try:
            deleted = self._vault.delete_signature(sig_id)
            return _ok(deleted=deleted)
        except Exception as exc:
            return _err(exc)

    def clean_signature_image(
        self,
        image_path: Optional[str] = None,
        data_url: Optional[str] = None,
        remove_bg: bool = True,
        threshold: int = 225,
        ink_color: str = "original",
    ) -> dict[str, Any]:
        try:
            res = self._vault.clean_uploaded_image(
                image_path=image_path,
                data_url=data_url,
                remove_bg=bool(remove_bg),
                threshold=int(threshold),
                ink_color=ink_color,
            )
            return _ok(**res)
        except Exception as exc:
            return _err(exc)
