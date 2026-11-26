"""Generate crisp high-resolution app icons (icon.png & multi-size icon.ico) for PDF Studio."""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter


def _lerp(a: float, b: float, t: float) -> int:
    return int(round(a + (b - a) * t))


def create_icon(size: int = 1024) -> Image.Image:
    # Draw at 1024px and downsample smoothly for crisp anti-aliasing
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))

    # 1. Gradient squircle background (Rose-Crimson -> Royal Indigo)
    grad = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gpx = grad.load()
    c_tl = (244, 63, 94)    # Rose 500
    c_mid = (225, 29, 72)   # Rose 600
    c_br = (79, 70, 229)    # Indigo 600
    for y in range(size):
        ty = y / (size - 1)
        for x in range(size):
            tx = x / (size - 1)
            t = 0.52 * tx + 0.48 * ty
            if t < 0.45:
                k = t / 0.45
                r = _lerp(c_tl[0], c_mid[0], k)
                g = _lerp(c_tl[1], c_mid[1], k)
                b = _lerp(c_tl[2], c_mid[2], k)
            else:
                k = (t - 0.45) / 0.55
                r = _lerp(c_mid[0], c_br[0], k)
                g = _lerp(c_mid[1], c_br[1], k)
                b = _lerp(c_mid[2], c_br[2], k)
            gpx[x, y] = (r, g, b, 255)

    pad = int(size * 0.06)
    radius = int(size * 0.22)
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([pad, pad, size - pad, size - pad], radius=radius, fill=255)

    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bg.paste(grad, (0, 0), mask)

    # Subtle top-left gloss highlight
    gloss = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(gloss)
    gd.ellipse([-size * 0.1, -size * 0.22, size * 0.85, size * 0.55], fill=(255, 255, 255, 34))
    gloss = gloss.filter(ImageFilter.GaussianBlur(radius=size * 0.04))
    bg = Image.alpha_composite(bg, Image.composite(gloss, Image.new("RGBA", (size, size), (0, 0, 0, 0)), mask))

    # 2. Soft drop shadow beneath document sheet
    shadow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    doc_l = int(size * 0.24)
    doc_t = int(size * 0.18)
    doc_r = int(size * 0.74)
    doc_b = int(size * 0.84)
    fold = int(size * 0.14)
    sd.rounded_rectangle([doc_l, doc_t + 14, doc_r, doc_b + 14], radius=int(size * 0.04), fill=(15, 23, 42, 95))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=size * 0.025))
    img = Image.alpha_composite(bg, shadow)

    # 3. Crisp white document sheet with folded top-right corner
    sheet = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(sheet)
    doc_poly = [
        (doc_l, doc_t),
        (doc_r - fold, doc_t),
        (doc_r, doc_t + fold),
        (doc_r, doc_b),
        (doc_l, doc_b),
    ]
    d.polygon(doc_poly, fill=(255, 255, 255, 250))

    # Folded corner triangle
    fold_poly = [
        (doc_r - fold, doc_t),
        (doc_r - fold, doc_t + fold),
        (doc_r, doc_t + fold),
    ]
    d.polygon(fold_poly, fill=(226, 232, 240, 255))

    # Document content lines + PDF crimson accent bar
    bar_x0 = doc_l + int(size * 0.07)
    bar_x1 = doc_r - int(size * 0.09)
    d.rounded_rectangle(
        [bar_x0, doc_t + int(size * 0.10), bar_x0 + int(size * 0.19), doc_t + int(size * 0.165)],
        radius=int(size * 0.018),
        fill=(225, 29, 72, 245),
    )

    line_y_positions = [0.24, 0.31, 0.38, 0.45]
    line_widths = [0.96, 0.86, 0.92, 0.62]
    for ly, lw in zip(line_y_positions, line_widths):
        y0 = doc_t + int(size * ly)
        y1 = y0 + int(size * 0.026)
        x1 = bar_x0 + int((bar_x1 - bar_x0) * lw)
        d.rounded_rectangle([bar_x0, y0, x1, y1], radius=int(size * 0.013), fill=(148, 163, 184, 170))

    # Signature flourish curve near bottom of sheet
    sig_pts = []
    for i in range(60):
        t = i / 59.0
        sx = bar_x0 + t * (bar_x1 - bar_x0) * 0.72
        sy = doc_t + size * 0.555 + math.sin(t * math.pi * 2.6) * (size * 0.026) * (1.0 - 0.35 * t)
        sig_pts.append((sx, sy))
    d.line(sig_pts, fill=(79, 70, 229, 245), width=int(size * 0.018), joint="curve")

    img = Image.alpha_composite(img, sheet)

    # 4. Crisp circular badge at bottom-right with subtle pen-nib accent
    badge_cx = int(size * 0.73)
    badge_cy = int(size * 0.73)
    badge_r = int(size * 0.145)
    badge_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bd = ImageDraw.Draw(badge_layer)
    bd.ellipse(
        [badge_cx - badge_r - 8, badge_cy - badge_r - 8, badge_cx + badge_r + 8, badge_cy + badge_r + 8],
        fill=(255, 255, 255, 240),
    )
    bd.ellipse(
        [badge_cx - badge_r, badge_cy - badge_r, badge_cx + badge_r, badge_cy + badge_r],
        fill=(79, 70, 229, 255),
    )
    # Stylized diagonal pen stroke inside badge
    pen_w = int(size * 0.026)
    bd.line(
        [(badge_cx - int(badge_r * 0.42), badge_cy + int(badge_r * 0.40)),
         (badge_cx + int(badge_r * 0.38), badge_cy - int(badge_r * 0.40))],
        fill=(255, 255, 255, 255),
        width=pen_w,
    )
    # Pen tip triangle
    bd.polygon(
        [
            (badge_cx - int(badge_r * 0.52), badge_cy + int(badge_r * 0.50)),
            (badge_cx - int(badge_r * 0.24), badge_cy + int(badge_r * 0.44)),
            (badge_cx - int(badge_r * 0.46), badge_cy + int(badge_r * 0.22)),
        ],
        fill=(251, 191, 36, 255),
    )
    img = Image.alpha_composite(img, badge_layer)
    return img


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    assets = root / "assets"
    assets.mkdir(parents=True, exist_ok=True)

    icon = create_icon(1024)
    png_path = assets / "icon.png"
    ico_path = assets / "icon.ico"

    icon.save(png_path, format="PNG", optimize=True)
    icon.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"Generated icons: {png_path} and {ico_path}")


if __name__ == "__main__":
    main()
