#!/usr/bin/env python3
"""Prepare the artist / brand image for the video as a PNG.

    python3 silhouette.py photo.jpg --out silhouette.png [--cutout]

The image is kept as it is. A PNG with transparency is only trimmed to its visible pixels. An opaque
photo keeps all of its pixels; only its edges are feathered so it blends into the backdrop instead of
sitting as a hard box. With --cutout, the person is cut out first with `hyperframes remove-background`
(local u2net human-segmentation model). That works on clean shots but can leave patches on busy
stage photos. Prints JSON.
"""
import argparse
import json
import os
import subprocess
import sys

from PIL import Image

def _hf_cli():
    cfg = {}
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "config.json")) as fh:
            cfg = json.load(fh)
    except (OSError, ValueError):
        pass
    return os.path.expanduser(os.environ.get("HYPERFRAMES_CLI") or cfg.get("hyperframesCli") or "~/.claude/skills/hyperframes/scripts/plugin-cli.mjs")


HF = _hf_cli()


def has_alpha(im):
    if im.mode not in ("RGBA", "LA") and not (im.mode == "P" and "transparency" in im.info):
        return False
    a = im.convert("RGBA").getchannel("A")
    hist = a.histogram()
    transparent = sum(hist[:200])
    return transparent > 0.03 * im.width * im.height


def feather_mask(size, share):
    """Opaque in the middle, fading to transparent at every edge (smoothstep)."""
    w, h = size
    fx, fy = max(1.0, w * share), max(1.0, h * share)
    def ramp(d, f):
        t = min(1.0, d / f)
        return t * t * (3 - 2 * t)
    cols = [ramp(min(x + 0.5, w - x - 0.5), fx) for x in range(w)]
    rows = [ramp(min(y + 0.5, h - y - 0.5), fy) for y in range(h)]
    m = Image.new("L", size)
    m.putdata([round(255 * r * c) for r in rows for c in cols])
    return m


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-side", type=int, default=1400)
    ap.add_argument("--cutout", action="store_true", help="remove the background (person only)")
    ap.add_argument("--feather", type=float, default=0.16, help="edge fade for opaque photos, as a share of the size")
    a = ap.parse_args()

    im = Image.open(a.image)
    cut = False
    if not has_alpha(im) and not a.cutout:
        im = im.convert("RGBA")
        if max(im.size) > a.max_side:
            k = a.max_side / max(im.size)
            im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
        im.putalpha(feather_mask(im.size, a.feather))
        im.save(a.out, optimize=True)
        print(json.dumps({"ok": True, "out": a.out, "width": im.width, "height": im.height, "cutout": False, "feathered": True}))
        return
    if not has_alpha(im):
        tmp = os.path.splitext(a.out)[0] + ".cutout.png"
        r = subprocess.run(["node", HF, "remove-background", a.image, "-o", tmp], capture_output=True, text=True)
        if r.returncode != 0 or not os.path.exists(tmp):
            print(json.dumps({"ok": False, "error": "background removal failed", "detail": (r.stderr or r.stdout)[-400:]}))
            sys.exit(1)
        im = Image.open(tmp)
        cut = True
    im = im.convert("RGBA")
    alpha = im.getchannel("A").point(lambda v: 255 if v > 24 else 0)
    box = alpha.getbbox()
    if not box:
        print(json.dumps({"ok": False, "error": "the image is fully transparent"}))
        sys.exit(1)
    pad = 4
    box = (max(0, box[0] - pad), max(0, box[1] - pad), min(im.width, box[2] + pad), min(im.height, box[3] + pad))
    im = im.crop(box)
    if max(im.size) > a.max_side:
        k = a.max_side / max(im.size)
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    im.save(a.out, optimize=True)
    if cut:
        try:
            os.remove(os.path.splitext(a.out)[0] + ".cutout.png")
        except OSError:
            pass
    print(json.dumps({"ok": True, "out": a.out, "width": im.width, "height": im.height, "cutout": cut}))


if __name__ == "__main__":
    main()
