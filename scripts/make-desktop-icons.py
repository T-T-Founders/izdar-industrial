"""Render the IZDAR app icon set from the brand mark geometry (no external assets).

Outputs apps/desktop/build/icon.svg, icon.png (1024), icon.ico and icon.icns.
Run: python scripts/make-desktop-icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "apps/desktop/build"
INK = (16, 27, 31, 255)  # #101B1F, measured from the supplied logo
BLUE = (36, 117, 254, 255)  # #2475FE
# Mark in its own 298 x 302 units: three columns, the middle one split by the blue square.
MARK_W, MARK_H = 298, 302
BLOCKS = [
    (0, 0, 72, 302, INK),
    (113, 0, 185, 97, INK),
    (113, 122, 185, 182, BLUE),
    (113, 206, 185, 302, INK),
    (226, 0, 298, 302, INK),
]


def svg() -> str:
    hexcolor = {INK: "#101B1F", BLUE: "#2475FE"}
    rects = "".join(
        f'<rect x="{x0 + 237}" y="{y0 + 235}" width="{x1 - x0}" height="{y1 - y0}" rx="4" fill="{hexcolor[c]}"/>'
        for x0, y0, x1, y1, c in BLOCKS
    )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 772 772">'
        '<rect x="24" y="24" width="724" height="724" rx="164" fill="#FFFFFF" stroke="#DDE3EA" stroke-width="8"/>'
        f"{rects}</svg>\n"
    )


def render(size: int) -> Image.Image:
    scale = 8
    s = size * scale
    image = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    inset = round(s * 0.03)
    border = max(scale, round(s * 0.011))
    draw.rounded_rectangle(
        (inset, inset, s - inset - 1, s - inset - 1),
        radius=round(s * 0.215),
        fill=(255, 255, 255, 255),
        outline=(221, 227, 234, 255),
        width=border,
    )
    # Small sizes give the mark more room so the three columns stay distinct.
    height = s * (0.6 if size <= 32 else 0.52)
    unit = height / MARK_H
    left = (s - MARK_W * unit) / 2
    top = (s - MARK_H * unit) / 2
    for x0, y0, x1, y1, color in BLOCKS:
        draw.rounded_rectangle(
            (left + x0 * unit, top + y0 * unit, left + x1 * unit - 1, top + y1 * unit - 1),
            radius=max(1, round(4 * unit)),
            fill=color,
        )
    return image.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "icon.svg").write_text(svg(), encoding="utf-8")
    big = render(1024)
    big.save(OUT / "icon.png")
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    frames = [render(n) for n in ico_sizes]
    frames[-1].save(
        OUT / "icon.ico", format="ICO", sizes=[(n, n) for n in ico_sizes], append_images=frames[:-1]
    )
    big.save(
        OUT / "icon.icns",
        format="ICNS",
        append_images=[render(n) for n in (16, 32, 64, 128, 256, 512)],
    )
    print("Wrote", ", ".join(p.name for p in sorted(OUT.glob("icon.*"))))


if __name__ == "__main__":
    main()
