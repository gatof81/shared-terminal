"""Shrink the README's screenshots in place (docs/images/readme/*.png).

Run after `npm run docs:shots`, from frontend/:

    pip install --target /tmp/readme-py pillow imagequant pyoxipng
    PYTHONPATH=/tmp/readme-py python3 e2e/readme/optimize.py

The app's UI is flat colour, so a 256-colour palette (libimagequant, the
library behind pngquant) is visually lossless here and cuts each image to
a fraction; oxipng then recompresses losslessly. Not an npm dependency on
purpose: it runs a handful of times a year, by hand.
"""

import pathlib
import sys

import imagequant
import oxipng
from PIL import Image

DIR = pathlib.Path(__file__).resolve().parents[3] / "docs" / "images" / "readme"

for png in sorted(DIR.glob("*.png")):
    before = png.stat().st_size
    with Image.open(png) as img:
        quantized = imagequant.quantize_pil_image(
            img.convert("RGBA"), dithering_level=1.0, max_colors=256, min_quality=80
        )
    quantized.save(png, optimize=True)
    oxipng.optimize(png, level=4, strip=oxipng.StripChunks.all())
    after = png.stat().st_size
    print(f"{png.name}: {before // 1024} KB -> {after // 1024} KB", file=sys.stderr)
