"""Render the IZDAR app icon set from the «Лист и след» mark (docs/design/DESIGN.md 8.2).

Outputs apps/desktop/build/icon.svg (the mark verbatim), icon.png (512), icon.ico
(16-256), icon.icns and the AppX tiles in build/appx/ at their existing sizes.
Only Pillow is required: the two cubic curves of the mark are flattened here, so
no SVG rasteriser is needed and the result does not depend on system libraries.
Run: python scripts/make-desktop-icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "apps/desktop/build"
FOREST = (11, 107, 87, 255)  # #0B6B57, the square and the vein
WHITE = (255, 255, 255, 255)  # the leaf
SKY = (142, 195, 236, 255)  # #8EC3EC, the drop; used only in the mark

SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-labelledby="izdar-logo-title">
  <title id="izdar-logo-title">IZDAR — экологическая отчётность</title>
  <rect width="64" height="64" rx="16" fill="#0B6B57"/>
  <path d="M15 49C15 30 28 15 49 15c0 19-13 34-34 34z" fill="#FFFFFF"/>
  <path d="M19.5 44.5C26 38 33 31 41.5 22.5" fill="none" stroke="#0B6B57" stroke-width="3.5" stroke-linecap="round"/>
  <circle cx="47.5" cy="47.5" r="4.5" fill="#8EC3EC"/>
</svg>
"""

# The same geometry in absolute 64-unit coordinates.
LEAF = [((15, 49), (15, 30), (28, 15), (49, 15)), ((49, 15), (49, 34), (36, 49), (15, 49))]
VEIN = ((19.5, 44.5), (26, 38), (33, 31), (41.5, 22.5))
VEIN_WIDTH = 3.5
DROP = ((47.5, 47.5), 4.5)


def cubic(p0, p1, p2, p3, steps=64):
    points = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        points.append(tuple(u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d for a, b, c, d in zip(p0, p1, p2, p3)))
    return points


def render(size: int) -> Image.Image:
    """The square mark at size x size, drawn at 8x and downsampled for smooth edges."""
    scale = 8
    s = size * scale
    k = s / 64
    image = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, s - 1, s - 1), radius=round(16 * k), fill=FOREST)
    leaf = [pt for segment in LEAF for pt in cubic(*segment)]
    draw.polygon([(x * k, y * k) for x, y in leaf], fill=WHITE)
    # The vein is stroked by stamping discs densely along the curve: round caps and joins, no seams.
    r = VEIN_WIDTH * k / 2
    for x, y in cubic(*VEIN, steps=512):
        draw.ellipse((x * k - r, y * k - r, x * k + r, y * k + r), fill=FOREST)
    (cx, cy), r = DROP
    draw.ellipse(((cx - r) * k, (cy - r) * k, (cx + r) * k, (cy + r) * k), fill=SKY)
    return image.resize((size, size), Image.Resampling.LANCZOS)


def tile(width: int, height: int) -> Image.Image:
    """An AppX tile: the mark centred on a transparent canvas, 2px inset as before."""
    side = min(width, height) - 4 if min(width, height) > 48 else min(width, height)
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    canvas.alpha_composite(render(side), ((width - side) // 2, (height - side) // 2))
    return canvas


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "icon.svg").write_text(SVG, encoding="utf-8")
    render(512).save(OUT / "icon.png", optimize=True)
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [render(n) for n in ico_sizes]
    frames[-1].save(OUT / "icon.ico", format="ICO", sizes=[(n, n) for n in ico_sizes], append_images=frames[:-1])
    render(1024).save(OUT / "icon.icns", format="ICNS", append_images=[render(n) for n in (16, 32, 64, 128, 256, 512)])
    appx = OUT / "appx"
    appx.mkdir(exist_ok=True)
    for name, (w, h) in {
        "Square44x44Logo.png": (44, 44),
        "StoreLogo.png": (50, 50),
        "Square150x150Logo.png": (150, 150),
        "Wide310x150Logo.png": (310, 150),
    }.items():
        tile(w, h).save(appx / name, optimize=True)
    print("Wrote", ", ".join(p.name for p in sorted(OUT.glob("icon.*"))), "and", ", ".join(sorted(p.name for p in appx.glob("*.png"))))


if __name__ == "__main__":
    main()
