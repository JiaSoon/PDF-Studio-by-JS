"""Persistent Saved Signature Vault (~/.pdf-studio/signatures)."""

from __future__ import annotations

import io
import json
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from PIL import Image

from .utils import (
    decode_data_url,
    encode_png_data_url,
    get_app_data_dir,
    remove_white_background,
    trim_transparent_image,
)


class SignatureVault:
    """Stores reusable high-DPI transparent signatures locally on disk."""

    def __init__(self, base_dir: Optional[Path] = None) -> None:
        self.base_dir = (base_dir or (get_app_data_dir() / "signatures"))
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self.index_path = self.base_dir / "index.json"

    def _load_index(self) -> list[dict[str, Any]]:
        if not self.index_path.exists():
            return []
        try:
            data = json.loads(self.index_path.read_text(encoding="utf-8"))
            return data if isinstance(data, list) else []
        except Exception:
            return []

    def _save_index(self, entries: list[dict[str, Any]]) -> None:
        self.index_path.write_text(
            json.dumps(entries, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

    def list_signatures(self) -> list[dict[str, Any]]:
        entries = self._load_index()
        result: list[dict[str, Any]] = []
        valid_entries: list[dict[str, Any]] = []
        for item in entries:
            sig_id = item.get("id")
            if not sig_id:
                continue
            img_path = self.base_dir / f"{sig_id}.png"
            if not img_path.exists():
                continue
            valid_entries.append(item)
            raw = img_path.read_bytes()
            result.append(
                {
                    "id": sig_id,
                    "name": item.get("name", "Signature"),
                    "kind": item.get("kind", "drawn"),
                    "width": item.get("width", 400),
                    "height": item.get("height", 150),
                    "createdAt": item.get("createdAt", 0),
                    "dataUrl": encode_png_data_url(raw),
                }
            )
        if len(valid_entries) != len(entries):
            self._save_index(valid_entries)
        return result

    def save_signature(
        self,
        data_url: str,
        name: str = "My Signature",
        kind: str = "drawn",
        trim: bool = True,
    ) -> dict[str, Any]:
        raw = decode_data_url(data_url)
        img = Image.open(io.BytesIO(raw)).convert("RGBA")
        if trim:
            img = trim_transparent_image(img, pad=10)

        out = io.BytesIO()
        img.save(out, format="PNG", optimize=True)
        png_bytes = out.getvalue()

        sig_id = uuid.uuid4().hex[:12]
        img_path = self.base_dir / f"{sig_id}.png"
        img_path.write_bytes(png_bytes)

        meta = {
            "id": sig_id,
            "name": (name or "My Signature").strip()[:60],
            "kind": kind if kind in ("drawn", "typed", "uploaded") else "drawn",
            "width": img.width,
            "height": img.height,
            "createdAt": int(time.time() * 1000),
        }
        entries = self._load_index()
        entries.insert(0, meta)
        self._save_index(entries)

        return {**meta, "dataUrl": encode_png_data_url(png_bytes)}

    def delete_signature(self, sig_id: str) -> bool:
        entries = self._load_index()
        remaining = [e for e in entries if e.get("id") != sig_id]
        img_path = self.base_dir / f"{sig_id}.png"
        if img_path.exists():
            try:
                img_path.unlink()
            except OSError:
                pass
        self._save_index(remaining)
        return len(remaining) != len(entries)

    @staticmethod
    def clean_uploaded_image(
        image_path: Optional[str] = None,
        data_url: Optional[str] = None,
        remove_bg: bool = True,
        threshold: int = 225,
        ink_color: str = "original",
    ) -> dict[str, Any]:
        if image_path:
            raw = Path(image_path).read_bytes()
        elif data_url:
            raw = decode_data_url(data_url)
        else:
            raise ValueError("Provide an image path or data URL.")

        if remove_bg:
            cleaned = remove_white_background(raw, threshold=threshold, ink_hex=ink_color)
        else:
            img = Image.open(io.BytesIO(raw)).convert("RGBA")
            img = trim_transparent_image(img, pad=6)
            buf = io.BytesIO()
            img.save(buf, format="PNG", optimize=True)
            cleaned = buf.getvalue()

        img = Image.open(io.BytesIO(cleaned))
        return {
            "dataUrl": encode_png_data_url(cleaned),
            "width": img.width,
            "height": img.height,
        }
