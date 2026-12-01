"""Pi Rune's icon art from pi.dev's logo (https://pi.dev/logo.svg): the logo's three paths on its
800 by 800 view box, in their own colours, on a dark squircle tile (Apple's continuous corner,
approximated by a superellipse of exponent 5). Writes art-512.png, ../icon.ico (as BMP, at the sizes the
Windows shell asks for) and apps/web's PWA icons. Then run build.py for
the macOS .icns, icon-1024.png and the Linux sizes.

Run: uv run --with pillow --with numpy python pi_art.py [--out DIR] [--tile light|dark]
(--out writes only art-512.png there, for trying a variant.)"""
import argparse, os
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "..", "..", "..", "web", "pwa", "icons")

# The logo's paths as rects on its 800 grid (one cell = 117.36 from 165.29), with their fills.
CELL, ORIGIN = 117.355, 165.29
RECTS = [
    ((0, 0, 3, 1), "#F09082"), ((2, 1, 1, 1), "#F09082"),
    ((0, 1, 1, 3), "#4D9ABF"), ((1, 2, 1, 1), "#4D9ABF"),
    ((3, 2, 1, 2), "#F1BE58"),
]
TILES = {"dark": ("#242424", "#0c0c0c"), "light": ("#ffffff", "#e9e9e9")}


def rgb(h):
    return np.array([int(h[i:i + 2], 16) for i in (1, 3, 5)], dtype=float)


def draw(size, tile, full_bleed=False):
    """The tile at `size` px, 4x supersampled. `full_bleed`: an opaque square (maskable, touch)."""
    s = size * 4
    yy, xx = np.mgrid[0:s, 0:s] + 0.5
    u, v = xx / s * 2 - 1, yy / s * 2 - 1
    alpha = np.ones((s, s)) if full_bleed else (np.abs(u) ** 5 + np.abs(v) ** 5 <= 1).astype(float)
    top, bottom = rgb(TILES[tile][0]), rgb(TILES[tile][1])
    t = (yy / s)[..., None]
    img = top * (1 - t) + bottom * t
    # A maskable icon keeps its art in the middle 80% circle: the logo shrinks to fit it.
    k = s / 800 * (0.8 if full_bleed else 1.0)
    off = s * (0.1 if full_bleed else 0.0)
    for (x, y, w, h), fill in RECTS:
        x0, y0 = off + (ORIGIN + x * CELL) * k, off + (ORIGIN + y * CELL) * k
        x1, y1 = x0 + w * CELL * k, y0 + h * CELL * k
        inside = (xx >= x0) & (xx < x1) & (yy >= y0) & (yy < y1)
        img[inside] = rgb(fill)
    rgba = np.dstack([img, alpha * 255]).round().clip(0, 255).astype(np.uint8)
    return Image.fromarray(rgba, "RGBA").resize((size, size), Image.LANCZOS)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out")
    ap.add_argument("--tile", default="dark", choices=TILES)
    a = ap.parse_args()
    if a.out:
        draw(512, a.tile).save(os.path.join(a.out, f"art-512-{a.tile}.png"), optimize=True)
        return
    draw(512, a.tile).save(os.path.join(HERE, "art-512.png"), optimize=True)
    ico = [draw(s, a.tile) for s in (256, 128, 96, 64, 48, 40, 32, 24, 20, 16)]
    ico[0].save(os.path.join(HERE, "..", "icon.ico"), sizes=[i.size for i in ico], append_images=ico[1:], bitmap_format="bmp")
    for name, s in (("favicon-32", 32), ("favicon-96", 96), ("icon-192", 192), ("icon-512", 512)):
        draw(s, a.tile).save(os.path.join(WEB, f"{name}.png"), optimize=True)
    for name, s in (("maskable-192", 192), ("maskable-512", 512), ("apple-touch-icon", 180)):
        draw(s, a.tile, full_bleed=True).convert("RGB").save(os.path.join(WEB, f"{name}.png"), optimize=True)


main()
