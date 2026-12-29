#!/usr/bin/env python3
"""Generate reproducible Microsoft Store (MSIX) visual assets from icon-1024.png.

Produces all 40 RGBA PNG assets required by AppxManifest.template.xml using
premultiplied-alpha Lanczos resampling to avoid edge color halos on transparent
backgrounds. Re-verifies dimensions, RGBA mode, non-empty content, and
transparent corners for every generated file.
"""

from pathlib import Path
import sys
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
SOURCE_ICON = REPO_ROOT / "src-tauri" / "icons" / "icon-1024.png"
OUTPUT_DIR = REPO_ROOT / "src-tauri" / "msix" / "Assets"

# (filename, width, height, mode) where mode is "square" or "wide"
ASSETS = [
    # StoreLogo (50x50 base)
    ("StoreLogo.scale-100.png", 50, 50, "square"),
    ("StoreLogo.scale-125.png", 63, 63, "square"),
    ("StoreLogo.scale-150.png", 75, 75, "square"),
    ("StoreLogo.scale-200.png", 100, 100, "square"),
    ("StoreLogo.scale-400.png", 200, 200, "square"),
    # Square44x44Logo (scale variants)
    ("Square44x44Logo.scale-100.png", 44, 44, "square"),
    ("Square44x44Logo.scale-125.png", 55, 55, "square"),
    ("Square44x44Logo.scale-150.png", 66, 66, "square"),
    ("Square44x44Logo.scale-200.png", 88, 88, "square"),
    ("Square44x44Logo.scale-400.png", 176, 176, "square"),
    # Square44x44Logo (targetsize + unplated + lightunplated)
    ("Square44x44Logo.targetsize-16.png", 16, 16, "square"),
    ("Square44x44Logo.targetsize-24.png", 24, 24, "square"),
    ("Square44x44Logo.targetsize-32.png", 32, 32, "square"),
    ("Square44x44Logo.targetsize-48.png", 48, 48, "square"),
    ("Square44x44Logo.targetsize-256.png", 256, 256, "square"),
    ("Square44x44Logo.targetsize-16_altform-unplated.png", 16, 16, "square"),
    ("Square44x44Logo.targetsize-24_altform-unplated.png", 24, 24, "square"),
    ("Square44x44Logo.targetsize-32_altform-unplated.png", 32, 32, "square"),
    ("Square44x44Logo.targetsize-48_altform-unplated.png", 48, 48, "square"),
    ("Square44x44Logo.targetsize-256_altform-unplated.png", 256, 256, "square"),
    ("Square44x44Logo.targetsize-16_altform-lightunplated.png", 16, 16, "square"),
    ("Square44x44Logo.targetsize-24_altform-lightunplated.png", 24, 24, "square"),
    ("Square44x44Logo.targetsize-32_altform-lightunplated.png", 32, 32, "square"),
    ("Square44x44Logo.targetsize-48_altform-lightunplated.png", 48, 48, "square"),
    ("Square44x44Logo.targetsize-256_altform-lightunplated.png", 256, 256, "square"),
    # Square71x71Logo (small tile)
    ("Square71x71Logo.scale-100.png", 71, 71, "square"),
    ("Square71x71Logo.scale-125.png", 89, 89, "square"),
    ("Square71x71Logo.scale-150.png", 107, 107, "square"),
    ("Square71x71Logo.scale-200.png", 142, 142, "square"),
    ("Square71x71Logo.scale-400.png", 284, 284, "square"),
    # Square150x150Logo (medium tile)
    ("Square150x150Logo.scale-100.png", 150, 150, "square"),
    ("Square150x150Logo.scale-125.png", 188, 188, "square"),
    ("Square150x150Logo.scale-150.png", 225, 225, "square"),
    ("Square150x150Logo.scale-200.png", 300, 300, "square"),
    ("Square150x150Logo.scale-400.png", 600, 600, "square"),
    # Wide310x150Logo (wide tile, square icon centered at 72% height)
    ("Wide310x150Logo.scale-100.png", 310, 150, "wide"),
    ("Wide310x150Logo.scale-125.png", 388, 188, "wide"),
    ("Wide310x150Logo.scale-150.png", 465, 225, "wide"),
    ("Wide310x150Logo.scale-200.png", 620, 300, "wide"),
    ("Wide310x150Logo.scale-400.png", 1240, 600, "wide"),
]


def resize_premultiplied(img: Image.Image, width: int, height: int) -> Image.Image:
    """Resize an RGBA image using premultiplied alpha Lanczos resampling."""
    return (
        img.convert("RGBa")
        .resize((width, height), Image.Resampling.LANCZOS)
        .convert("RGBA")
    )


def render_wide_tile(src: Image.Image, width: int, height: int) -> Image.Image:
    """Center the square icon proportionally at 72% height on a transparent canvas."""
    icon_size = round(height * 0.72)
    icon = resize_premultiplied(src, icon_size, icon_size)
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    offset_x = (width - icon_size) // 2
    offset_y = (height - icon_size) // 2
    canvas.alpha_composite(icon, dest=(offset_x, offset_y))
    return canvas


def main() -> int:
    if not SOURCE_ICON.is_file():
        print(f"ERROR: Source icon not found: {SOURCE_ICON}", file=sys.stderr)
        return 1

    with Image.open(SOURCE_ICON) as raw:
        src = raw.convert("RGBA")
        if src.size != (1024, 1024):
            print(
                f"ERROR: Expected 1024x1024 source icon, got {src.size}",
                file=sys.stderr,
            )
            return 1

        OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        for filename, width, height, kind in ASSETS:
            out_path = OUTPUT_DIR / filename
            if kind == "wide":
                out_img = render_wide_tile(src, width, height)
            else:
                out_img = resize_premultiplied(src, width, height)
            out_img.save(out_path, format="PNG", optimize=True)

    # Verification pass: reopen every generated file and validate invariants
    errors = []
    for filename, width, height, _ in ASSETS:
        out_path = OUTPUT_DIR / filename
        with Image.open(out_path) as check:
            if check.mode != "RGBA":
                errors.append(f"{filename}: expected mode RGBA, got {check.mode}")
            if check.size != (width, height):
                errors.append(
                    f"{filename}: expected size {(width, height)}, got {check.size}"
                )
            if check.getbbox() is None:
                errors.append(f"{filename}: image is completely empty")
            corners = [
                (0, 0),
                (width - 1, 0),
                (0, height - 1),
                (width - 1, height - 1),
            ]
            for cx, cy in corners:
                alpha = check.getpixel((cx, cy))[3]
                if alpha != 0:
                    errors.append(
                        f"{filename}: corner ({cx}, {cy}) alpha={alpha} (expected 0)"
                    )

    if errors:
        print("Asset verification FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(f"OK: Generated and verified {len(ASSETS)} MSIX visual assets in {OUTPUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
