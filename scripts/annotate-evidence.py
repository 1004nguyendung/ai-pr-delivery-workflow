#!/usr/bin/env python3
"""Annotate Frontend PR screenshots with numbered [AC-x] callout boxes.

Usage:
  python3 scripts/annotate-evidence.py \
    --input raw.png \
    --output annotated.png \
    --box "AC-1:120,240,680,360:Updated status badge" \
    --box "AC-2:120,400,680,520:Chip-token Quick Add input"

Box format:
  LABEL:x1,y1,x2,y2[:Optional short note]
"""

import argparse
import sys
from pathlib import Path


def parse_box(spec: str):
    parts = spec.split(":", 2)
    if len(parts) < 2:
        raise ValueError(f"Invalid --box spec '{spec}'. Expected LABEL:x1,y1,x2,y2[:note]")
    label = parts[0].strip()
    coords = [int(v.strip()) for v in parts[1].split(",")]
    if len(coords) != 4:
        raise ValueError(f"Invalid coordinates in '{spec}'. Expected 4 integers x1,y1,x2,y2.")
    note = parts[2].strip() if len(parts) == 3 else ""
    return label, tuple(coords), note


def main() -> int:
    parser = argparse.ArgumentParser(description="Draw numbered [AC-x] callout boxes on FE PR screenshots.")
    parser.add_argument("--input", required=True, help="Input PNG/JPG screenshot path")
    parser.add_argument("--output", required=True, help="Output annotated image path")
    parser.add_argument("--box", action="append", required=True, help="Callout spec: LABEL:x1,y1,x2,y2[:note]")
    parser.add_argument("--color", default="#E11D48", help="Hex highlight color (default: #E11D48)")
    parser.add_argument("--width", type=int, default=4, help="Border thickness in px (default: 4)")
    args = parser.parse_args()

    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        print(
            "[ERROR] Pillow is not installed. Install with: python3 -m pip install pillow",
            file=sys.stderr,
        )
        return 1

    in_path = Path(args.input)
    if not in_path.exists():
        print(f"[ERROR] Input screenshot not found: {in_path}", file=sys.stderr)
        return 1

    img = Image.open(in_path).convert("RGBA")
    draw = ImageDraw.Draw(img)
    font = ImageFont.load_default()

    for spec in args.box:
        label, (x1, y1, x2, y2), note = parse_box(spec)
        draw.rectangle([x1, y1, x2, y2], outline=args.color, width=args.width)
        tag_text = f"[{label}]" + (f" {note}" if note else "")
        bbox = draw.textbbox((0, 0), tag_text, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        pad = 6
        ty1 = max(0, y1 - th - pad * 2)
        ty2 = ty1 + th + pad * 2
        tx1 = max(0, x1)
        tx2 = tx1 + tw + pad * 2
        draw.rectangle([tx1, ty1, tx2, ty2], fill=args.color)
        draw.text((tx1 + pad, ty1 + pad), tag_text, fill="#FFFFFF", font=font)

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.convert("RGB").save(out_path)
    print(f"[OK] Saved annotated AC evidence image -> {out_path} ({len(args.box)} callouts)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
