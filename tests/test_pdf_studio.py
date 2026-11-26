"""Comprehensive tests for PDF Studio's lossless PDF engine, signature vault, and utilities."""

from __future__ import annotations

import base64
import io
from pathlib import Path

import pymupdf
import pytest
from PIL import Image, ImageDraw

from pdf_studio.engine import (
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
from pdf_studio.signatures import SignatureVault
from pdf_studio.utils import (
    encode_png_data_url,
    parse_page_range_indices,
    parse_range_groups,
    remove_white_background,
    resolve_page_scope,
)


def _make_sample_png(width: int = 80, height: int = 60, color: tuple[int, int, int] = (20, 90, 210)) -> bytes:
    """Create a deterministic lossless PNG with distinct quadrants."""
    img = Image.new("RGB", (width, height), color)
    draw = ImageDraw.Draw(img)
    draw.rectangle([0, 0, width // 2, height // 2], fill=(230, 45, 75))
    draw.rectangle([width // 2, height // 2, width, height], fill=(16, 185, 129))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_signature_on_white_paper() -> bytes:
    """Simulate a photo of dark ink signature drawn on bright white paper."""
    img = Image.new("RGB", (240, 100), (250, 250, 248))
    draw = ImageDraw.Draw(img)
    draw.line([(30, 70), (90, 28), (150, 68), (210, 32)], fill=(18, 24, 38), width=6)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _create_sample_pdf(path: Path, page_count: int = 4, embed_image_on_page0: bool = True) -> Path:
    doc = pymupdf.open()
    png_bytes = _make_sample_png()
    for i in range(page_count):
        page = doc.new_page(width=595.28, height=841.89)
        page.insert_text((72, 90), f"Document Page {i + 1}", fontsize=22, fontname="hebo")
        page.insert_text((72, 130), f"SecretCode-{i + 1}: CONFIDENTIAL-DATA", fontsize=12, fontname="helv")
        if embed_image_on_page0 and i == 0:
            page.insert_image(pymupdf.Rect(72, 200, 232, 320), stream=png_bytes)
    doc.save(str(path))
    doc.close()
    return path


def _extract_first_image_pixels(pdf_path: Path, page_index: int = 0) -> bytes:
    with pymupdf.open(str(pdf_path)) as doc:
        page = doc.load_page(page_index)
        imgs = page.get_images(full=True)
        assert len(imgs) >= 1, "Expected embedded image on page"
        xref = imgs[0][0]
        raw = doc.extract_image(xref)["image"]
        return Image.open(io.BytesIO(raw)).convert("RGB").tobytes()


# ---------------------------------------------------------------------------
# Utilities & Page Range Parsing
# ---------------------------------------------------------------------------

def test_page_range_parsing():
    assert parse_page_range_indices("all", 5) == [0, 1, 2, 3, 4]
    assert parse_page_range_indices("1-3, 5", 5) == [0, 1, 2, 4]
    assert parse_page_range_indices("4-2", 5) == [3, 2, 1]
    assert parse_range_groups("1-2, 3-5", 5) == [("1-2", [0, 1]), ("3-5", [2, 3, 4])]

    with pytest.raises(ValueError):
        parse_page_range_indices("1-8", 5)

    assert resolve_page_scope("odd", "", 5) == {0, 2, 4}
    assert resolve_page_scope("even", "", 5) == {1, 3}
    assert resolve_page_scope("first", "", 5) == {0}
    assert resolve_page_scope("last", "", 5) == {4}
    assert resolve_page_scope("custom", "2, 4-5", 5) == {1, 3, 4}


# ---------------------------------------------------------------------------
# Inspect, Render & Text Extraction
# ---------------------------------------------------------------------------

def test_inspect_render_and_extract_text(tmp_path: Path):
    pdf = _create_sample_pdf(tmp_path / "sample.pdf", page_count=3)
    info = inspect_pdf(str(pdf))
    assert info["pageCount"] == 3
    assert info["name"] == "sample.pdf"
    assert len(info["pages"]) == 3

    rendered = render_page_image(str(pdf), 0, max_width=600)
    assert rendered["dataUrl"].startswith("data:image/png;base64,")

    thumbs = render_thumbnails(str(pdf), max_dim=160)
    assert len(thumbs) == 3
    assert all(t["dataUrl"].startswith("data:image/jpeg;base64,") for t in thumbs)

    blocks = extract_page_text_blocks(str(pdf), 0)
    joined = " ".join(b["text"] for b in blocks)
    assert "Document Page 1" in joined
    assert "SecretCode-1" in joined


# ---------------------------------------------------------------------------
# Lossless Edit, True Redaction, Page Operations & In-Place Overwrite
# ---------------------------------------------------------------------------

def test_edit_pdf_lossless_and_true_redaction(tmp_path: Path):
    src = _create_sample_pdf(tmp_path / "source.pdf", page_count=3, embed_image_on_page0=True)
    orig_img_pixels = _extract_first_image_pixels(src, 0)

    blocks = extract_page_text_blocks(str(src), 0)
    secret_blk = next(b for b in blocks if "SecretCode-1" in b["text"])

    out = tmp_path / "edited.pdf"
    sticker_url = encode_png_data_url(_make_sample_png(40, 40, (255, 165, 0)))

    page_plan = [
        {
            "sourceIndex": 0,
            "rotationDelta": 0,
            "annotations": [
                {
                    "type": "replace_text",
                    "x": secret_blk["x"],
                    "y": secret_blk["y"],
                    "width": secret_blk["width"] + 0.08,
                    "height": secret_blk["height"] + 0.008,
                    "text": "REDACTED-UPDATED-VALUE",
                    "fontFamily": "helvetica",
                    "fontSizePt": 12,
                    "bold": True,
                    "color": "#1d4ed8",
                    "bgColor": "#ffffff",
                    "trueRedact": True,
                    "opacity": 1.0,
                    "rotation": 0,
                },
                {
                    "type": "text",
                    "x": 0.12,
                    "y": 0.45,
                    "width": 0.4,
                    "height": 0.08,
                    "text": "Added Vector Note",
                    "fontFamily": "times",
                    "fontSizePt": 16,
                    "color": "#111827",
                    "opacity": 1.0,
                    "rotation": 0,
                },
                {
                    "type": "highlight",
                    "x": 0.1,
                    "y": 0.08,
                    "width": 0.35,
                    "height": 0.04,
                    "color": "#fde047",
                    "opacity": 0.45,
                    "rotation": 0,
                },
                {
                    "type": "ink",
                    "x": 0.5,
                    "y": 0.5,
                    "width": 0.2,
                    "height": 0.1,
                    "points": [{"x": 0.5, "y": 0.5}, {"x": 0.6, "y": 0.55}, {"x": 0.7, "y": 0.52}],
                    "strokeColor": "#dc2626",
                    "strokeWidthPt": 3,
                    "opacity": 1.0,
                    "rotation": 0,
                },
                {
                    "type": "arrow",
                    "x": 0.5,
                    "y": 0.6,
                    "width": 0.2,
                    "height": 0.08,
                    "x1": 0.5,
                    "y1": 0.68,
                    "x2": 0.7,
                    "y2": 0.6,
                    "strokeColor": "#059669",
                    "strokeWidthPt": 2.5,
                    "opacity": 1.0,
                    "rotation": 0,
                },
                {
                    "type": "stamp",
                    "x": 0.55,
                    "y": 0.12,
                    "width": 0.32,
                    "height": 0.08,
                    "text": "APPROVED",
                    "color": "#059669",
                    "opacity": 0.85,
                    "rotation": -10,
                },
                {
                    "type": "image",
                    "x": 0.6,
                    "y": 0.75,
                    "width": 0.15,
                    "height": 0.1,
                    "dataUrl": sticker_url,
                    "opacity": 1.0,
                    "rotation": 0,
                },
            ],
        },
        # Reorder: page 3 before page 2, rotated 90 deg
        {"sourceIndex": 2, "rotationDelta": 90, "annotations": []},
        # Insert blank page with text
        {
            "sourceIndex": None,
            "blankWidthPt": 595.28,
            "blankHeightPt": 841.89,
            "annotations": [
                {
                    "type": "text",
                    "x": 0.15,
                    "y": 0.2,
                    "width": 0.5,
                    "height": 0.08,
                    "text": "Fresh Blank Page Note",
                    "fontSizePt": 18,
                    "color": "#111827",
                    "opacity": 1.0,
                    "rotation": 0,
                }
            ],
        },
    ]

    res = save_edited_pdf(str(src), str(out), page_plan)
    assert res["pageCount"] == 3
    assert res["qualityPreserved"] is True

    # Verify lossless original image pixel identity on page 0!
    edited_img_pixels = _extract_first_image_pixels(out, 0)
    assert edited_img_pixels == orig_img_pixels

    with pymupdf.open(str(out)) as doc:
        p0_text = doc.load_page(0).get_text()
        assert "Document Page 1" in p0_text
        assert "CONFIDENTIAL-DATA" not in p0_text  # Permanently redacted!
        assert "REDACTED-UPDATED-VALUE" in p0_text
        assert "Added Vector Note" in p0_text
        assert "APPROVED" in p0_text

        p1 = doc.load_page(1)
        assert "Document Page 3" in p1.get_text()
        assert p1.rotation == 90

        p2_text = doc.load_page(2).get_text()
        assert "Fresh Blank Page Note" in p2_text

    # Verify atomic in-place overwrite works safely without corruption
    res_inplace = save_edited_pdf(
        str(out),
        str(out),
        [{"sourceIndex": 0, "rotationDelta": 0, "annotations": []}],
    )
    assert res_inplace["pageCount"] == 1


@pytest.mark.parametrize("rot", [0, 90, 180, 270])
def test_rotated_page_placement_pixel_accuracy(tmp_path: Path, rot: int):
    """Annotations on rotated pages (0/90/180/270) must land accurately in visual coordinates."""
    src = tmp_path / f"rot_{rot}.pdf"
    doc = pymupdf.open()
    p = doc.new_page(width=400, height=600)
    p.set_rotation(rot)
    doc.save(str(src))
    doc.close()

    out = tmp_path / f"rot_{rot}_out.pdf"
    save_edited_pdf(
        str(src),
        str(out),
        [
            {
                "sourceIndex": 0,
                "rotationDelta": 0,
                "annotations": [
                    {
                        "type": "rect",
                        "x": 0.05,
                        "y": 0.05,
                        "width": 0.25,
                        "height": 0.25,
                        "strokeColor": "#ff0000",
                        "fillColor": "#ff0000",
                        "fillOpacity": 1.0,
                        "strokeWidthPt": 1,
                        "opacity": 1.0,
                        "rotation": 0,
                    }
                ],
            }
        ],
    )

    with pymupdf.open(str(out)) as check:
        pg = check.load_page(0)
        pix = pg.get_pixmap()
        # Center of [0.05..0.30] is 0.175 in visual width/height
        cx = int(pix.width * 0.175)
        cy = int(pix.height * 0.175)
        r, g, b = pix.pixel(cx, cy)
        assert r > 220 and g < 30 and b < 30, f"Expected red pixel at visual top-left for rot={rot}, got {(r, g, b)}"


# ---------------------------------------------------------------------------
# Merge PDFs (File Mode & Visual Page Interleave Mode)
# ---------------------------------------------------------------------------

def test_merge_files_and_visual_pages_lossless(tmp_path: Path):
    pdf_a = _create_sample_pdf(tmp_path / "alpha.pdf", page_count=3, embed_image_on_page0=True)
    pdf_b = _create_sample_pdf(tmp_path / "beta.pdf", page_count=2, embed_image_on_page0=False)
    orig_pixels = _extract_first_image_pixels(pdf_a, 0)

    merged = tmp_path / "merged.pdf"
    res = merge_pdfs(
        str(merged),
        files=[
            {"path": str(pdf_a), "pageRange": "1-2"},
            {"path": str(pdf_b), "pageRange": "all"},
        ],
        add_bookmarks=True,
    )
    assert res["pageCount"] == 4
    assert _extract_first_image_pixels(merged, 0) == orig_pixels

    with pymupdf.open(str(merged)) as doc:
        toc = doc.get_toc()
        assert len(toc) == 2
        assert toc[0][1] == "alpha"
        assert toc[1][1] == "beta"

    # Visual page interleave mode
    interleaved = tmp_path / "interleaved.pdf"
    res2 = merge_pdfs(
        str(interleaved),
        page_items=[
            {"path": str(pdf_b), "pageIndex": 1, "rotationDelta": 90},
            {"path": str(pdf_a), "pageIndex": 0, "rotationDelta": 0},
        ],
        add_bookmarks=False,
    )
    assert res2["pageCount"] == 2
    with pymupdf.open(str(interleaved)) as doc:
        assert doc.load_page(0).rotation == 90
        assert "Document Page 2" in doc.load_page(0).get_text()
        assert "Document Page 1" in doc.load_page(1).get_text()


# ---------------------------------------------------------------------------
# Split & Extract PDFs
# ---------------------------------------------------------------------------

def test_split_all_modes(tmp_path: Path):
    src = _create_sample_pdf(tmp_path / "book.pdf", page_count=5)

    # 1. Extract combined
    combined_out = tmp_path / "extract_combined.pdf"
    r1 = split_pdf(
        str(src),
        str(tmp_path / "out1"),
        mode="extract_combined",
        selected_pages=[0, 2, 4],
        combined_output_path=str(combined_out),
    )
    assert r1["fileCount"] == 1
    assert inspect_pdf(str(combined_out))["pageCount"] == 3

    # 2. Extract separate
    r2 = split_pdf(str(src), str(tmp_path / "out2"), mode="extract_separate", selected_pages=[1, 3], prefix="ch")
    assert r2["fileCount"] == 2

    # 3. Custom ranges
    r3 = split_pdf(str(src), str(tmp_path / "out3"), mode="ranges", ranges_spec="1-2, 3-5", prefix="part")
    assert r3["fileCount"] == 2
    assert r3["files"][0]["pageCount"] == 2
    assert r3["files"][1]["pageCount"] == 3

    # 4. Every N pages
    r4 = split_pdf(str(src), str(tmp_path / "out4"), mode="every_n", every_n=2, prefix="chunk")
    assert r4["fileCount"] == 3
    assert [f["pageCount"] for f in r4["files"]] == [2, 2, 1]

    # 5. Cut points (cut after page 0 and page 2 -> [0], [1,2], [3,4])
    r5 = split_pdf(str(src), str(tmp_path / "out5"), mode="cut_points", cut_after_pages=[0, 2], prefix="cut")
    assert r5["fileCount"] == 3
    assert [f["pageCount"] for f in r5["files"]] == [1, 2, 2]


# ---------------------------------------------------------------------------
# Watermark (Text + Image + Scope + Live Preview)
# ---------------------------------------------------------------------------

def test_watermark_text_image_and_preview(tmp_path: Path):
    src = _create_sample_pdf(tmp_path / "report.pdf", page_count=3, embed_image_on_page0=True)
    orig_pixels = _extract_first_image_pixels(src, 0)

    cfg = {
        "type": "text",
        "text": "DRAFT COPY",
        "fontFamily": "helvetica",
        "bold": True,
        "fontSizePt": 48,
        "color": "#dc2626",
        "opacity": 0.25,
        "rotation": -35,
        "layer": "over",
        "tiled": False,
        "position": "center",
        "pageScope": "odd",
    }

    prev0 = preview_watermark_page(str(src), 0, cfg)
    prev1 = preview_watermark_page(str(src), 1, cfg)
    assert prev0["appliedOnPage"] is True
    assert prev1["appliedOnPage"] is False
    assert prev0["dataUrl"].startswith("data:image/png;base64,")

    out = tmp_path / "report_wm.pdf"
    res = apply_watermark(str(src), str(out), cfg)
    assert res["watermarkedPages"] == 2
    assert _extract_first_image_pixels(out, 0) == orig_pixels

    with pymupdf.open(str(out)) as doc:
        assert "DRAFT COPY" in doc.load_page(0).get_text()
        assert "DRAFT COPY" not in doc.load_page(1).get_text()
        assert "DRAFT COPY" in doc.load_page(2).get_text()

    # Tiled Logo Watermark
    logo_url = encode_png_data_url(_make_signature_on_white_paper())
    out_logo = tmp_path / "report_logo_wm.pdf"
    res_logo = apply_watermark(
        str(src),
        str(out_logo),
        {
            "type": "image",
            "imageDataUrl": logo_url,
            "imageScalePct": 25,
            "removeWhiteBg": True,
            "opacity": 0.3,
            "rotation": -25,
            "layer": "behind",
            "tiled": True,
            "tileGapX": 140,
            "tileGapY": 140,
            "pageScope": "first",
        },
    )
    assert res_logo["watermarkedPages"] == 1


# ---------------------------------------------------------------------------
# Signature Vault, Paper Background Removal & Sign PDF
# ---------------------------------------------------------------------------

def test_signature_vault_and_sign_pdf(tmp_path: Path):
    # 1. Paper white-background removal
    paper_sig = _make_signature_on_white_paper()
    cleaned_png = remove_white_background(paper_sig, threshold=225, ink_hex="#1e3a8a")
    im = Image.open(io.BytesIO(cleaned_png)).convert("RGBA")
    # Corners must be transparent (white paper removed)
    assert im.getpixel((0, 0))[3] == 0
    # Must contain opaque ink pixels recolored near navy blue
    pixels = list(im.get_flattened_data()) if hasattr(im, "get_flattened_data") else list(im.getdata())
    opaque_pixels = [px for px in pixels if px[3] > 200]
    assert len(opaque_pixels) > 100
    assert all(px[2] > px[0] for px in opaque_pixels[:20])

    # 2. Vault CRUD
    vault = SignatureVault(base_dir=tmp_path / "vault")
    saved = vault.save_signature(encode_png_data_url(cleaned_png), name="Formal Sig", kind="uploaded")
    assert saved["name"] == "Formal Sig"
    listed = vault.list_signatures()
    assert len(listed) == 1
    assert listed[0]["id"] == saved["id"]

    # 3. Sign PDF losslessly
    contract = _create_sample_pdf(tmp_path / "contract.pdf", page_count=2, embed_image_on_page0=True)
    orig_pixels = _extract_first_image_pixels(contract, 0)
    signed_out = tmp_path / "contract_signed.pdf"

    res = apply_signatures(
        str(contract),
        str(signed_out),
        [
            {
                "pageIndex": 0,
                "kind": "signature",
                "x": 0.15,
                "y": 0.72,
                "width": 0.28,
                "height": 0.08,
                "dataUrl": saved["dataUrl"],
                "opacity": 1.0,
                "rotation": 0,
            },
            {
                "pageIndex": 0,
                "kind": "date",
                "x": 0.55,
                "y": 0.74,
                "width": 0.25,
                "height": 0.04,
                "text": "Nov 26, 2026",
                "fontSizePt": 12,
                "color": "#111827",
            },
            {
                "pageIndex": 1,
                "kind": "checkmark",
                "x": 0.1,
                "y": 0.5,
                "width": 0.05,
                "height": 0.04,
                "color": "#059669",
            },
        ],
    )
    assert res["signedPages"] == 2
    assert res["placementCount"] == 3
    assert _extract_first_image_pixels(signed_out, 0) == orig_pixels

    with pymupdf.open(str(signed_out)) as doc:
        assert "Nov 26, 2026" in doc.load_page(0).get_text()
        assert "Document Page 1" in doc.load_page(0).get_text()

    # 4. PNG Export utility
    png_res = export_pages_as_png(str(signed_out), str(tmp_path / "pngs"), page_indices=[0], dpi=150)
    assert png_res["count"] == 1
    assert Path(png_res["files"][0]).exists()

    # 5. Vault delete
    assert vault.delete_signature(saved["id"]) is True
    assert vault.list_signatures() == []


# ---------------------------------------------------------------------------
# Compression (Lossless + Quality-Aware Photo Optimization + Preview)
# ---------------------------------------------------------------------------

def _make_highres_photo_png(width: int = 1200, height: int = 900) -> bytes:
    """Create a rich smooth-gradient + geometric photo PNG (~hundreds of KB) to test real compression."""
    img = Image.new("RGB", (width, height))
    px = img.load()
    for y in range(height):
        for x in range(width):
            px[x, y] = (
                (x * 255 // width) ^ ((y * 3) & 63),
                (y * 255 // height) ^ ((x * 5) & 31),
                ((x + y) * 127 // (width + height)) + 60,
            )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_compress_pdf_lossless_and_photo_optimization(tmp_path: Path):
    src = tmp_path / "heavy_photo.pdf"
    photo_png = _make_highres_photo_png(1200, 900)
    # Also embed an alpha-transparent logo to ensure transparency is preserved
    logo = Image.new("RGBA", (120, 120), (0, 0, 0, 0))
    ImageDraw.Draw(logo).ellipse([10, 10, 110, 110], fill=(79, 70, 229, 255))
    logo_buf = io.BytesIO()
    logo.save(logo_buf, format="PNG")

    doc = pymupdf.open()
    doc.set_metadata({"title": "Heavy Report", "author": "JS"})
    p = doc.new_page(width=595.28, height=841.89)
    p.insert_text((72, 72), "Crisp Vector Title Stays Sharp", fontsize=20, fontname="hebo")
    # Insert 1200x900 photo at 240x180 pt (~360 DPI) -> huge candidate for optimization
    p.insert_image(pymupdf.Rect(72, 120, 312, 300), stream=photo_png)
    p.insert_image(pymupdf.Rect(350, 120, 450, 220), stream=logo_buf.getvalue())
    doc.save(str(src))
    doc.close()

    # 1. Structure analysis
    analysis = analyze_pdf_compression(str(src))
    assert analysis["imageCount"] == 2
    assert analysis["totalImageBytes"] > 50_000
    assert analysis["hasMetadata"] is True
    assert analysis["suggestedPreset"] == "high"

    # 2. Lossless cleanup keeps photo pixels 100% identical
    orig_photo_pixels = _extract_first_image_pixels(src, 0)
    lossless_out = tmp_path / "lossless.pdf"
    r_lossless = compress_pdf(str(src), str(lossless_out), {"preset": "lossless"})
    assert r_lossless["lossless"] is True
    assert r_lossless["imagesOptimized"] == 0
    assert _extract_first_image_pixels(lossless_out, 0) == orig_photo_pixels

    # 3. Preview mode (no output file written) returns real savings & preview image
    prev = compress_pdf(str(src), output_path=None, options={"preset": "balanced"}, preview_page_index=0)
    assert prev["savedBytes"] > 0
    assert prev["savedPercent"] > 30.0
    assert prev["imagesOptimized"] == 1  # Optimized photo, skipped transparent RGBA logo!
    assert prev["previewDataUrl"].startswith("data:image/png;base64,")

    # 4. Maximum + Grayscale + Strip Metadata
    max_out = tmp_path / "max_compressed.pdf"
    r_max = compress_pdf(
        str(src),
        str(max_out),
        {"preset": "maximum", "grayscaleImages": True, "stripMetadata": True},
    )
    assert r_max["newSizeBytes"] < r_max["originalSizeBytes"] * 0.4
    assert r_max["imagesOptimized"] == 1
    with pymupdf.open(str(max_out)) as cdoc:
        assert "Crisp Vector Title Stays Sharp" in cdoc.load_page(0).get_text()
        assert not (cdoc.metadata or {}).get("author")

    # 5. Atomic in-place overwrite works cleanly on Windows
    r_inplace = compress_pdf(str(max_out), str(max_out), {"preset": "lossless"})
    assert r_inplace["pageCount"] == 1


# ---------------------------------------------------------------------------
# PDF Password Protection (AES-256 / AES-128) & Unlocking
# ---------------------------------------------------------------------------

def test_protect_and_unlock_pdf_aes256_and_permissions(tmp_path: Path):
    src = _create_sample_pdf(tmp_path / "secret_doc.pdf", page_count=2, embed_image_on_page0=True)
    orig_pixels = _extract_first_image_pixels(src, 0)

    # 1. Encrypt with AES-256 + Open Password + Restricted Permissions
    locked_pdf = tmp_path / "secret_locked.pdf"
    res = protect_pdf(
        str(src),
        str(locked_pdf),
        user_password="OpenPass2026!",
        owner_password="OwnerAdmin99!",
        encryption="aes256",
        permissions={
            "printMode": "low",
            "allowCopy": False,
            "allowModify": False,
            "allowAnnotate": True,
        },
    )
    assert res["encryption"] == "AES-256"
    assert res["hasOpenPassword"] is True
    assert res["pageCount"] == 2

    # inspect_pdf flags it as locked gracefully
    info = inspect_pdf(str(locked_pdf))
    assert info["isEncrypted"] is True
    assert info["needsPassword"] is True
    assert info["locked"] is True

    # Security inspection: empty & wrong password fail; right password unlocks & decodes permissions
    sec_empty = inspect_pdf_security(str(locked_pdf), "")
    assert sec_empty["authenticated"] is False

    sec_wrong = inspect_pdf_security(str(locked_pdf), "WrongPassword")
    assert sec_wrong["authenticated"] is False

    sec_ok = inspect_pdf_security(str(locked_pdf), "OpenPass2026!")
    assert sec_ok["authenticated"] is True
    assert sec_ok["pageCount"] == 2
    assert sec_ok["previewDataUrl"].startswith("data:image/png;base64,")
    assert sec_ok["permissions"]["printMode"] == "low"
    assert sec_ok["permissions"]["allowCopy"] is False
    assert sec_ok["permissions"]["allowModify"] is False
    assert sec_ok["permissions"]["allowAnnotate"] is True

    # 2. Unlock fails on wrong password, succeeds on right password and stays 100% lossless
    unlocked_pdf = tmp_path / "secret_unlocked.pdf"
    with pytest.raises(PermissionError):
        unlock_pdf(str(locked_pdf), str(unlocked_pdf), password="WrongPassword")

    u_res = unlock_pdf(str(locked_pdf), str(unlocked_pdf), password="OpenPass2026!")
    assert u_res["pageCount"] == 2
    assert u_res["qualityPreserved"] is True

    u_info = inspect_pdf(str(unlocked_pdf))
    assert u_info["isEncrypted"] is False
    assert u_info["locked"] is False
    assert _extract_first_image_pixels(unlocked_pdf, 0) == orig_pixels

    # 3. Owner-only permissions lock (no open password)
    owner_only = tmp_path / "owner_only.pdf"
    protect_pdf(
        str(src),
        str(owner_only),
        user_password="",
        owner_password="OwnerSecret!",
        encryption="aes128",
        permissions={"printMode": "none", "allowCopy": False, "allowModify": False, "allowAnnotate": False},
    )
    o_sec = inspect_pdf_security(str(owner_only), "")
    assert o_sec["isEncrypted"] is True
    assert o_sec["needsPassword"] is False
    assert o_sec["permissions"]["printMode"] == "none"
    assert o_sec["permissions"]["allowCopy"] is False

    o_unlocked = tmp_path / "owner_unlocked.pdf"
    unlock_pdf(str(owner_only), str(o_unlocked), password="OwnerSecret!")
    assert inspect_pdf(str(o_unlocked))["isEncrypted"] is False

