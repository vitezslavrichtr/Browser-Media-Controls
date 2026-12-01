"""Generate the extension icons (icons/icon{16,32,48,128}.png).

Drawn at 512 px and downsampled so small sizes stay crisp. Run: python3 tools/make-icons.py
"""
from pathlib import Path
from PIL import Image, ImageDraw

S = 512
OUT = Path(__file__).resolve().parent.parent / "icons"


def draw() -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([16, 16, S - 16, S - 16], radius=112, fill=(27, 35, 48, 255))
    # play triangle
    d.polygon([(178, 118), (178, 318), (350, 218)], fill=(255, 255, 255, 255))
    # timeline track, played part and playhead
    d.rounded_rectangle([96, 382, 416, 410], radius=14, fill=(255, 255, 255, 70))
    d.rounded_rectangle([96, 382, 300, 410], radius=14, fill=(78, 161, 255, 255))
    d.ellipse([272, 368, 328, 424], fill=(255, 255, 255, 255))
    # marker tick
    d.rounded_rectangle([366, 362, 382, 430], radius=6, fill=(255, 210, 63, 255))
    return img


def main() -> None:
    OUT.mkdir(exist_ok=True)
    base = draw()
    for size in (16, 32, 48, 128):
        base.resize((size, size), Image.LANCZOS).save(OUT / f"icon{size}.png", optimize=True)
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
