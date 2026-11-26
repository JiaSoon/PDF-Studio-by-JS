"""Utility helpers for PDF Studio (colors, page ranges, paths, image cleanup)."""

from __future__ import annotations

import base64
import io
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Iterable, Optional

from PIL import Image


def get_app_data_dir() -> Path:
    """Return cross-platform user data directory (~/.pdf-studio)."""
    root = Path.home() / ".pdf-studio"
    root.mkdir(parents=True, exist_ok=True)
    return root


def hex_to_rgb_float(hex_color: Optional[str], default: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> tuple[float, float, float]:
    """Convert '#RRGGBB' or '#RGB' hex color to PyMuPDF RGB tuple in [0.0, 1.0]."""
    if not hex_color or not isinstance(hex_color, str):
        return default
    raw = hex_color.strip().lstrip("#")
    if len(raw) == 3:
        raw = "".join(c * 2 for c in raw)
    if len(raw) != 6:
        return default
    try:
        r = int(raw[0:2], 16) / 255.0
        g = int(raw[2:4], 16) / 255.0
        b = int(raw[4:6], 16) / 255.0
        return (r, g, b)
    except ValueError:
        return default


def int_color_to_hex(color_int: int) -> str:
    """Convert PyMuPDF integer sRGB color to '#rrggbb'."""
    r = (color_int >> 16) & 0xFF
    g = (color_int >> 8) & 0xFF
    b = color_int & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"


def parse_page_range_indices(spec: str, total_pages: int) -> list[int]:
    """
    Parse a 1-based page range spec like '1-3, 5, 8-10' or 'all' into 0-based page indices.
    Preserves the order specified by the user and allows duplicates if requested explicitly.
    Raises ValueError on invalid syntax or out-of-range page numbers.
    """
    if total_pages <= 0:
        return []
    cleaned = (spec or "").strip()
    if not cleaned or cleaned.lower() == "all":
        return list(range(total_pages))

    indices: list[int] = []
    tokens = [t.strip() for t in cleaned.split(",") if t.strip()]
    if not tokens:
        raise ValueError("Page range cannot be empty.")

    for token in tokens:
        if "-" in token:
            parts = token.split("-")
            if len(parts) != 2:
                raise ValueError(f"Invalid page range '{token}'. Use formats like '1-3, 5'.")
            start_s, end_s = parts[0].strip(), parts[1].strip()
            start = int(start_s) if start_s else 1
            end = int(end_s) if end_s else total_pages
            if start < 1 or end < 1 or start > total_pages or end > total_pages:
                raise ValueError(f"Range '{token}' is outside 1–{total_pages}.")
            if start <= end:
                indices.extend(range(start - 1, end))
            else:
                indices.extend(range(start - 1, end - 2, -1))
        else:
            num = int(token)
            if num < 1 or num > total_pages:
                raise ValueError(f"Page {num} is outside 1–{total_pages}.")
            indices.append(num - 1)
    return indices


def parse_range_groups(spec: str, total_pages: int) -> list[tuple[str, list[int]]]:
    """
    Parse comma-separated split groups like '1-3, 4-6, 7-10' into labeled 0-based page lists.
    Each comma-separated entry becomes one output document.
    """
    cleaned = (spec or "").strip()
    if not cleaned:
        raise ValueError("Please enter at least one page range (e.g. 1-3, 4-6).")
    groups: list[tuple[str, list[int]]] = []
    for token in [t.strip() for t in cleaned.split(",") if t.strip()]:
        pages = parse_page_range_indices(token, total_pages)
        safe_label = re.sub(r"[^0-9\-]+", "_", token).strip("_") or "pages"
        groups.append((safe_label, pages))
    if not groups:
        raise ValueError("No valid page ranges found.")
    return groups


def resolve_page_scope(scope: str, custom_range: str, total_pages: int) -> set[int]:
    """Resolve page scope ('all', 'first', 'last', 'odd', 'even', 'custom') to 0-based page set."""
    if total_pages <= 0:
        return set()
    s = (scope or "all").lower()
    if s == "all":
        return set(range(total_pages))
    if s == "first":
        return {0}
    if s == "last":
        return {total_pages - 1}
    if s == "odd":
        # 1-based odd pages -> 0-based even indices (0, 2, 4...)
        return {i for i in range(total_pages) if i % 2 == 0}
    if s == "even":
        # 1-based even pages -> 0-based odd indices (1, 3, 5...)
        return {i for i in range(total_pages) if i % 2 == 1}
    if s == "custom":
        return set(parse_page_range_indices(custom_range, total_pages))
    return set(range(total_pages))


def decode_data_url(data_url: str) -> bytes:
    """Decode a base64 data URL (or raw base64 string) into raw bytes."""
    if "," in data_url and data_url.strip().startswith("data:"):
        _, payload = data_url.split(",", 1)
    else:
        payload = data_url
    return base64.b64decode(payload)


def encode_png_data_url(png_bytes: bytes) -> str:
    """Encode PNG bytes to a data:image/png;base64,... URL."""
    return "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")


def trim_transparent_image(img: Image.Image, pad: int = 8) -> Image.Image:
    """Crop excess transparent borders from an RGBA image while keeping crisp padding."""
    rgba = img.convert("RGBA")
    alpha = rgba.getchannel("A")
    bbox = alpha.getbbox()
    if not bbox:
        return rgba
    x0 = max(0, bbox[0] - pad)
    y0 = max(0, bbox[1] - pad)
    x1 = min(rgba.width, bbox[2] + pad)
    y1 = min(rgba.height, bbox[3] + pad)
    return rgba.crop((x0, y0, x1, y1))


