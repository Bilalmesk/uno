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


def write_ico(path, frames, sizes):
    """A 32-bit icon whose frames are complete: header, BGRA rows bottom-up,
    and the AND mask the header promises. Pillow omits that mask, and Windows
    rejects the group because of it."""
    import struct

    entries = []
    blobs = []
    offset = 6 + 16 * len(sizes)
    for size in sizes:
        img = frames[size].convert("RGBA")
        if size >= 256:
            import io
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            blob = buf.getvalue()
        else:
            rows = bytearray()
            px = img.load()
            for y in range(size - 1, -1, -1):
                for x in range(size):
                    r, g, b, a = px[x, y]
                    rows += bytes((b, g, r, a))
            header = struct.pack(
                "<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, len(rows), 0, 0, 0, 0
            )
            mask_row = ((size + 31) // 32) * 4
            blob = header + bytes(rows) + bytes(mask_row * size)
        entries.append((size, len(blob), offset))
        blobs.append(blob)
        offset += len(blob)

    out = bytearray(struct.pack("<HHH", 0, 1, len(sizes)))
    for size, length, at in entries:
        out += struct.pack(
            "<BBBBHHII",
            0 if size >= 256 else size,
            0 if size >= 256 else size,
            0,
            0,
            1,
            32,
            length,
            at,
        )
    for blob in blobs:
        out += blob
    with open(path, "wb") as f:
        f.write(out)


def main():
    frames = {s: render(s) for s in SIZES}
    # Written by hand rather than through Pillow. Pillow's BMP frames leave out
    # the AND mask that the header promises, and Windows refuses the whole
    # group: the exe then shows the generic application icon and so does the
    # taskbar. Microsoft's guidance is uncompressed frames below 256 and PNG
    # for the 256 image, which is what this writes.
    write_ico("packaging/uno.ico", frames, SIZES)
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
