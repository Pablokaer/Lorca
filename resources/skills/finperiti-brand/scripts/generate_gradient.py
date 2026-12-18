#!/usr/bin/env python3
"""
Generates the Finperiti brand gradient (Petrol -> Teal, 135deg) as a PNG,
for use as a hero panel / divider / cover background image in docx, pptx,
or xlsx output. Native gradient support is unreliable or unsupported across
these formats' libraries (pptxgenjs has none at all), so a generated image
is the one approach that renders identically everywhere.

Usage:
  python3 generate_gradient.py <width> <height> <output_path> [angle_deg]

Defaults to the brand book's spec: linear-gradient(135deg, #0E4F5E 0%, #0B7E72 100%)
"""
import sys
from PIL import Image
import numpy as np
import math

START = (0x0E, 0x4F, 0x5E)  # Petrol
END = (0x0B, 0x7E, 0x72)    # Teal (gradient endpoint per brand book, distinct from Jewel Teal accent)

def make_gradient(width, height, angle_deg=135):
    # CSS-style angle: 0deg = bottom-to-top, 90deg = left-to-right, 135deg = bottom-left-to-top-right diagonal (roughly)
    # Convert to a direction vector matching CSS gradient-angle convention.
    theta = math.radians(angle_deg)
    dx, dy = math.sin(theta), -math.cos(theta)

    yy, xx = np.mgrid[0:height, 0:width]
    # normalize coords to -0.5..0.5 range centered on the image
    nx = (xx / width) - 0.5
    ny = (yy / height) - 0.5
    proj = nx * dx + ny * dy
    proj -= proj.min()
    proj /= proj.max()

    out = np.zeros((height, width, 3), dtype=np.uint8)
    for c in range(3):
        out[:, :, c] = (START[c] + (END[c] - START[c]) * proj).astype(np.uint8)

    return Image.fromarray(out, 'RGB')

def make_radial_glow(width, height, center_xy=(0.88, 0.12), dark=(8, 25, 28), light=(110, 175, 155), falloff=1.35):
    """
    A dark radial glow — lighter near center_xy (fractional 0..1 coords, default near
    top-right), fading to `dark` at the far corner. Matches the "product cover" hero
    panel style (see references/pptx-guide.md's cover-page template), as distinct from
    the flat two-stop linear `make_gradient()` used for simpler hero bands/dividers.
    """
    yy, xx = np.mgrid[0:height, 0:width]
    cx, cy = center_xy[0] * width, center_xy[1] * height
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    max_dist = np.sqrt(width ** 2 + height ** 2) / falloff
    t = np.clip(dist / max_dist, 0, 1)
    # smoothstep for a softer falloff than linear
    t = t * t * (3 - 2 * t)

    out = np.zeros((height, width, 3), dtype=np.uint8)
    for c in range(3):
        out[:, :, c] = (light[c] + (dark[c] - light[c]) * t).astype(np.uint8)
    return Image.fromarray(out, 'RGB')


if __name__ == '__main__':
    if '--radial' in sys.argv:
        sys.argv.remove('--radial')
        width = int(sys.argv[1])
        height = int(sys.argv[2])
        out_path = sys.argv[3]
        img = make_radial_glow(width, height)
        img.save(out_path)
        print(f"Wrote {out_path} ({width}x{height}, radial glow)")
    else:
        width = int(sys.argv[1])
        height = int(sys.argv[2])
        out_path = sys.argv[3]
        angle = float(sys.argv[4]) if len(sys.argv) > 4 else 135
        img = make_gradient(width, height, angle)
        img.save(out_path)
        print(f"Wrote {out_path} ({width}x{height}, {angle}deg)")
