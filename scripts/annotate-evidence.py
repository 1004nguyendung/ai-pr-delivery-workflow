#!/usr/bin/env python3
"""Annotate Frontend PR screenshots with crisp, auto-scaled [AC-x] callout boxes.

Supports both absolute pixel coordinates and percentage coordinates (for Retina/HiDPI).

Usage:
  python3 scripts/annotate-evidence.py \
    --input raw.png \
    --output annotated.png \
    --box "AC-1:120,240,680,360:Updated status badge" \
    --box "AC-2:10%,50%,85%,75%:Chip-token Quick Add input"
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import List, Tuple

SYSTEM_FONT_CANDIDATES = [
    "/System/Library/Fonts/SFNS.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]


def _parse_coord(token: str, axis_size: int) -> int:
    raw = token.strip()
    if raw.endswith("%"):
        pct = float(raw[:-1])
        if pct < 0.0 or pct > 100.0:
            raise ValueError(f"Percentage coordinate '{raw}' must be within 0%..100%.")
        return int(round((pct / 100.0) * axis_size))
    val = int(raw)
    if val < 0 or val > axis_size:
        raise ValueError(f"Pixel coordinate {val} out of image bounds [0, {axis_size}].")
    return val


def parse_box(spec: str, img_width: int, img_height: int) -> Tuple[str, Tuple[int, int, int, int], str]:
    """Parse and validate LABEL:x1,y1,x2,y2[:note] against image dimensions."""
    if img_width <= 0 or img_height <= 0:
        raise ValueError("Image dimensions must be positive.")
    parts = spec.split(":", 2)
    if len(parts) < 2:
        raise ValueError(f"Invalid --box spec '{spec}'. Expected LABEL:x1,y1,x2,y2[:note].")
    label = parts[0].strip()
    if not label:
        raise ValueError(f"Missing label in --box spec '{spec}'.")
    tokens = parts[1].split(",")
    if len(tokens) != 4:
        raise ValueError(f"Expected 4 coordinates x1,y1,x2,y2 in '{spec}'.")

    x1 = _parse_coord(tokens[0], img_width)
    y1 = _parse_coord(tokens[1], img_height)
    x2 = _parse_coord(tokens[2], img_width)
    y2 = _parse_coord(tokens[3], img_height)

    if x1 >= x2 or y1 >= y2:
        raise ValueError(
            f"Degenerate box ({x1},{y1},{x2},{y2}) in '{spec}': require x1 < x2 and y1 < y2."
        )
    note = parts[2].strip() if len(parts) == 3 else ""
    return label, (x1, y1, x2, y2), note


def compute_label_rect(
    box: Tuple[int, int, int, int],
    text_w: int,
    text_h: int,
    pad: int,
    img_w: int,
    img_h: int,
) -> Tuple[int, int, int, int]:
    """Compute a callout pill rectangle guaranteed to stay inside [0, img_w] x [0, img_h]."""
    x1, y1, _, y2 = box
    pill_w = min(img_w, text_w + pad * 2)
    pill_h = min(img_h, text_h + pad * 2)

    # Prefer placing pill just above the box; fall back to inside top or below if needed
    if y1 >= pill_h:
        ty1 = y1 - pill_h
    elif y2 + pill_h <= img_h:
        ty1 = y2
    else:
        ty1 = max(0, min(y1, img_h - pill_h))
    ty2 = min(img_h, ty1 + pill_h)

    tx1 = max(0, min(x1, img_w - pill_w))
    tx2 = min(img_w, tx1 + pill_w)
    return tx1, ty1, tx2, ty2


def load_scaled_font(img_width: int):
    from PIL import ImageFont

    font_size = max(14, min(36, int(round(img_width / 60))))
    for candidate in SYSTEM_FONT_CANDIDATES:
        if Path(candidate).exists():
            try:
                return ImageFont.truetype(candidate, size=font_size), font_size
            except OSError:
                continue
    try:
        return ImageFont.load_default(size=font_size), font_size
    except TypeError:
        return ImageFont.load_default(), 12


def annotate_image(
    input_path: Path,
    output_path: Path,
    box_specs: List[str],
    color: str = "#E11D48",
    width: int | None = None,
) -> Tuple[int, int]:
    from PIL import Image, ImageDraw

    if not input_path.exists():
        raise FileNotFoundError(f"Input screenshot not found: {input_path}")

    img = Image.open(input_path).convert("RGBA")
    img_w, img_h = img.size
    draw = ImageDraw.Draw(img)
    font, font_size = load_scaled_font(img_w)
    stroke = width if width is not None else max(3, int(round(img_w / 320)))
    pad = max(6, font_size // 3)

    for spec in box_specs:
        label, (x1, y1, x2, y2), note = parse_box(spec, img_w, img_h)
        draw.rectangle([x1, y1, x2, y2], outline=color, width=stroke)
        tag_text = f"[{label}]" + (f" {note}" if note else "")
        bbox = draw.textbbox((0, 0), tag_text, font=font)
        tw = max(1, bbox[2] - bbox[0])
        th = max(1, bbox[3] - bbox[1])
        tx1, ty1, tx2, ty2 = compute_label_rect((x1, y1, x2, y2), tw, th, pad, img_w, img_h)
        draw.rectangle([tx1, ty1, tx2, ty2], fill=color)
        draw.text((tx1 + pad, ty1 + pad - bbox[1]), tag_text, fill="#FFFFFF", font=font)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(output_path)
    return img_w, img_h


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Draw auto-scaled numbered [AC-x] callout boxes on FE PR screenshots."
    )
    parser.add_argument("--input", required=True, help="Input PNG/JPG screenshot path")
    parser.add_argument("--output", required=True, help="Output annotated image path")
    parser.add_argument(
        "--box",
        action="append",
        required=True,
        help="Callout spec: LABEL:x1,y1,x2,y2[:note] (supports pixels or percentages like 10%%)",
    )
    parser.add_argument("--color", default="#E11D48", help="Hex highlight color (default: #E11D48)")
    parser.add_argument(
        "--width",
        type=int,
        default=None,
        help="Border thickness in px (default: auto-scaled by image width)",
    )
    args = parser.parse_args(argv)

    try:
        import PIL  # noqa: F401
    except ImportError:
        print(
            "[ERROR] Pillow is not installed. Install with: python3 -m pip install pillow",
            file=sys.stderr,
        )
        return 1

    try:
        w, h = annotate_image(
            Path(args.input), Path(args.output), args.box, color=args.color, width=args.width
        )
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1

    print(
        f"[OK] Saved annotated AC evidence image ({w}x{h}) -> {args.output} ({len(args.box)} callouts)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
