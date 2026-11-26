"""Lossless PDF Engine built on PyMuPDF (MuPDF C core).

Design guarantees:
- Never rasterizes existing PDF pages when editing, merging, splitting,
  watermarking, or signing.
- Original vector text, fonts, hyperlinks, forms, and embedded images remain
  100% intact at native fidelity.
- All interactive coordinates use normalized [0..1] visual page coordinates
  aligned with PyMuPDF's visual `page.rect`, making placement exact across
  zoom levels, Retina displays, CropBoxes, and rotated pages (0/90/180/270).
- Atomic writes via temporary file + os.replace so overwriting an open file
  never risks corrupting the source PDF.
"""

from __future__ import annotations

import base64
import io
import math
import os
import tempfile
from collections import OrderedDict
from pathlib import Path
from typing import Any, Optional

import pymupdf
from PIL import Image

from .utils import (
    decode_data_url,
    encode_png_data_url,
    ensure_unique_path,
    hex_to_rgb_float,
    int_color_to_hex,
    parse_page_range_indices,
    parse_range_groups,
    prepare_image_with_opacity_and_rotation,
    remove_white_background,
    resolve_page_scope,
    sanitize_filename,
)

# Standard PDF Base-14 font mapping (zero bloat, 100% vector crisp everywhere)
BASE14_FONTS: dict[tuple[str, bool, bool], str] = {
    ("helvetica", False, False): "helv",
    ("helvetica", True, False): "hebo",
    ("helvetica", False, True): "heit",
    ("helvetica", True, True): "hebi",
    ("times", False, False): "tiro",
    ("times", True, False): "tibo",
    ("times", False, True): "tiit",
    ("times", True, True): "tibi",
    ("courier", False, False): "cour",
    ("courier", True, False): "cobo",
    ("courier", False, True): "coit",
    ("courier", True, True): "cobi",
}

ALIGN_MAP: dict[str, int] = {
    "left": pymupdf.TEXT_ALIGN_LEFT,
    "center": pymupdf.TEXT_ALIGN_CENTER,
    "right": pymupdf.TEXT_ALIGN_RIGHT,
}


def resolve_fontname(family: str = "helvetica", bold: bool = False, italic: bool = False) -> str:
    fam = (family or "helvetica").lower()
    if fam not in ("helvetica", "times", "courier"):
        fam = "helvetica"
    return BASE14_FONTS[(fam, bool(bold), bool(italic))]


def _is_latin1_safe(text: str) -> bool:
    """Base-14 PDF fonts cleanly cover Latin-1 / WinAnsi characters."""
    try:
        text.encode("latin-1")
        return True
    except UnicodeEncodeError:
        return False


