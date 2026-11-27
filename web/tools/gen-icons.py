#!/usr/bin/env python3
"""Generate the PWA icons.

Writes web/icons/icon-192.png and web/icons/icon-512.png.

Pure stdlib on purpose — the rest of the web toolchain has no dependencies
and installing Pillow to draw four rectangles would be a poor trade. The PNG
writer below is the minimum that produces a valid 8-bit RGBA image.

The mark echoes the results layout: the protein running down the left as a
spine, with site chips stacked to its right.

    python3 web/tools/gen-icons.py
"""
from __future__ import annotations

import pathlib
import struct
import zlib

BG = (0x15, 0x21, 0x3A, 0xFF)       # deep slate, reads on both light and dark
SPINE = (0xE6, 0xED, 0xF3, 0xFF)    # --text
CHIP = (0x6E, 0xA8, 0xFE, 0xFF)     # --accent (dark theme)

# Everything is placed inside the central 80% so the icon survives the
# circular crop Android applies to `maskable` icons.
BARS = [1.0, 0.62, 0.84]  # chip widths, as fractions of the space beside the spine


def write_png(path: pathlib.Path, size: int, pixels: bytearray) -> None:
    """Write RGBA `pixels` (size*size*4 bytes) as an 8-bit PNG."""
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)  # filter type 0 (None) for each scanline
        raw += pixels[y * stride : (y + 1) * stride]

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def render(size: int, inset: float = 0.20) -> bytearray:
    px = bytearray(BG * (size * size))

    def rect(x0: float, y0: float, x1: float, y1: float, rgba) -> None:
        for y in range(max(0, int(y0)), min(size, int(y1))):
            row = y * size * 4
            for x in range(max(0, int(x0)), min(size, int(x1))):
                i = row + x * 4
                px[i : i + 4] = bytes(rgba)

    safe = size * inset
    inner = size - 2 * safe
    spine_w = max(2.0, size * 0.055)
    gap = size * 0.045

    # the protein, running down the page
    rect(safe, safe, safe + spine_w, safe + inner, SPINE)

    # chips to its right, filling the remaining width so the mark is centred
    bar_h = (inner - 2 * gap) / 3.0
    x0 = safe + spine_w + gap
    avail = safe + inner - x0
    for i, w_frac in enumerate(BARS):
        y0 = safe + i * (bar_h + gap)
        rect(x0, y0, x0 + w_frac * avail, y0 + bar_h, CHIP)
    return px


def main() -> None:
    out = pathlib.Path(__file__).resolve().parent.parent / "icons"
    out.mkdir(exist_ok=True)
    # Maskable app icons keep the safe zone; the favicon is cropped tight so
    # the mark survives being drawn at 16px.
    for size, inset in ((192, 0.20), (512, 0.20), (32, 0.08)):
        p = out / f"icon-{size}.png"
        write_png(p, size, render(size, inset))
        print(f"wrote {p.relative_to(p.parents[2])}  ({p.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
