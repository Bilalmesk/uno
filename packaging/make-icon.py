#!/usr/bin/env python3
"""Draw Uno's mark at every size Windows asks for.

The mark is the same rounded square with the accent gradient the title bar
draws, so the icon, the window and the installer carry one piece of art.

    python3 packaging/make-icon.py
"""
from PIL import Image, ImageDraw

ACCENT = (91, 140, 255)
ACCENT_2 = (155, 123, 255)
SIZES = [16, 24, 32, 48, 64, 128, 256]


def render(size):
    scale = 4
    big = size * scale
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    gradient = Image.new("RGBA", (big, big))
    px = gradient.load()
    for y in range(big):
        for x in range(big):
            t = (x + y) / (2 * (big - 1)) if big > 1 else 0
            px[x, y] = (
                round(ACCENT[0] + (ACCENT_2[0] - ACCENT[0]) * t),
                round(ACCENT[1] + (ACCENT_2[1] - ACCENT[1]) * t),
                round(ACCENT[2] + (ACCENT_2[2] - ACCENT[2]) * t),
                255,
            )
    mask = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((0, 0, big - 1, big - 1), radius=round(big * 0.22), fill=255)
    img.paste(gradient, (0, 0), mask)
    return img.resize((size, size), Image.LANCZOS)


def main():
    frames = {s: render(s) for s in SIZES}
    frames[256].save("packaging/uno.ico", format="ICO", sizes=[(s, s) for s in SIZES])
    frames[32].save("packaging/uno-32.rgba", format="RGBA")
    frames[256].save("packaging/uno-256.rgba", format="RGBA")
    frames[256].save("packaging/uno-256.png", format="PNG")
    print("wrote uno.ico", SIZES)


if __name__ == "__main__":
    main()
