#!/usr/bin/env python3
"""Rebuild Uno's shipped marks from the original editable SVG.

Requires Inkscape and Pillow. Run from any directory:
    python3 packaging/make-icon.py
    python3 packaging/make-icon.py --check
"""

import argparse
from io import BytesIO
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "packaging/uno-mark.svg"
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def render(size, temp):
    # Rasterize the same vector at 4x and filter down for fractional pixels.
    # There are no delicate cuts or outlines in the U that disappear at 16px.
    out = temp / "render.png"
    subprocess.run([
        "inkscape", str(SOURCE), "--export-area-page", "--export-type=png",
        f"--export-width={size * 4}", f"--export-filename={out}",
    ], check=True)
    with Image.open(out) as img:
        return img.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)


def write_ico(path, frames, sizes):
    """A 32-bit icon whose frames are complete: header, BGRA rows bottom-up,
    and the AND mask the header promises. Pillow omits that mask, and Windows
    rejects the group because of it."""
    entries = []
    blobs = []
    offset = 6 + 16 * len(sizes)
    for size in sizes:
        img = frames[size].convert("RGBA")
        if size >= 256:
            buf = BytesIO()
            img.save(buf, format="PNG")
            blob = buf.getvalue()
        else:
            rows = bytearray()
            px = img.load()
            mask_row = ((size + 31) // 32) * 4
            mask = bytearray(mask_row * size)
            for y in range(size - 1, -1, -1):
                for x in range(size):
                    r, g, b, a = px[x, y]
                    rows += bytes((b, g, r, a))
                    if a == 0:
                        mask[(size - 1 - y) * mask_row + x // 8] |= 1 << (7 - x % 8)
            header = struct.pack(
                "<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, len(rows), 0, 0, 0, 0
            )
            blob = header + bytes(rows) + bytes(mask)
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


def save_image(image, format="PNG"):
    out = BytesIO()
    image.save(out, format=format)
    return out.getvalue()


def installer_art(mark, small):
    # Retain the exact dimensions required by the per-user MSI wizard.
    width = 493
    height = 58 if small else 312
    image = Image.new("RGB", (width, height), "#202020")
    x, y = (12, 5) if small else ((width - mark.width) // 2, 60)
    image.paste(mark, (x, y), mark)
    draw = ImageDraw.Draw(image)
    if small:
        draw.text((70, 28), "Uno", anchor="lm", fill="white")
    else:
        draw.text((width // 2, 246), "Uno", anchor="mm", fill="white")
    return save_image(image, "BMP")


def build(temp):
    frames = {s: render(s, temp) for s in SIZES}
    icon = temp / "uno.ico"
    write_ico(icon, frames, SIZES)
    outputs = {"packaging/uno.ico": icon.read_bytes()}
    for size in [16, 32, 256]:
        outputs[f"packaging/uno-{size}.rgba"] = frames[size].tobytes()
    pngs = {
        "packaging/uno-256.png": 256,
        "docs/assets/uno-64.png": 64,
        "docs/favicon.png": 32,
        "web/static/mark.png": 128,
        "web/static/mark-32.png": 32,
        "installer/ui/mark.png": 128,
    }
    outputs.update({path: save_image(frames[size]) for path, size in pngs.items()})
    outputs["packaging/banner.bmp"] = installer_art(frames[48], True)
    outputs["packaging/dialog.bmp"] = installer_art(render(160, temp), False)
    strip = Image.new("RGB", (sum(SIZES) + 8 * len(SIZES) + 8, 272), "#181818")
    x = 8
    for size in SIZES:
        strip.paste(frames[size], (x, 264 - size), frames[size])
        x += size + 8
    outputs["packaging/icon-sizes.png"] = save_image(strip)
    return outputs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="do not write; check every derived asset")
    args = parser.parse_args()
    with TemporaryDirectory() as temp:
        for path, value in build(Path(temp)).items():
            target = ROOT / path
            if args.check:
                if not target.is_file() or target.read_bytes() != value:
                    raise SystemExit(f"Outdated brand asset: {path}; regenerate with {__file__}")
            else:
                target.write_bytes(value)
    print(f"{'Checked' if args.check else 'Wrote'} Uno brand assets and ICO frames: {SIZES}")


if __name__ == "__main__":
    main()
