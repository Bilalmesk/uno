#!/usr/bin/env python3
"""Verify the checked-in icon without needing Inkscape or regenerating assets."""

from io import BytesIO
from pathlib import Path
import struct

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SIZES = (16, 20, 24, 32, 40, 48, 64, 128, 256)


def check():
    archive = (ROOT / "packaging/uno.ico").read_bytes()
    assert struct.unpack_from("<HHH", archive) == (0, 1, len(SIZES))
    frames = {}
    next_offset = 6 + 16 * len(SIZES)
    for i, size in enumerate(SIZES):
        extent = size % 256
        w, h, colors, reserved, planes, bits, length, offset = struct.unpack_from(
            "<BBBBHHII", archive, 6 + 16 * i
        )
        assert (w, h, colors, reserved, planes, bits) == (extent, extent, 0, 0, 1, 32)
        assert offset == next_offset
        raw = archive[offset:offset + length]
        assert len(raw) == length
        next_offset += length
        if size == 256:
            assert raw.startswith(b"\x89PNG\r\n\x1a\n")
            frame = Image.open(BytesIO(raw)).convert("RGBA")
        else:
            assert struct.unpack_from("<IiiHHIIiiII", raw) == (
                40, size, size * 2, 1, 32, 0, size * size * 4, 0, 0, 0, 0
            )
            n = size * size * 4
            stride = ((size + 31) // 32) * 4
            assert length == 40 + n + stride * size
            frame = Image.frombytes("RGBA", (size, size), raw[40:40 + n], "raw", "BGRA", 0, -1)
            mask = raw[40 + n:]
            assert any(mask)
            for y in range(size):
                for x in range(size):
                    bit = mask[(size - 1 - y) * stride + x // 8] & (1 << (7 - x % 8))
                    assert bool(bit) == (frame.getpixel((x, y))[3] == 0)
        assert frame.size == (size, size)
        pixels = frame.tobytes()
        colors = tuple(zip(pixels[::4], pixels[1::4], pixels[2::4], pixels[3::4]))
        assert any(a == 0 for _, _, _, a in colors), f"size {size} lost transparent corners"
        assert any(g > 190 and b > 130 and r < 190 for r, g, b, a in colors if a > 240), f"size {size} lost the mint U"
        assert any(r > 220 and 130 < g < 245 and b < 140 for r, g, b, a in colors if a > 240), f"size {size} lost the amber dot"
        frames[size] = frame.tobytes()
    assert next_offset == len(archive)

    for size in (16, 32, 256):
        assert (ROOT / f"packaging/uno-{size}.rgba").read_bytes() == frames[size]
    for relative, size in [
        ("packaging/uno-256.png", 256), ("docs/assets/uno-64.png", 64),
        ("docs/favicon.png", 32), ("web/static/mark.png", 128),
        ("web/static/mark-32.png", 32), ("installer/ui/mark.png", 128),
    ]:
        with Image.open(ROOT / relative) as img:
            assert img.size == (size, size), relative
            assert img.convert("RGBA").tobytes() == frames[size], relative
    for filename, dims in [("banner.bmp", (493, 58)), ("dialog.bmp", (493, 312))]:
        with Image.open(ROOT / "packaging" / filename) as img:
            assert (img.format, img.mode, img.size) == ("BMP", "RGB", dims)
    print(f"Verified {len(frames)} icon sizes and matching shell, installer, app, and site assets.")


if __name__ == "__main__":
    check()