def _write_temp_lossless(doc: pymupdf.Document, output_path: str | Path) -> tuple[Path, Path]:
    """
    Write PDF to a temporary sibling file with lossless compression (garbage=3, deflate=True).
    Returns (tmp_path, resolved_target_path) so the caller can close all source handles
    before atomically swapping via `_commit_temp_pdf` (required for in-place overwrite on Windows).
    """
    target = Path(output_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)

    fd, tmp_name = tempfile.mkstemp(prefix=".pdfstudio_", suffix=".tmp.pdf", dir=str(target.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        doc.save(
            str(tmp_path),
            garbage=3,
            deflate=True,
            clean=False,
            incremental=False,
        )
        return tmp_path, target
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def _commit_temp_pdf(tmp_path: Path, target: Path) -> Path:
    """Atomically move written temp PDF into final target path once all handles are closed."""
    try:
        os.replace(str(tmp_path), str(target))
        return target
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


def _save_document_lossless(doc: pymupdf.Document, output_path: str | Path) -> Path:
    """Convenience one-step lossless save when no conflicting source handle is open."""
    tmp_path, target = _write_temp_lossless(doc, output_path)
    return _commit_temp_pdf(tmp_path, target)


class RenderCache:
    """Small bounded LRU cache for rendered PNG page previews."""

    def __init__(self, max_items: int = 96) -> None:
        self._max_items = max_items
        self._store: OrderedDict[tuple[Any, ...], str] = OrderedDict()

    def get(self, key: tuple[Any, ...]) -> Optional[str]:
        val = self._store.get(key)
        if val is not None:
            self._store.move_to_end(key)
        return val

    def put(self, key: tuple[Any, ...], value: str) -> None:
        self._store[key] = value
        self._store.move_to_end(key)
        while len(self._store) > self._max_items:
            self._store.popitem(last=False)

    def clear_for_path(self, path: str) -> None:
        resolved = str(Path(path).resolve())
        keys = [k for k in self._store if k and k[0] == resolved]
        for k in keys:
            self._store.pop(k, None)


_render_cache = RenderCache(max_items=120)


def _file_sig(path: Path) -> tuple[str, int, int]:
    st = path.stat()
    return (str(path.resolve()), st.st_mtime_ns, st.st_size)


# ---------------------------------------------------------------------------
# 1. Inspect, Render & Text Extraction
# ---------------------------------------------------------------------------

def _doc_has_encryption(doc: pymupdf.Document) -> bool:
    """Detect both open-password PDFs and owner-only permissions-encrypted PDFs."""
    if doc.is_encrypted or doc.needs_pass:
        return True
    meta = doc.metadata or {}
    if meta.get("encryption"):
        return True
    try:
        kind, _ = doc.xref_get_key(-1, "Encrypt")
        return kind != "null"
    except Exception:
        return False


def _permissions_to_dict(perm_int: int) -> dict[str, Any]:
    """Decode PyMuPDF permission bitmask into friendly UI booleans."""
    allow_print_hq = bool(perm_int & pymupdf.PDF_PERM_PRINT_HQ)
    allow_print_low = bool(perm_int & pymupdf.PDF_PERM_PRINT)
    print_mode = "high" if (allow_print_low and allow_print_hq) else ("low" if allow_print_low else "none")
    return {
        "printMode": print_mode,
        "allowCopy": bool(perm_int & pymupdf.PDF_PERM_COPY),
        "allowModify": bool(perm_int & pymupdf.PDF_PERM_MODIFY),
        "allowAnnotate": bool(perm_int & pymupdf.PDF_PERM_ANNOTATE),
    }


def inspect_pdf(path: str) -> dict[str, Any]:
    """Return metadata and page dimensions for a PDF file (gracefully flags locked PDFs)."""
    p = Path(path).resolve()
    if not p.exists():
        raise FileNotFoundError(f"PDF file not found: {path}")

    with pymupdf.open(str(p)) as doc:
        is_enc = _doc_has_encryption(doc)
        if doc.needs_pass:
            return {
                "path": str(p),
                "name": p.name,
                "stem": p.stem,
                "folder": str(p.parent),
                "sizeBytes": p.stat().st_size,
                "pageCount": 0,
                "title": "",
                "author": "",
                "subject": "",
                "creator": "",
                "isEncrypted": True,
                "needsPassword": True,
                "locked": True,
                "pages": [],
            }
        pages = []
        for idx in range(doc.page_count):
            page = doc.load_page(idx)
            rect = page.rect
            w = float(rect.width)
            h = float(rect.height)
            pages.append(
                {
                    "index": idx,
                    "widthPt": round(w, 2),
                    "heightPt": round(h, 2),
                    "rotation": int(page.rotation),
                    "aspectRatio": round(w / h, 4) if h > 0 else 0.707,
                }
            )
        meta = doc.metadata or {}
        return {
            "path": str(p),
            "name": p.name,
            "stem": p.stem,
            "folder": str(p.parent),
            "sizeBytes": p.stat().st_size,
            "pageCount": doc.page_count,
            "title": meta.get("title") or "",
            "author": meta.get("author") or "",
            "subject": meta.get("subject") or "",
            "creator": meta.get("creator") or "",
            "isEncrypted": is_enc,
            "needsPassword": False,
            "locked": False,
            "permissions": _permissions_to_dict(int(doc.permissions)),
            "pages": pages,
        }


def render_page_image(
    path: str,
    page_index: int,
    max_width: int = 1280,
    rotation_delta: int = 0,
) -> dict[str, Any]:
    """Render a single PDF page to crisp PNG data URL with caching."""
    p = Path(path).resolve()
    rot = int(rotation_delta) % 360
    sig = _file_sig(p)
    cache_key = (sig[0], sig[1], sig[2], page_index, max_width, rot)

    cached = _render_cache.get(cache_key)
    with pymupdf.open(str(p)) as doc:
        if page_index < 0 or page_index >= doc.page_count:
            raise IndexError(f"Page index {page_index} out of range (0–{doc.page_count - 1}).")
        page = doc.load_page(page_index)
        if rot:
            page.set_rotation((page.rotation + rot) % 360)
        rect = page.rect
        w_pt, h_pt = float(rect.width), float(rect.height)

        if cached is not None:
            return {
                "pageIndex": page_index,
                "widthPt": round(w_pt, 2),
                "heightPt": round(h_pt, 2),
                "dataUrl": cached,
            }

        scale = max(0.35, min(3.5, float(max_width) / max(w_pt, 1.0)))
        mat = pymupdf.Matrix(scale, scale)
        pix = page.get_pixmap(matrix=mat, alpha=False)
        data_url = encode_png_data_url(pix.tobytes("png"))
        _render_cache.put(cache_key, data_url)
        return {
            "pageIndex": page_index,
            "widthPt": round(w_pt, 2),
            "heightPt": round(h_pt, 2),
            "dataUrl": data_url,
        }


def render_thumbnails(
    path: str,
    max_dim: int = 240,
    page_indices: Optional[list[int]] = None,
) -> list[dict[str, Any]]:
    """Render crisp JPEG thumbnails for multiple pages quickly."""
    p = Path(path).resolve()
    sig = _file_sig(p)
    results: list[dict[str, Any]] = []

    with pymupdf.open(str(p)) as doc:
        targets = page_indices if page_indices is not None else list(range(doc.page_count))
        for idx in targets:
            if idx < 0 or idx >= doc.page_count:
                continue
            cache_key = (sig[0], sig[1], sig[2], "thumb", idx, max_dim)
            page = doc.load_page(idx)
            rect = page.rect
            w_pt, h_pt = float(rect.width), float(rect.height)
            cached = _render_cache.get(cache_key)
            if cached is None:
                longest = max(w_pt, h_pt, 1.0)
                scale = max(0.18, min(1.5, float(max_dim) / longest))
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                jpg_bytes = pix.tobytes("jpeg", jpg_quality=85)
                cached = "data:image/jpeg;base64," + base64.b64encode(jpg_bytes).decode("ascii")
                _render_cache.put(cache_key, cached)
            results.append(
                {
                    "index": idx,
                    "widthPt": round(w_pt, 2),
                    "heightPt": round(h_pt, 2),
                    "dataUrl": cached,
                }
            )
    return results


def extract_page_text_blocks(
    path: str,
    page_index: int,
    rotation_delta: int = 0,
) -> list[dict[str, Any]]:
    """
    Extract clickable existing text lines/blocks on a page in normalized [0..1]
    visual coordinates so users can click existing PDF text to edit/replace it.
    """
    p = Path(path).resolve()
    rot = int(rotation_delta) % 360
    blocks_out: list[dict[str, Any]] = []

    with pymupdf.open(str(p)) as doc:
        if page_index < 0 or page_index >= doc.page_count:
            return []
        page = doc.load_page(page_index)
        if rot:
            page.set_rotation((page.rotation + rot) % 360)
        rect = page.rect
        w_pt = max(float(rect.width), 1.0)
        h_pt = max(float(rect.height), 1.0)

        text_dict = page.get_text("dict")
        item_id = 0
        for block in text_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                spans = line.get("spans", [])
                if not spans:
                    continue
                joined = "".join(s.get("text", "") for s in spans).strip()
                if not joined:
                    continue
                bbox = line.get("bbox")
                if not bbox:
                    continue
                x0, y0, x1, y1 = bbox
                # Normalize relative to page.rect origin
                nx = (x0 - rect.x0) / w_pt
                ny = (y0 - rect.y0) / h_pt
                nw = (x1 - x0) / w_pt
                nh = (y1 - y0) / h_pt
                if nw <= 0.002 or nh <= 0.002:
                    continue

                primary = spans[0]
                font_lower = str(primary.get("font", "")).lower()
                if "times" in font_lower or "serif" in font_lower or "georgia" in font_lower:
                    family = "times"
                elif "cour" in font_lower or "mono" in font_lower or "consol" in font_lower:
                    family = "courier"
                else:
                    family = "helvetica"

                flags = int(primary.get("flags", 0))
                is_bold = bool(flags & 16) or ("bold" in font_lower)
                is_italic = bool(flags & 2) or ("italic" in font_lower or "oblique" in font_lower)
                color_hex = int_color_to_hex(int(primary.get("color", 0)))
                font_size = round(float(primary.get("size", 12.0)), 1)

                blocks_out.append(
                    {
                        "id": f"txt_{page_index}_{item_id}",
                        "text": joined,
                        "x": round(max(0.0, min(1.0, nx)), 5),
                        "y": round(max(0.0, min(1.0, ny)), 5),
                        "width": round(max(0.005, min(1.0, nw)), 5),
                        "height": round(max(0.005, min(1.0, nh)), 5),
                        "fontFamily": family,
                        "fontSizePt": max(6.0, min(96.0, font_size)),
                        "bold": is_bold,
                        "italic": is_italic,
                        "color": color_hex,
                    }
                )
                item_id += 1
    return blocks_out


# ---------------------------------------------------------------------------
# 2. Vector Drawing Helpers for Edits, Watermarks & Signatures
# ---------------------------------------------------------------------------

def _normalize_page_for_drawing(page: pymupdf.Page) -> None:
    """
    If a page carries a /Rotate metadata transform (90/180/270), bake the
    rotation losslessly into the vector content matrix via `remove_rotation()`
    before drawing edits, watermarks, or signatures so visual coordinates map
    pixel-for-pixel across all page orientations.
    """
    if page.rotation % 360 != 0 and hasattr(page, "remove_rotation"):
        page.remove_rotation()


def _norm_to_rect(page: pymupdf.Page, x: float, y: float, w: float, h: float) -> pymupdf.Rect:
    """Convert normalized [0..1] visual coordinates into visual page coordinates."""
    r = page.rect
    x0 = r.x0 + float(x) * r.width
    y0 = r.y0 + float(y) * r.height
    x1 = x0 + float(w) * r.width
    y1 = y0 + float(h) * r.height
    return pymupdf.Rect(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))


def _norm_to_point(page: pymupdf.Page, x: float, y: float) -> pymupdf.Point:
    r = page.rect
    return pymupdf.Point(r.x0 + float(x) * r.width, r.y0 + float(y) * r.height)


def _insert_vector_text_box(
    page: pymupdf.Page,
    rect: pymupdf.Rect,
    text: str,
    *,
    font_family: str = "helvetica",
    font_size_pt: float = 14.0,
    bold: bool = False,
    italic: bool = False,
    color_hex: str = "#111827",
    align: str = "left",
    opacity: float = 1.0,
    rotation_deg: float = 0.0,
    overlay: bool = True,
) -> None:
    """Insert crisp vector text into `rect`, with automatic Unicode fallback via htmlbox."""
    if not text:
        return
    rgb = hex_to_rgb_float(color_hex, (0.07, 0.09, 0.15))
    op = max(0.0, min(1.0, float(opacity)))
    fs = max(4.0, float(font_size_pt))
    angle = float(rotation_deg or 0.0) % 360.0

    # Ensure box has enough height for at least 1 line so insert_textbox never drops text
    min_h = fs * 1.45
    draw_rect = pymupdf.Rect(rect)
    if draw_rect.height < min_h:
        draw_rect.y1 = draw_rect.y0 + min_h
    if draw_rect.width < fs * 0.8:
        draw_rect.x1 = draw_rect.x0 + max(fs * 2.0, 24.0)

    if _is_latin1_safe(text):
        fontname = resolve_fontname(font_family, bold, italic)
        align_const = ALIGN_MAP.get((align or "left").lower(), pymupdf.TEXT_ALIGN_LEFT)
        morph = None
        if abs(angle) > 0.05:
            pivot = pymupdf.Point((draw_rect.x0 + draw_rect.x1) / 2.0, (draw_rect.y0 + draw_rect.y1) / 2.0)
            morph = (pivot, pymupdf.Matrix(-angle))

        shape = page.new_shape()
        rc = shape.insert_textbox(
            draw_rect,
            text,
            fontsize=fs,
            fontname=fontname,
            color=rgb,
            align=align_const,
            fill_opacity=op,
            stroke_opacity=op,
            morph=morph,
        )
        # If text slightly overflowed box height, expand downward and retry cleanly
        if rc < 0:
            lines = max(1, text.count("\n") + 1)
            expanded = pymupdf.Rect(draw_rect.x0, draw_rect.y0, draw_rect.x1 + fs * 1.5, draw_rect.y0 + max(draw_rect.height * 2.2, lines * fs * 1.6 + fs))
            shape = page.new_shape()
            shape.insert_textbox(
                expanded,
                text,
                fontsize=fs,
                fontname=fontname,
                color=rgb,
                align=align_const,
                fill_opacity=op,
                stroke_opacity=op,
                morph=morph,
            )
        shape.commit(overlay=overlay)
    else:
        # Unicode (CJK / Emoji / Extended scripts): crisp HTML vector layout via MuPDF Story
        css_family = {
            "times": "serif",
            "courier": "monospace",
        }.get((font_family or "helvetica").lower(), "sans-serif")
        weight = "700" if bold else "400"
        style = "italic" if italic else "normal"
        safe_html = (
            text.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\n", "<br/>")
        )
        html = (
            f'<div style="font-family:{css_family};font-size:{fs:.1f}pt;'
            f'font-weight:{weight};font-style:{style};color:{color_hex};'
            f'text-align:{align};line-height:1.25;opacity:{op:.3f};">{safe_html}</div>'
        )
        page.insert_htmlbox(draw_rect, html, overlay=overlay)


def _apply_annotation_to_page(page: pymupdf.Page, ann: dict[str, Any]) -> None:
    """Apply a single non-redaction vector/image annotation onto `page`."""
    kind = (ann.get("type") or "").lower()
    opacity = max(0.0, min(1.0, float(ann.get("opacity", 1.0))))
    rotation = float(ann.get("rotation", 0.0) or 0.0)

    if kind == "text":
        rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
        bg_color = ann.get("bgColor")
        if bg_color and bg_color != "transparent":
            bg_rgb = hex_to_rgb_float(bg_color, (1.0, 1.0, 1.0))
            bg_op = max(0.0, min(1.0, float(ann.get("bgOpacity", opacity))))
            shape = page.new_shape()
            shape.draw_rect(rect)
            morph = None
            if abs(rotation % 360.0) > 0.05:
                pivot = pymupdf.Point((rect.x0 + rect.x1) / 2.0, (rect.y0 + rect.y1) / 2.0)
                morph = (pivot, pymupdf.Matrix(-rotation))
            shape.finish(color=None, fill=bg_rgb, fill_opacity=bg_op, morph=morph)
            shape.commit(overlay=True)
        _insert_vector_text_box(
            page,
            rect,
            str(ann.get("text", "")),
            font_family=ann.get("fontFamily", "helvetica"),
            font_size_pt=float(ann.get("fontSizePt", 14.0)),
            bold=bool(ann.get("bold", False)),
            italic=bool(ann.get("italic", False)),
            color_hex=ann.get("color", "#111827"),
            align=ann.get("align", "left"),
            opacity=opacity,
            rotation_deg=rotation,
            overlay=True,
        )

    elif kind == "replace_text":
        # Note: if trueRedact=True, redaction was already applied in pass 1.
        # Otherwise draw crisp vector cover box before writing new vector text.
        rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
        if not ann.get("trueRedact", False):
            bg_rgb = hex_to_rgb_float(ann.get("bgColor", "#ffffff"), (1.0, 1.0, 1.0))
            pad_rect = pymupdf.Rect(rect.x0 - 1.0, rect.y0 - 1.0, rect.x1 + 1.0, rect.y1 + 1.0)
            shape = page.new_shape()
            shape.draw_rect(pad_rect)
            shape.finish(color=None, fill=bg_rgb, fill_opacity=1.0)
            shape.commit(overlay=True)
        _insert_vector_text_box(
            page,
            rect,
            str(ann.get("text", "")),
            font_family=ann.get("fontFamily", "helvetica"),
            font_size_pt=float(ann.get("fontSizePt", 12.0)),
            bold=bool(ann.get("bold", False)),
            italic=bool(ann.get("italic", False)),
            color_hex=ann.get("color", "#111827"),
            align=ann.get("align", "left"),
            opacity=opacity,
            rotation_deg=0.0,
            overlay=True,
        )

    elif kind == "redact":
        # Non-permanent whiteout/cover box (permanent redacts handled in pass 1)
        if not ann.get("trueRedact", False):
            rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
            fill_rgb = hex_to_rgb_float(ann.get("fillColor", "#ffffff"), (1.0, 1.0, 1.0))
            shape = page.new_shape()
            shape.draw_rect(rect)
            shape.finish(color=None, fill=fill_rgb, fill_opacity=opacity)
            shape.commit(overlay=True)

    elif kind == "highlight":
        rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
        fill_rgb = hex_to_rgb_float(ann.get("color", "#fde047"), (0.99, 0.88, 0.28))
        shape = page.new_shape()
        shape.draw_rect(rect)
        morph = None
        if abs(rotation % 360.0) > 0.05:
            pivot = pymupdf.Point((rect.x0 + rect.x1) / 2.0, (rect.y0 + rect.y1) / 2.0)
            morph = (pivot, pymupdf.Matrix(-rotation))
        shape.finish(color=None, fill=fill_rgb, fill_opacity=min(opacity, 0.65), morph=morph)
        shape.commit(overlay=True)

    elif kind in ("rect", "ellipse"):
        rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
        stroke_hex = ann.get("strokeColor", "#ef4444")
        fill_hex = ann.get("fillColor")
        stroke_rgb = hex_to_rgb_float(stroke_hex) if stroke_hex and stroke_hex != "transparent" else None
        fill_rgb = hex_to_rgb_float(fill_hex) if fill_hex and fill_hex != "transparent" else None
        stroke_w = max(0.5, float(ann.get("strokeWidthPt", 2.0)))
        morph = None
        if abs(rotation % 360.0) > 0.05:
            pivot = pymupdf.Point((rect.x0 + rect.x1) / 2.0, (rect.y0 + rect.y1) / 2.0)
            morph = (pivot, pymupdf.Matrix(-rotation))
        shape = page.new_shape()
        if kind == "rect":
            shape.draw_rect(rect)
        else:
            shape.draw_oval(rect)
        shape.finish(
            width=stroke_w if stroke_rgb else 0,
            color=stroke_rgb,
            fill=fill_rgb,
            stroke_opacity=opacity,
            fill_opacity=opacity * float(ann.get("fillOpacity", 1.0)),
            morph=morph,
        )
        shape.commit(overlay=True)

    elif kind in ("line", "arrow"):
        p1 = _norm_to_point(page, ann["x1"], ann["y1"])
        p2 = _norm_to_point(page, ann["x2"], ann["y2"])
        stroke_rgb = hex_to_rgb_float(ann.get("strokeColor", "#ef4444"), (0.94, 0.27, 0.27))
        stroke_w = max(0.75, float(ann.get("strokeWidthPt", 2.5)))
        shape = page.new_shape()
        shape.draw_line(p1, p2)
        shape.finish(
            width=stroke_w,
            color=stroke_rgb,
            lineCap=1,
            lineJoin=1,
            stroke_opacity=opacity,
            closePath=False,
        )
        if kind == "arrow":
            dx = p2.x - p1.x
            dy = p2.y - p1.y
            length = math.hypot(dx, dy)
            if length > 1.0:
                ux, uy = dx / length, dy / length
                head_len = max(8.0, stroke_w * 4.2)
                head_w = head_len * 0.52
                bx, by = p2.x - ux * head_len, p2.y - uy * head_len
                left = pymupdf.Point(bx - uy * head_w, by + ux * head_w)
                right = pymupdf.Point(bx + uy * head_w, by - ux * head_w)
                shape.draw_polyline([left, p2, right])
                shape.finish(
                    color=stroke_rgb,
                    fill=stroke_rgb,
                    width=stroke_w * 0.5,
                    lineJoin=1,
                    stroke_opacity=opacity,
                    fill_opacity=opacity,
                    closePath=True,
                )
        shape.commit(overlay=True)

    elif kind == "ink":
        pts_raw = ann.get("points") or []
        if len(pts_raw) < 2:
            return
        pts = [_norm_to_point(page, pt["x"], pt["y"]) for pt in pts_raw]
        stroke_rgb = hex_to_rgb_float(ann.get("strokeColor", "#1d4ed8"), (0.11, 0.31, 0.85))
        stroke_w = max(0.75, float(ann.get("strokeWidthPt", 2.5)))
        shape = page.new_shape()
        shape.draw_polyline(pts)
        shape.finish(
            width=stroke_w,
            color=stroke_rgb,
            lineCap=1,
            lineJoin=1,
            stroke_opacity=opacity,
            closePath=False,
        )
        shape.commit(overlay=True)

    elif kind in ("image", "signature"):
        rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
        raw_bytes: Optional[bytes] = None
        if ann.get("dataUrl"):
            raw_bytes = decode_data_url(ann["dataUrl"])
        elif ann.get("imagePath") and Path(ann["imagePath"]).exists():
            raw_bytes = Path(ann["imagePath"]).read_bytes()
        if not raw_bytes:
            return

        # Only process through Pillow if opacity < 1 or non-zero rotation
        if opacity < 0.999 or abs(rotation % 360.0) > 0.05:
            img_stream = prepare_image_with_opacity_and_rotation(raw_bytes, opacity=opacity, rotation_deg=rotation)
        else:
            img_stream = raw_bytes

        page.insert_image(
            rect,
            stream=img_stream,
            keep_proportion=bool(ann.get("keepProportion", True)),
            overlay=True,
        )

    elif kind == "stamp":
        rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
        label = str(ann.get("text", "APPROVED")).upper()
        rgb = hex_to_rgb_float(ann.get("color", "#dc2626"), (0.86, 0.15, 0.15))
        morph = None
        if abs(rotation % 360.0) > 0.05:
            pivot = pymupdf.Point((rect.x0 + rect.x1) / 2.0, (rect.y0 + rect.y1) / 2.0)
            morph = (pivot, pymupdf.Matrix(-rotation))

        shape = page.new_shape()
        # Outer stamp frame + inner accent border
        shape.draw_rect(rect)
        shape.finish(
            width=2.2,
            color=rgb,
            fill=rgb,
            stroke_opacity=opacity,
            fill_opacity=opacity * 0.07,
            morph=morph,
        )
        inset = min(rect.width, rect.height) * 0.09
        if inset > 1.5 and rect.width > inset * 4 and rect.height > inset * 4:
            inner = pymupdf.Rect(rect.x0 + inset, rect.y0 + inset, rect.x1 - inset, rect.y1 - inset)
            shape.draw_rect(inner)
            shape.finish(width=0.9, color=rgb, fill=None, stroke_opacity=opacity * 0.75, morph=morph)
        shape.commit(overlay=True)

        # Fit bold vector stamp text cleanly centered inside box
        font = pymupdf.Font("hebo")
        avail_w = max(rect.width * 0.82, 10.0)
        avail_h = max(rect.height * 0.58, 8.0)
        unit_w = max(font.text_length(label, fontsize=1.0), 0.5)
        fs = min(avail_w / unit_w, avail_h)
        fs = max(6.0, min(64.0, fs))
        text_w = font.text_length(label, fontsize=fs)
        cx = (rect.x0 + rect.x1) / 2.0
        cy = (rect.y0 + rect.y1) / 2.0
        baseline_y = cy + fs * 0.34
        pt = pymupdf.Point(cx - text_w / 2.0, baseline_y)
        shape2 = page.new_shape()
        shape2.insert_text(
            pt,
            label,
            fontsize=fs,
            fontname="hebo",
            color=rgb,
            fill_opacity=opacity,
            morph=morph,
        )
        shape2.commit(overlay=True)


def save_edited_pdf(
    source_path: str,
    output_path: str,
    page_plan: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    Save an edited PDF losslessly.

    `page_plan` defines the final ordered pages:
      - sourceIndex: int | None (None inserts a blank page)
      - rotationDelta: int (0, 90, 180, 270)
      - blankWidthPt / blankHeightPt: dimensions when sourceIndex is None
      - annotations: list of annotation dicts for that page
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"Source PDF not found: {source_path}")
    if not page_plan:
        raise ValueError("Cannot save a PDF with zero pages.")

    orig_size = src.stat().st_size

    with pymupdf.open(str(src)) as src_doc:
        out_doc = pymupdf.open()
        # Preserve document metadata
        if src_doc.metadata:
            out_doc.set_metadata(src_doc.metadata)

        for entry in page_plan:
            src_idx = entry.get("sourceIndex")
            rot_delta = int(entry.get("rotationDelta", 0) or 0) % 360

            if src_idx is None:
                bw = float(entry.get("blankWidthPt", 595.28))
                bh = float(entry.get("blankHeightPt", 841.89))
                page = out_doc.new_page(width=bw, height=bh)
            else:
                idx = int(src_idx)
                if idx < 0 or idx >= src_doc.page_count:
                    raise IndexError(f"Source page index {idx} out of range.")
                out_doc.insert_pdf(src_doc, from_page=idx, to_page=idx)
                page = out_doc.load_page(out_doc.page_count - 1)
                if rot_delta:
                    page.set_rotation((page.rotation + rot_delta) % 360)

            anns = entry.get("annotations") or []
            if anns:
                _normalize_page_for_drawing(page)

            # Pass 1: Permanent redactions (cryptographically strips underlying text)
            has_true_redacts = False
            for ann in anns:
                kind = (ann.get("type") or "").lower()
                if kind in ("redact", "replace_text") and ann.get("trueRedact", False):
                    rect = _norm_to_rect(page, ann["x"], ann["y"], ann["width"], ann["height"])
                    fill_hex = ann.get("fillColor") if kind == "redact" else ann.get("bgColor", "#ffffff")
                    fill_rgb = hex_to_rgb_float(fill_hex or "#ffffff", (1.0, 1.0, 1.0))
                    page.add_redact_annot(rect, fill=fill_rgb)
                    has_true_redacts = True

            if has_true_redacts:
                # Preserve untouched images & vector art outside redaction zones
                page.apply_redactions(
                    images=pymupdf.PDF_REDACT_IMAGE_NONE,
                    graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                )

            # Pass 2: Vector edits, replacement text, highlights, shapes, ink, images, signatures
            for ann in anns:
                _apply_annotation_to_page(page, ann)

        tmp_path, target_path = _write_temp_lossless(out_doc, output_path)
        final_pages = out_doc.page_count
        out_doc.close()

    # Source handle is now closed — safe for atomic in-place overwrite on Windows & macOS
    saved_path = _commit_temp_pdf(tmp_path, target_path)

    _render_cache.clear_for_path(str(saved_path))
    new_size = saved_path.stat().st_size
    return {
        "outputPath": str(saved_path),
        "fileName": saved_path.name,
        "pageCount": final_pages,
        "originalSizeBytes": orig_size,
        "newSizeBytes": new_size,
        "qualityPreserved": True,
    }


# ---------------------------------------------------------------------------
# 3. Lossless Merge (File Mode & Visual Page Interleave Mode)
# ---------------------------------------------------------------------------

def merge_pdfs(
    output_path: str,
    *,
    files: Optional[list[dict[str, Any]]] = None,
    page_items: Optional[list[dict[str, Any]]] = None,
    add_bookmarks: bool = True,
) -> dict[str, Any]:
    """
    Losslessly merge multiple PDFs either by file+range list (`files`) or by
    individually arranged page cards (`page_items`).
    """
    out_doc = pymupdf.open()
    toc_entries: list[list[Any]] = []
    total_input_bytes = 0
    opened_docs: dict[str, pymupdf.Document] = {}

    def get_doc(path_str: str) -> pymupdf.Document:
        resolved = str(Path(path_str).resolve())
        if resolved not in opened_docs:
            p = Path(resolved)
            if not p.exists():
                raise FileNotFoundError(f"PDF not found: {path_str}")
            doc = pymupdf.open(resolved)
            if doc.needs_pass:
                doc.close()
                raise PermissionError(f"'{p.name}' is encrypted and requires a password.")
            opened_docs[resolved] = doc
        return opened_docs[resolved]

    try:
        if page_items:
            seen_files: set[str] = set()
            last_source = None
            for item in page_items:
                src_path = str(Path(item["path"]).resolve())
                src_doc = get_doc(src_path)
                if src_path not in seen_files:
                    seen_files.add(src_path)
                    total_input_bytes += Path(src_path).stat().st_size
                idx = int(item["pageIndex"])
                if idx < 0 or idx >= src_doc.page_count:
                    raise IndexError(f"Page {idx + 1} out of range in {Path(src_path).name}.")
                if add_bookmarks and src_path != last_source:
                    toc_entries.append([1, Path(src_path).stem, out_doc.page_count + 1])
                    last_source = src_path
                out_doc.insert_pdf(src_doc, from_page=idx, to_page=idx)
                rot_delta = int(item.get("rotationDelta", 0) or 0) % 360
                if rot_delta:
                    p_new = out_doc.load_page(out_doc.page_count - 1)
                    p_new.set_rotation((p_new.rotation + rot_delta) % 360)
        elif files:
            for file_spec in files:
                src_path = str(Path(file_spec["path"]).resolve())
                src_doc = get_doc(src_path)
                total_input_bytes += Path(src_path).stat().st_size
                range_str = str(file_spec.get("pageRange", "all") or "all").strip()
                indices = parse_page_range_indices(range_str, src_doc.page_count)
                if not indices:
                    continue
                start_page_1based = out_doc.page_count + 1
                if add_bookmarks:
                    toc_entries.append([1, Path(src_path).stem, start_page_1based])

                # Fast contiguous range insert when all pages in order; preserves links & outlines!
                if indices == list(range(src_doc.page_count)):
                    out_doc.insert_pdf(src_doc)
                else:
                    # Coalesce contiguous runs for efficiency & link preservation
                    run_start = indices[0]
                    run_prev = indices[0]
                    for idx in indices[1:]:
                        if idx == run_prev + 1:
                            run_prev = idx
                        else:
                            out_doc.insert_pdf(src_doc, from_page=run_start, to_page=run_prev)
                            run_start = idx
                            run_prev = idx
                    out_doc.insert_pdf(src_doc, from_page=run_start, to_page=run_prev)
        else:
            raise ValueError("Add at least one PDF file to merge.")

        if out_doc.page_count == 0:
            raise ValueError("Merged PDF has zero pages. Check your page ranges.")

        if add_bookmarks and toc_entries:
            out_doc.set_toc(toc_entries)

        tmp_path, target_path = _write_temp_lossless(out_doc, output_path)
        page_count = out_doc.page_count
    finally:
        for d in opened_docs.values():
            d.close()
        out_doc.close()

    saved_path = _commit_temp_pdf(tmp_path, target_path)

    _render_cache.clear_for_path(str(saved_path))
    return {
        "outputPath": str(saved_path),
        "fileName": saved_path.name,
        "pageCount": page_count,
        "inputSizeBytes": total_input_bytes,
        "newSizeBytes": saved_path.stat().st_size,
        "qualityPreserved": True,
    }


# ---------------------------------------------------------------------------
# 4. Lossless Split & Extract
# ---------------------------------------------------------------------------

def split_pdf(
    source_path: str,
    output_dir: str,
    *,
    mode: str = "extract_combined",
    selected_pages: Optional[list[int]] = None,
    ranges_spec: str = "",
    every_n: int = 1,
    cut_after_pages: Optional[list[int]] = None,
    prefix: Optional[str] = None,
    combined_output_path: Optional[str] = None,
) -> dict[str, Any]:
    """
    Split or extract pages from a PDF without any quality loss.

    Modes:
      - 'extract_combined': Save `selected_pages` (0-based) into one PDF.
      - 'extract_separate': Save each page in `selected_pages` as its own PDF.
      - 'ranges': Split using `ranges_spec` (e.g. '1-3, 4-6, 7-10').
      - 'every_n': Split into chunks of `every_n` pages.
      - 'cut_points': Split after each 0-based page index in `cut_after_pages`.
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")

    out_folder = Path(output_dir).resolve()
    out_folder.mkdir(parents=True, exist_ok=True)
    safe_prefix = sanitize_filename(prefix or src.stem, fallback="split")

    created_files: list[dict[str, Any]] = []

    with pymupdf.open(str(src)) as src_doc:
        total = src_doc.page_count
        if total == 0:
            raise ValueError("Source PDF has no pages.")

        groups: list[tuple[str, list[int]]] = []
        m = (mode or "extract_combined").lower()

        if m == "extract_combined":
            pages = sorted(set(int(i) for i in (selected_pages or []) if 0 <= int(i) < total))
            if not pages:
                raise ValueError("Select at least one page to extract.")
            groups = [("extracted", pages)]

        elif m == "extract_separate":
            pages = sorted(set(int(i) for i in (selected_pages or []) if 0 <= int(i) < total))
            if not pages:
                raise ValueError("Select at least one page to extract.")
            groups = [(f"page_{p + 1:03d}", [p]) for p in pages]

        elif m == "ranges":
            groups = parse_range_groups(ranges_spec, total)

        elif m == "every_n":
            n = max(1, int(every_n or 1))
            part = 1
            for start in range(0, total, n):
                end = min(total, start + n)
                label = f"part_{part:02d}_p{start + 1}-{end}" if end - start > 1 else f"page_{start + 1:03d}"
                groups.append((label, list(range(start, end))))
                part += 1

        elif m == "cut_points":
            cuts = sorted(set(int(c) for c in (cut_after_pages or []) if 0 <= int(c) < total - 1))
            start = 0
            part = 1
            for cut in cuts + [total - 1]:
                end = cut + 1
                if end > start:
                    groups.append((f"part_{part:02d}_p{start + 1}-{end}", list(range(start, end))))
                    part += 1
                    start = end
        else:
            raise ValueError(f"Unsupported split mode: {mode}")

        for idx_g, (label, page_list) in enumerate(groups):
            out_doc = pymupdf.open()
            if src_doc.metadata:
                out_doc.set_metadata(src_doc.metadata)

            # Coalesce contiguous spans to preserve internal links
            run_start = page_list[0]
            run_prev = page_list[0]
            for p_idx in page_list[1:]:
                if p_idx == run_prev + 1:
                    run_prev = p_idx
                else:
                    out_doc.insert_pdf(src_doc, from_page=run_start, to_page=run_prev)
                    run_start = p_idx
                    run_prev = p_idx
            out_doc.insert_pdf(src_doc, from_page=run_start, to_page=run_prev)

            if m == "extract_combined" and combined_output_path and idx_g == 0:
                target = Path(combined_output_path).resolve()
            else:
                target = ensure_unique_path(out_folder / f"{safe_prefix}_{label}.pdf")

            saved = _save_document_lossless(out_doc, target)
            count = out_doc.page_count
            out_doc.close()

            created_files.append(
                {
                    "path": str(saved),
                    "name": saved.name,
                    "pageCount": count,
                    "sizeBytes": saved.stat().st_size,
                }
            )

    return {
        "outputDir": str(Path(created_files[0]["path"]).parent) if created_files else str(out_folder),
        "files": created_files,
        "fileCount": len(created_files),
        "qualityPreserved": True,
    }


# ---------------------------------------------------------------------------
# 5. Lossless Watermark (Vector Text & High-DPI Logo/Image + Live Preview)
# ---------------------------------------------------------------------------

def _anchor_center(rect: pymupdf.Rect, position: str, margin_x: float, margin_y: float) -> tuple[float, float]:
    pos = (position or "center").lower()
    if "left" in pos:
        cx = rect.x0 + margin_x
    elif "right" in pos:
        cx = rect.x1 - margin_x
    else:
        cx = (rect.x0 + rect.x1) / 2.0

    if "top" in pos:
        cy = rect.y0 + margin_y
    elif "bottom" in pos:
        cy = rect.y1 - margin_y
    else:
        cy = (rect.y0 + rect.y1) / 2.0
    return cx, cy


def _stamp_watermark_on_page(page: pymupdf.Page, config: dict[str, Any]) -> None:
    """Apply vector text or crisp PNG image watermark onto a single page."""
    _normalize_page_for_drawing(page)
    wm_type = (config.get("type") or "text").lower()
    opacity = max(0.03, min(1.0, float(config.get("opacity", 0.25))))
    rotation = float(config.get("rotation", -35.0) or 0.0)
    overlay = (config.get("layer", "over") != "behind")
    tiled = bool(config.get("tiled", False))
    position = str(config.get("position", "center"))
    offset_x_pct = float(config.get("offsetX", 0.0) or 0.0) / 100.0
    offset_y_pct = float(config.get("offsetY", 0.0) or 0.0) / 100.0

    rect = page.rect

    if wm_type == "text":
        text = str(config.get("text", "CONFIDENTIAL")).strip()
        if not text:
            return
        font_family = str(config.get("fontFamily", "helvetica"))
        bold = bool(config.get("bold", True))
        italic = bool(config.get("italic", False))
        font_size = max(8.0, min(180.0, float(config.get("fontSizePt", 54.0))))
        color_hex = str(config.get("color", "#64748b"))
        rgb = hex_to_rgb_float(color_hex, (0.39, 0.45, 0.55))

        fontname = resolve_fontname(font_family, bold, italic)
        font_obj = pymupdf.Font(fontname)

        lines = text.splitlines() or [text]
        line_h = font_size * 1.2
        max_w = max((font_obj.text_length(ln, fontsize=font_size) for ln in lines), default=font_size * 3.0)
        total_h = line_h * len(lines)

        def draw_at(cx: float, cy: float) -> None:
            pivot = pymupdf.Point(cx, cy)
            morph = (pivot, pymupdf.Matrix(-rotation)) if abs(rotation % 360.0) > 0.05 else None
            if _is_latin1_safe(text):
                shape = page.new_shape()
                start_y = cy - total_h / 2.0 + font_size * 0.85
                for i, ln in enumerate(lines):
                    lw = font_obj.text_length(ln, fontsize=font_size)
                    pt = pymupdf.Point(cx - lw / 2.0, start_y + i * line_h)
                    shape.insert_text(
                        pt,
                        ln,
                        fontsize=font_size,
                        fontname=fontname,
                        color=rgb,
                        fill_opacity=opacity,
                        morph=morph,
                    )
                shape.commit(overlay=overlay)
            else:
                box = pymupdf.Rect(cx - max_w * 0.65, cy - total_h * 0.65, cx + max_w * 0.65, cy + total_h * 0.65)
                _insert_vector_text_box(
                    page,
                    box,
                    text,
                    font_family=font_family,
                    font_size_pt=font_size,
                    bold=bold,
                    italic=italic,
                    color_hex=color_hex,
                    align="center",
                    opacity=opacity,
                    rotation_deg=rotation,
                    overlay=overlay,
                )

        if tiled:
            gap_x = max(60.0, float(config.get("tileGapX", 180.0)))
            gap_y = max(60.0, float(config.get("tileGapY", 150.0)))
            step_x = max_w * 0.75 + gap_x
            step_y = total_h + gap_y
            y_cur = rect.y0 - step_y * 0.5
            row_idx = 0
            while y_cur <= rect.y1 + step_y * 0.5:
                x_shift = (step_x * 0.5) if (row_idx % 2 == 1) else 0.0
                x_cur = rect.x0 - step_x * 0.5 + x_shift
                while x_cur <= rect.x1 + step_x * 0.5:
                    draw_at(x_cur, y_cur)
                    x_cur += step_x
                y_cur += step_y
                row_idx += 1
        else:
            margin_x = max(rect.width * 0.14, min(max_w * 0.52, rect.width * 0.42))
            margin_y = max(rect.height * 0.10, min(total_h * 0.65, rect.height * 0.42))
            cx, cy = _anchor_center(rect, position, margin_x, margin_y)
            cx += offset_x_pct * rect.width
            cy += offset_y_pct * rect.height
            draw_at(cx, cy)

    elif wm_type == "image":
        raw_bytes: Optional[bytes] = None
        if config.get("imageDataUrl"):
            raw_bytes = decode_data_url(config["imageDataUrl"])
        elif config.get("imagePath") and Path(config["imagePath"]).exists():
            raw_bytes = Path(config["imagePath"]).read_bytes()
        if not raw_bytes:
            return

        if config.get("removeWhiteBg", False):
            raw_bytes = remove_white_background(raw_bytes, threshold=230)

        processed = prepare_image_with_opacity_and_rotation(
            raw_bytes,
            opacity=opacity,
            rotation_deg=rotation,
        )
        img = Image.open(io.BytesIO(processed))
        aspect = img.height / max(float(img.width), 1.0)

        scale_pct = max(5.0, min(95.0, float(config.get("imageScalePct", 32.0)))) / 100.0
        target_w = rect.width * scale_pct
        target_h = target_w * aspect
        # Prevent oversized height
        if target_h > rect.height * 0.85:
            ratio = (rect.height * 0.85) / target_h
            target_w *= ratio
            target_h *= ratio

        if tiled:
            gap_x = max(30.0, float(config.get("tileGapX", 120.0)))
            gap_y = max(30.0, float(config.get("tileGapY", 120.0)))
            step_x = target_w + gap_x
            step_y = target_h + gap_y
            y_cur = rect.y0 + target_h * 0.5
            row_idx = 0
            while y_cur < rect.y1 + target_h * 0.5:
                x_shift = (step_x * 0.5) if (row_idx % 2 == 1) else 0.0
                x_cur = rect.x0 + target_w * 0.5 + x_shift
                while x_cur < rect.x1 + target_w * 0.5:
                    box = pymupdf.Rect(
                        x_cur - target_w / 2.0,
                        y_cur - target_h / 2.0,
                        x_cur + target_w / 2.0,
                        y_cur + target_h / 2.0,
                    )
                    page.insert_image(box, stream=processed, keep_proportion=True, overlay=overlay)
                    x_cur += step_x
                y_cur += step_y
                row_idx += 1
        else:
            margin_x = max(rect.width * 0.06 + target_w / 2.0, target_w / 2.0)
            margin_y = max(rect.height * 0.06 + target_h / 2.0, target_h / 2.0)
            cx, cy = _anchor_center(rect, position, margin_x, margin_y)
            cx += offset_x_pct * rect.width
            cy += offset_y_pct * rect.height
            box = pymupdf.Rect(
                cx - target_w / 2.0,
                cy - target_h / 2.0,
                cx + target_w / 2.0,
                cy + target_h / 2.0,
            )
            page.insert_image(box, stream=processed, keep_proportion=True, overlay=overlay)


def preview_watermark_page(
    source_path: str,
    page_index: int,
    config: dict[str, Any],
    max_width: int = 920,
) -> dict[str, Any]:
    """
    Render an exact in-memory watermark preview directly through PyMuPDF so the
    UI shows a 100% faithful WYSIWYG preview of the saved PDF.
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")

    with pymupdf.open(str(src)) as src_doc:
        if page_index < 0 or page_index >= src_doc.page_count:
            raise IndexError(f"Page index {page_index} out of range.")
        # Clone single page in-memory so source is untouched
        preview_doc = pymupdf.open()
        preview_doc.insert_pdf(src_doc, from_page=page_index, to_page=page_index)
        page = preview_doc.load_page(0)
        scope = resolve_page_scope(
            config.get("pageScope", "all"),
            config.get("customRange", ""),
            src_doc.page_count,
        )
        applied = page_index in scope
        if applied:
            _stamp_watermark_on_page(page, config)

        rect = page.rect
        scale = max(0.35, min(2.5, float(max_width) / max(float(rect.width), 1.0)))
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
        data_url = encode_png_data_url(pix.tobytes("png"))
        preview_doc.close()

        return {
            "pageIndex": page_index,
            "appliedOnPage": applied,
            "widthPt": round(float(rect.width), 2),
            "heightPt": round(float(rect.height), 2),
            "dataUrl": data_url,
        }


def apply_watermark(
    source_path: str,
    output_path: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    """Apply vector text or crisp PNG image watermark losslessly across chosen pages."""
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")
    orig_size = src.stat().st_size

    with pymupdf.open(str(src)) as doc:
        if doc.needs_pass:
            raise PermissionError("This PDF is password-protected.")
        scope = resolve_page_scope(
            config.get("pageScope", "all"),
            config.get("customRange", ""),
            doc.page_count,
        )
        if not scope:
            raise ValueError("Selected page scope matched zero pages.")

        for idx in sorted(scope):
            page = doc.load_page(idx)
            _stamp_watermark_on_page(page, config)

        tmp_path, target_path = _write_temp_lossless(doc, output_path)
        page_count = doc.page_count

    saved = _commit_temp_pdf(tmp_path, target_path)

    _render_cache.clear_for_path(str(saved))
    return {
        "outputPath": str(saved),
        "fileName": saved.name,
        "pageCount": page_count,
        "watermarkedPages": len(scope),
        "originalSizeBytes": orig_size,
        "newSizeBytes": saved.stat().st_size,
        "qualityPreserved": True,
    }


# ---------------------------------------------------------------------------
# 6. Lossless Sign PDF
# ---------------------------------------------------------------------------

def apply_signatures(
    source_path: str,
    output_path: str,
    placements: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    Embed signatures, dates, initials, checkmarks, or name labels directly onto
    the PDF without rasterizing the original document.
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")
    if not placements:
        raise ValueError("Place at least one signature or field on the document first.")

    orig_size = src.stat().st_size

    with pymupdf.open(str(src)) as doc:
        if doc.needs_pass:
            raise PermissionError("This PDF is password-protected.")

        signed_pages: set[int] = set()
        for item in placements:
            p_idx = int(item.get("pageIndex", 0))
            if p_idx < 0 or p_idx >= doc.page_count:
                continue
            page = doc.load_page(p_idx)
            _normalize_page_for_drawing(page)
            signed_pages.add(p_idx)

            kind = (item.get("kind") or "signature").lower()
            if kind == "signature":
                _apply_annotation_to_page(
                    page,
                    {
                        "type": "signature",
                        "x": item["x"],
                        "y": item["y"],
                        "width": item["width"],
                        "height": item["height"],
                        "dataUrl": item.get("dataUrl"),
                        "opacity": item.get("opacity", 1.0),
                        "rotation": item.get("rotation", 0.0),
                        "keepProportion": True,
                    },
                )
            elif kind == "checkmark":
                rect = _norm_to_rect(page, item["x"], item["y"], item["width"], item["height"])
                rgb = hex_to_rgb_float(item.get("color", "#111827"), (0.07, 0.09, 0.15))
                stroke_w = max(1.6, min(rect.width, rect.height) * 0.14)
                p1 = pymupdf.Point(rect.x0 + rect.width * 0.16, rect.y0 + rect.height * 0.54)
                p2 = pymupdf.Point(rect.x0 + rect.width * 0.42, rect.y0 + rect.height * 0.80)
                p3 = pymupdf.Point(rect.x0 + rect.width * 0.86, rect.y0 + rect.height * 0.22)
                shape = page.new_shape()
                shape.draw_polyline([p1, p2, p3])
                shape.finish(width=stroke_w, color=rgb, lineCap=1, lineJoin=1, closePath=False)
                shape.commit(overlay=True)
            else:
                # Date, Name, Initials, or custom text label
                _apply_annotation_to_page(
                    page,
                    {
                        "type": "text",
                        "x": item["x"],
                        "y": item["y"],
                        "width": item["width"],
                        "height": item["height"],
                        "text": item.get("text", ""),
                        "fontFamily": item.get("fontFamily", "helvetica"),
                        "fontSizePt": item.get("fontSizePt", 12.0),
                        "bold": bool(item.get("bold", False)),
                        "italic": bool(item.get("italic", False)),
                        "color": item.get("color", "#111827"),
                        "align": item.get("align", "left"),
                        "opacity": item.get("opacity", 1.0),
                        "rotation": item.get("rotation", 0.0),
                    },
                )

        tmp_path, target_path = _write_temp_lossless(doc, output_path)
        page_count = doc.page_count

    saved = _commit_temp_pdf(tmp_path, target_path)

    _render_cache.clear_for_path(str(saved))
    return {
        "outputPath": str(saved),
        "fileName": saved.name,
        "pageCount": page_count,
        "signedPages": len(signed_pages),
        "placementCount": len(placements),
        "originalSizeBytes": orig_size,
        "newSizeBytes": saved.stat().st_size,
        "qualityPreserved": True,
    }


# ---------------------------------------------------------------------------
# 7. High-DPI PNG Export (Utility)
# ---------------------------------------------------------------------------

def export_pages_as_png(
    source_path: str,
    output_dir: str,
    page_indices: Optional[list[int]] = None,
    dpi: int = 300,
) -> dict[str, Any]:
    """Export selected or all pages to crisp high-DPI PNG images."""
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")
    out_folder = Path(output_dir).resolve()
    out_folder.mkdir(parents=True, exist_ok=True)
    safe_stem = sanitize_filename(src.stem, fallback="page")

    scale = max(72, min(600, int(dpi))) / 72.0
    mat = pymupdf.Matrix(scale, scale)
    exported: list[str] = []

    with pymupdf.open(str(src)) as doc:
        targets = page_indices if page_indices else list(range(doc.page_count))
        for idx in targets:
            if idx < 0 or idx >= doc.page_count:
                continue
            page = doc.load_page(idx)
            pix = page.get_pixmap(matrix=mat, alpha=False)
            target = ensure_unique_path(out_folder / f"{safe_stem}_page_{idx + 1:03d}.png")
            pix.save(str(target))
            exported.append(str(target))

    return {
        "outputDir": str(out_folder),
        "files": exported,
        "count": len(exported),
        "dpi": dpi,
    }


# ---------------------------------------------------------------------------
# 8. Smart PDF Compression & Optimization (Lossless + Quality-Aware Image Opt)
# ---------------------------------------------------------------------------

COMPRESSION_PRESETS: dict[str, dict[str, Any]] = {
    "lossless": {
        "optimizeImages": False,
        "targetDpi": 300,
        "jpegQuality": 95,
        "grayscaleImages": False,
        "subsetFonts": True,
        "stripMetadata": False,
        "useObjectStreams": True,
    },
    "high": {
        "optimizeImages": True,
        "targetDpi": 200,
        "jpegQuality": 86,
        "grayscaleImages": False,
        "subsetFonts": True,
        "stripMetadata": False,
        "useObjectStreams": True,
    },
    "balanced": {
        "optimizeImages": True,
        "targetDpi": 150,
        "jpegQuality": 75,
        "grayscaleImages": False,
        "subsetFonts": True,
        "stripMetadata": True,
        "useObjectStreams": True,
    },
    "maximum": {
        "optimizeImages": True,
        "targetDpi": 105,
        "jpegQuality": 60,
        "grayscaleImages": False,
        "subsetFonts": True,
        "stripMetadata": True,
        "useObjectStreams": True,
    },
}


def _resolve_compression_options(options: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    opts = dict(options or {})
    preset = str(opts.get("preset") or "high").lower()
    base = dict(COMPRESSION_PRESETS.get(preset, COMPRESSION_PRESETS["high"]))
    # Allow explicit fine-tune overrides
    for key in (
        "optimizeImages",
        "targetDpi",
        "jpegQuality",
        "grayscaleImages",
        "subsetFonts",
        "stripMetadata",
        "useObjectStreams",
    ):
        if key in opts and opts[key] is not None:
            base[key] = opts[key]
    base["preset"] = preset
    base["targetDpi"] = max(72, min(300, int(base["targetDpi"])))
    base["jpegQuality"] = max(40, min(95, int(base["jpegQuality"])))
    return base


def analyze_pdf_compression(source_path: str) -> dict[str, Any]:
    """Inspect a PDF's embedded images, fonts, and metadata to guide compression."""
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")
    file_size = src.stat().st_size

    with pymupdf.open(str(src)) as doc:
        if doc.needs_pass:
            raise PermissionError("Unlock this password-protected PDF before compressing.")

        seen_img_xrefs: set[int] = set()
        seen_fonts: set[int] = set()
        total_img_bytes = 0
        large_img_count = 0

        for idx in range(doc.page_count):
            page = doc.load_page(idx)
            for font in page.get_fonts(full=True):
                if font and font[0]:
                    seen_fonts.add(int(font[0]))
            for img in page.get_images(full=True):
                xref = int(img[0])
                if xref in seen_img_xrefs:
                    continue
                seen_img_xrefs.add(xref)
                try:
                    info = doc.extract_image(xref)
                    raw_len = len(info.get("image") or b"")
                    total_img_bytes += raw_len
                    if raw_len >= 120 * 1024 or max(info.get("width", 0), info.get("height", 0)) >= 1400:
                        large_img_count += 1
                except Exception:
                    continue

        meta = doc.metadata or {}
        has_meta = any(bool(meta.get(k)) for k in ("title", "author", "subject", "keywords", "creator", "producer"))
        img_ratio = total_img_bytes / max(file_size, 1)
        suggested = "lossless" if (len(seen_img_xrefs) == 0 or img_ratio < 0.15) else "high"

        return {
            "sizeBytes": file_size,
            "pageCount": doc.page_count,
            "imageCount": len(seen_img_xrefs),
            "largeImageCount": large_img_count,
            "totalImageBytes": total_img_bytes,
            "fontCount": len(seen_fonts),
            "hasMetadata": has_meta,
            "suggestedPreset": suggested,
        }


def compress_pdf(
    source_path: str,
    output_path: Optional[str] = None,
    options: Optional[dict[str, Any]] = None,
    preview_page_index: int = 0,
    preview_max_width: int = 860,
) -> dict[str, Any]:
    """
    Compress / optimize a PDF while keeping all vector text, fonts, and shapes crisp.

    - When `output_path` is None, runs in preview mode: compresses into a temporary
      file, computes exact byte savings, renders `preview_page_index` from the compressed
      PDF for visual side-by-side comparison, and cleans up the temp file.
    - When `output_path` is set, saves atomically (supports safe Windows in-place overwrite).
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")

    cfg = _resolve_compression_options(options)
    orig_size = src.stat().st_size
    images_optimized = 0
    images_inspected = 0

    tmp_dir = str(Path(output_path).resolve().parent) if output_path else tempfile.gettempdir()
    Path(tmp_dir).mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".pdfstudio_cmp_", suffix=".tmp.pdf", dir=tmp_dir)
    os.close(fd)
    tmp_path = Path(tmp_name)

    preview_data_url: Optional[str] = None
    page_count = 0

    try:
        with pymupdf.open(str(src)) as doc:
            if doc.needs_pass:
                raise PermissionError("Unlock this password-protected PDF before compressing.")

            page_count = doc.page_count

            if cfg["optimizeImages"]:
                # Map each unique image xref to its largest rendered display dimensions (in points)
                # and the first page hosting it so we never over-downsample reused images.
                xref_max_size_pt: dict[int, tuple[float, float]] = {}
                xref_host_page: dict[int, int] = {}
                xref_smask: dict[int, int] = {}

                for p_idx in range(doc.page_count):
                    page = doc.load_page(p_idx)
                    for img_info in page.get_images(full=True):
                        xref = int(img_info[0])
                        smask = int(img_info[1]) if len(img_info) > 1 else 0
                        if xref not in xref_host_page:
                            xref_host_page[xref] = p_idx
                            xref_smask[xref] = smask
                        rects = page.get_image_rects(xref)
                        cur_w, cur_h = xref_max_size_pt.get(xref, (0.0, 0.0))
                        for r in rects:
                            cur_w = max(cur_w, float(r.width))
                            cur_h = max(cur_h, float(r.height))
                        xref_max_size_pt[xref] = (cur_w, cur_h)

                target_dpi = float(cfg["targetDpi"])
                jpeg_q = int(cfg["jpegQuality"])
                to_gray = bool(cfg["grayscaleImages"])

                for xref, host_idx in xref_host_page.items():
                    images_inspected += 1
                    # Preserve alpha-masked transparent logos/signatures untouched to avoid artifacts
                    if xref_smask.get(xref, 0) > 0:
                        continue
                    try:
                        extracted = doc.extract_image(xref)
                    except Exception:
                        continue

                    raw_bytes = extracted.get("image") or b""
                    if len(raw_bytes) < 6 * 1024:
                        # Skip tiny icons/bullets (< 6 KB)
                        continue

                    try:
                        pil_img = Image.open(io.BytesIO(raw_bytes))
                        # Skip palette/RGBA images that contain actual transparency
                        if pil_img.mode in ("RGBA", "LA") or (
                            pil_img.mode == "P" and "transparency" in pil_img.info
                        ):
                            continue
                        w_px, h_px = pil_img.size
                        if w_px < 48 or h_px < 48:
                            continue

                        disp_w_pt, disp_h_pt = xref_max_size_pt.get(xref, (0.0, 0.0))
                        if disp_w_pt > 4.0 and disp_h_pt > 4.0:
                            max_w_px = max(48, int(round((disp_w_pt / 72.0) * target_dpi)))
                            max_h_px = max(48, int(round((disp_h_pt / 72.0) * target_dpi)))
                            scale = min(1.0, max_w_px / float(w_px), max_h_px / float(h_px))
                        else:
                            # Fallback cap for images without explicit rect
                            cap = int(round(target_dpi * 11.0))
                            scale = min(1.0, cap / float(max(w_px, h_px)))

                        if scale < 0.96:
                            new_w = max(32, int(round(w_px * scale)))
                            new_h = max(32, int(round(h_px * scale)))
                            pil_img = pil_img.resize((new_w, new_h), Image.Resampling.LANCZOS)

                        if to_gray:
                            pil_img = pil_img.convert("L")
                        elif pil_img.mode not in ("RGB", "L"):
                            pil_img = pil_img.convert("RGB")

                        buf = io.BytesIO()
                        save_kwargs: dict[str, Any] = {
                            "format": "JPEG",
                            "quality": jpeg_q,
                            "optimize": True,
                        }
                        if pil_img.mode == "RGB":
                            save_kwargs["subsampling"] = 0 if jpeg_q >= 88 else 2
                        pil_img.save(buf, **save_kwargs)
                        new_bytes = buf.getvalue()

                        # Only swap when genuinely smaller (never bloat or pointlessly re-encode)
                        if len(new_bytes) < len(raw_bytes) * 0.95:
                            host_page = doc.load_page(host_idx)
                            host_page.replace_image(xref, stream=new_bytes)
                            images_optimized += 1
                    except Exception:
                        continue

            if cfg["subsetFonts"] and hasattr(doc, "subset_fonts"):
                try:
                    doc.subset_fonts()
                except Exception:
                    pass

            if cfg["stripMetadata"]:
                try:
                    doc.set_metadata({})
                    doc.del_xml_metadata()
                except Exception:
                    pass

            doc.save(
                str(tmp_path),
                garbage=4,
                deflate=True,
                deflate_images=True,
                deflate_fonts=True,
                use_objstms=bool(cfg["useObjectStreams"]),
                clean=False,
            )

        new_size = tmp_path.stat().st_size
        saved_bytes = orig_size - new_size
        saved_pct = round((saved_bytes / max(orig_size, 1)) * 100.0, 1)

        if output_path is None:
            # Preview mode: render compressed page for live visual quality check
            with pymupdf.open(str(tmp_path)) as cdoc:
                p_idx = max(0, min(cdoc.page_count - 1, int(preview_page_index)))
                page = cdoc.load_page(p_idx)
                rect = page.rect
                scale = max(0.35, min(2.2, float(preview_max_width) / max(float(rect.width), 1.0)))
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                preview_data_url = encode_png_data_url(pix.tobytes("png"))

            tmp_path.unlink(missing_ok=True)
            return {
                "originalSizeBytes": orig_size,
                "newSizeBytes": new_size,
                "savedBytes": saved_bytes,
                "savedPercent": saved_pct,
                "imagesInspected": images_inspected,
                "imagesOptimized": images_optimized,
                "pageCount": page_count,
                "lossless": not cfg["optimizeImages"],
                "previewDataUrl": preview_data_url,
            }

        saved_target = _commit_temp_pdf(tmp_path, Path(output_path).resolve())
        _render_cache.clear_for_path(str(saved_target))
        final_size = saved_target.stat().st_size
        final_saved = orig_size - final_size
        return {
            "outputPath": str(saved_target),
            "fileName": saved_target.name,
            "pageCount": page_count,
            "originalSizeBytes": orig_size,
            "newSizeBytes": final_size,
            "savedBytes": final_saved,
            "savedPercent": round((final_saved / max(orig_size, 1)) * 100.0, 1),
            "imagesInspected": images_inspected,
            "imagesOptimized": images_optimized,
            "lossless": not cfg["optimizeImages"],
        }
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise


# ---------------------------------------------------------------------------
# 9. PDF Password Protection (AES-256 / AES-128) & Unlocking
# ---------------------------------------------------------------------------

def inspect_pdf_security(source_path: str, password: str = "") -> dict[str, Any]:
    """Inspect encryption status, verify an unlock password, and decode permissions."""
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")

    with pymupdf.open(str(src)) as doc:
        is_encrypted = _doc_has_encryption(doc)
        needs_pass = bool(doc.needs_pass)
        auth_level = 0
        authenticated = not needs_pass

        if needs_pass and password:
            auth_level = int(doc.authenticate(password))
            authenticated = auth_level > 0
        elif is_encrypted and password:
            # Owner-restricted PDF (no open password): check if supplied password unlocks owner rights
            auth_level = int(doc.authenticate(password))
            authenticated = True

        preview_url: Optional[str] = None
        page_count = 0
        perms: Optional[dict[str, Any]] = None
        if authenticated:
            page_count = doc.page_count
            perms = _permissions_to_dict(int(doc.permissions))
            if page_count > 0:
                page = doc.load_page(0)
                rect = page.rect
                scale = max(0.25, min(1.5, 420.0 / max(float(rect.width), 1.0)))
                pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                preview_url = encode_png_data_url(pix.tobytes("png"))

        return {
            "path": str(src),
            "name": src.name,
            "stem": src.stem,
            "folder": str(src.parent),
            "sizeBytes": src.stat().st_size,
            "isEncrypted": is_encrypted,
            "needsPassword": needs_pass,
            "authenticated": authenticated,
            "authLevel": auth_level,  # 0=failed, 2=user, 4=owner, 6=both
            "pageCount": page_count,
            "permissions": perms,
            "previewDataUrl": preview_url,
        }


def _build_permissions_mask(permissions: Optional[dict[str, Any]] = None) -> int:
    p = permissions or {}
    mask = 0
    print_mode = str(p.get("printMode", "high")).lower()
    if print_mode == "high":
        mask |= pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_PRINT_HQ
    elif print_mode == "low":
        mask |= pymupdf.PDF_PERM_PRINT

    if p.get("allowCopy", True):
        mask |= pymupdf.PDF_PERM_COPY | pymupdf.PDF_PERM_ACCESSIBILITY
    if p.get("allowModify", False):
        mask |= pymupdf.PDF_PERM_MODIFY | pymupdf.PDF_PERM_ASSEMBLE
    if p.get("allowAnnotate", True):
        mask |= pymupdf.PDF_PERM_ANNOTATE | pymupdf.PDF_PERM_FORM
    return mask


def protect_pdf(
    source_path: str,
    output_path: str,
    *,
    user_password: str = "",
    owner_password: str = "",
    encryption: str = "aes256",
    permissions: Optional[dict[str, Any]] = None,
    current_password: str = "",
) -> dict[str, Any]:
    """
    Encrypt a PDF with AES-256 or AES-128 password protection & permission controls
    while keeping 100% original lossless content quality.
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")

    user_pw = user_password or ""
    owner_pw = owner_password or ""
    if not user_pw and not owner_pw:
        raise ValueError("Please enter an Open Password or a Permissions (Owner) Password.")
    if not owner_pw:
        owner_pw = user_pw

    enc_const = (
        pymupdf.PDF_ENCRYPT_AES_128
        if (encryption or "").lower() == "aes128"
        else pymupdf.PDF_ENCRYPT_AES_256
    )
    perm_mask = _build_permissions_mask(permissions)
    orig_size = src.stat().st_size

    target = Path(output_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".pdfstudio_enc_", suffix=".tmp.pdf", dir=str(target.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)

    try:
        with pymupdf.open(str(src)) as doc:
            if doc.needs_pass:
                if not current_password or doc.authenticate(current_password) == 0:
                    raise PermissionError("Current password is required to modify this encrypted PDF.")
            page_count = doc.page_count
            doc.save(
                str(tmp_path),
                garbage=3,
                deflate=True,
                encryption=enc_const,
                user_pw=user_pw,
                owner_pw=owner_pw,
                permissions=perm_mask,
            )

        saved = _commit_temp_pdf(tmp_path, target)
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise

    _render_cache.clear_for_path(str(saved))
    return {
        "outputPath": str(saved),
        "fileName": saved.name,
        "pageCount": page_count,
        "encryption": "AES-128" if enc_const == pymupdf.PDF_ENCRYPT_AES_128 else "AES-256",
        "hasOpenPassword": bool(user_pw),
        "originalSizeBytes": orig_size,
        "newSizeBytes": saved.stat().st_size,
        "qualityPreserved": True,
    }


def unlock_pdf(
    source_path: str,
    output_path: str,
    password: str = "",
) -> dict[str, Any]:
    """
    Decrypt / remove password protection and permission locks from a PDF
    while preserving 100% original vector & image quality.
    """
    src = Path(source_path).resolve()
    if not src.exists():
        raise FileNotFoundError(f"PDF not found: {source_path}")
    orig_size = src.stat().st_size

    target = Path(output_path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".pdfstudio_dec_", suffix=".tmp.pdf", dir=str(target.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)

    try:
        with pymupdf.open(str(src)) as doc:
            if doc.needs_pass:
                if not password:
                    raise PermissionError("Enter the PDF password to unlock this file.")
                if doc.authenticate(password) == 0:
                    raise PermissionError("Incorrect password. Please double-check and try again.")
            elif doc.is_encrypted and password:
                # Optional authentication if user supplied owner password
                doc.authenticate(password)

            page_count = doc.page_count
            doc.save(
                str(tmp_path),
                garbage=3,
                deflate=True,
                encryption=pymupdf.PDF_ENCRYPT_NONE,
            )

        saved = _commit_temp_pdf(tmp_path, target)
    except Exception:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
        raise

    _render_cache.clear_for_path(str(saved))
    return {
        "outputPath": str(saved),
        "fileName": saved.name,
        "pageCount": page_count,
        "originalSizeBytes": orig_size,
        "newSizeBytes": saved.stat().st_size,
        "qualityPreserved": True,
    }