def remove_white_background(
    image_bytes: bytes,
    threshold: int = 225,
    ink_hex: Optional[str] = None,
) -> bytes:
    """
    Convert light paper background pixels in a signature/logo photo into smooth
    alpha transparency so it blends cleanly onto any PDF page.
    Optionally recolors the ink to `ink_hex` while preserving natural pen stroke shading.
    """
    img = Image.open(io.BytesIO(image_bytes)).convert("RGBA")
    pixels = img.load()
    width, height = img.size

    recolor: Optional[tuple[int, int, int]] = None
    if ink_hex and ink_hex.lower() != "original":
        rf, gf, bf = hex_to_rgb_float(ink_hex, (0.07, 0.09, 0.15))
        recolor = (int(round(rf * 255)), int(round(gf * 255)), int(round(bf * 255)))

    thresh = max(120, min(252, int(threshold)))
    feather = max(25, 255 - thresh + 30)

    for y in range(height):
        for x in range(width):
            r, g, b, a = pixels[x, y]
            if a == 0:
                continue
            lum = int(0.299 * r + 0.587 * g + 0.114 * b)
            if lum >= thresh:
                pixels[x, y] = (r, g, b, 0)
            else:
                # Smooth anti-aliased edge ramp near threshold
                dist = thresh - lum
                strength = min(1.0, dist / float(feather))
                new_a = int(round(a * strength))
                if recolor is not None:
                    pixels[x, y] = (recolor[0], recolor[1], recolor[2], new_a)
                else:
                    pixels[x, y] = (r, g, b, new_a)

    trimmed = trim_transparent_image(img, pad=10)
    out = io.BytesIO()
    trimmed.save(out, format="PNG", optimize=True)
    return out.getvalue()


def prepare_image_with_opacity_and_rotation(
    image_bytes: bytes,
    opacity: float = 1.0,
    rotation_deg: float = 0.0,
) -> bytes:
    """
    Prepare a PNG image overlay (signature, watermark logo, inserted photo)
    with exact alpha opacity and smooth Lanczos rotation without touching the PDF.
    """
    img = Image.open(io.BytesIO(image_bytes)).convert("RGBA")

    op = max(0.0, min(1.0, float(opacity)))
    if op < 0.999:
        r, g, b, a = img.split()
        a = a.point(lambda v: int(round(v * op)))
        img = Image.merge("RGBA", (r, g, b, a))

    angle = float(rotation_deg or 0.0) % 360.0
    if abs(angle) > 0.05:
        # PIL rotates counter-clockwise; UI uses clockwise positive angles
        img = img.rotate(-angle, resample=Image.Resampling.BICUBIC, expand=True)

    out = io.BytesIO()
    img.save(out, format="PNG", optimize=True)
    return out.getvalue()


def ensure_unique_path(path: Path) -> Path:
    """If `path` exists, append ' (1)', ' (2)', etc. to avoid silent overwrites."""
    if not path.exists():
        return path
    stem = path.stem
    suffix = path.suffix
    parent = path.parent
    idx = 1
    while True:
        candidate = parent / f"{stem} ({idx}){suffix}"
        if not candidate.exists():
            return candidate
        idx += 1


def sanitize_filename(name: str, fallback: str = "document") -> str:
    """Remove filesystem-unsafe characters from a filename stem."""
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", (name or "").strip())
    return cleaned.strip(". ") or fallback


def reveal_in_file_manager(target_path: str) -> bool:
    """Reveal a file or open a folder in Windows Explorer or macOS Finder."""
    p = Path(target_path)
    if not p.exists():
        return False
    try:
        if sys.platform == "win32":
            if p.is_file():
                subprocess.Popen(["explorer", "/select,", str(p.resolve())])
            else:
                subprocess.Popen(["explorer", str(p.resolve())])
        elif sys.platform == "darwin":
            if p.is_file():
                subprocess.Popen(["open", "-R", str(p.resolve())])
            else:
                subprocess.Popen(["open", str(p.resolve())])
        else:
            folder = p.parent if p.is_file() else p
            subprocess.Popen(["xdg-open", str(folder.resolve())])
        return True
    except Exception:
        return False


def is_pdf_file(path: str) -> bool:
    """Quick case-insensitive .pdf check."""
    return Path(path).is_file() and Path(path).suffix.lower() == ".pdf"


def collect_dropped_pdfs(paths: Iterable[str]) -> list[str]:
    """Expand dropped files/folders into a deduplicated list of PDF file paths."""
    found: list[str] = []
    seen: set[str] = set()
    for raw in paths:
        p = Path(raw)
        if not p.exists():
            continue
        if p.is_file() and p.suffix.lower() == ".pdf":
            resolved = str(p.resolve())
            if resolved not in seen:
                seen.add(resolved)
                found.append(resolved)
        elif p.is_dir():
            for child in sorted(p.iterdir()):
                if child.is_file() and child.suffix.lower() == ".pdf":
                    resolved = str(child.resolve())
                    if resolved not in seen:
                        seen.add(resolved)
                        found.append(resolved)
    return found
