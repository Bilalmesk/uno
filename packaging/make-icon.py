#!/usr/bin/env python3
"""Draw Uno's mark at every size Windows asks for.

The mark is a bold U on the accent gradient, drawn fresh at each size rather
than scaled from one bitmap: the small sizes get a thicker stroke and a squarer
corner so they stay legible at 16px, where a thin line turns to mush.

    python3 packaging/make-icon.py
"""
from PIL import Image, ImageDraw

ACCENT = (91, 140, 255)
ACCENT_2 = (155, 123, 255)
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def gradient(big):
    img = Image.new("RGBA", (big, big))
    px = img.load()
    for y in range(big):
        for x in range(big):
            t = (x + y) / (2 * (big - 1)) if big > 1 else 0
            px[x, y] = (
                round(ACCENT[0] + (ACCENT_2[0] - ACCENT[0]) * t),
                round(ACCENT[1] + (ACCENT_2[1] - ACCENT[1]) * t),
                round(ACCENT[2] + (ACCENT_2[2] - ACCENT[2]) * t),
                255,
            )
    return img


def render(size):
    # Small sizes are drawn bolder and squarer, not shrunk.
    small = size <= 24
    tiny = size <= 20
    scale = 8
    big = size * scale
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))

    # The tile: a rounded square of the accent gradient.
    radius = round(big * (0.18 if small else 0.22))
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, big - 1, big - 1), radius=radius, fill=255)
    img.paste(gradient(big), (0, 0), mask)

    # The U: a rounded-rect outline with its top side removed, so what is left
    # is two uprights and a rounded base.
    stroke = round(big * (0.20 if tiny else 0.17 if small else 0.14))
    inset = round(big * (0.26 if tiny else 0.28))
    left, top, right, bottom = inset, round(big * 0.24), big - inset, round(big * 0.80)
    cut = Image.new("L", (big, big), 0)
    d = ImageDraw.Draw(cut)
    d.rounded_rectangle((left, top, right, bottom), radius=round(big * 0.16), outline=255, width=stroke)
    # Remove the top bar: everything above the stroke's top edge plus half of it.
    d.rectangle((left - stroke, 0, right + stroke, top + stroke + 1), fill=0)
    img.paste((255, 255, 255, 255), (0, 0), cut)

    return img.resize((size, size), Image.LANCZOS)


def main():
    frames = {s: render(s) for s in SIZES}
    # PNG frames, which is what the exe carried when the taskbar button showed
    # the mark. Uncompressed frames are what Microsoft documents, but the BMP
    # frames Pillow writes are the change that turned the taskbar button into
    # the generic glyph, so the known-good encoding stays until a hand-written
    # writer can be checked against Windows rather than against a spec.
    frames[256].save("packaging/uno.ico", format="ICO", sizes=[(s, s) for s in SIZES])
    open("packaging/uno-16.rgba", "wb").write(frames[16].tobytes())
    open("packaging/uno-32.rgba", "wb").write(frames[32].tobytes())
    open("packaging/uno-256.rgba", "wb").write(frames[256].tobytes())
    frames[256].save("packaging/uno-256.png", format="PNG")
    frames[64].save("docs/assets/uno-64.png", format="PNG")
    frames[32].save("docs/favicon.png", format="PNG")
    print("wrote uno.ico", SIZES)
    # A strip of every size, so the shapes can be looked at rather than assumed.
    strip = Image.new("RGBA", (sum(SIZES) + 8 * len(SIZES), 256), (24, 24, 24, 255))
    x = 0
    for s in SIZES:
        strip.paste(frames[s], (x, 256 - s - 8), frames[s])
        x += s + 8
    strip.save("packaging/icon-sizes.png")


if __name__ == "__main__":
    main()
