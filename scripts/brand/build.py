#!/usr/bin/env python3
"""Builds every Broken brand asset from the mark geometry in mark.py.

    pip install fonttools pillow          # once
    python3 scripts/brand/build.py        # needs node + Playwright's Chromium (see render.cjs)

Writes the master SVGs (docs/brand), the mobile source images (apps/mobile/assets, read by
`expo prebuild`), the iOS asset catalog images, the web icons/manifest/OG image
(apps/web/public) and store artwork (docs/store/assets). Android launcher and splash
resources are generated from apps/mobile/assets by `expo prebuild --platform android`.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
import mark  # noqa: E402

# --- Colours (packages/shared/src/design.ts, "calm" look) ----------------------------------
ACCENT = "#0E7C6B"        # calm light accent: the brand teal
ACCENT_DARK = "#3DB39E"   # calm dark accent
ACCENT_SOFT = "#E1F2EE"   # calm light accentSoft
BG_LIGHT = "#FBFAF7"      # calm light bg
BG_DARK = "#0F1216"       # dark bg
SURFACE_DARK = "#15191E"  # dark surface
INK = "#1F2328"           # calm light text
INK_DARK = "#E8EAED"      # dark text
MUTED = "#5E6369"         # calm light muted
WHITE = "#FFFFFF"

# Tile spec: the mark spans K of the tile's 64-unit grid; rounded tiles use RX of the side.
K = 0.72
RX = 0.225

FONT_DIR = os.path.join(ROOT, "node_modules/@expo-google-fonts/manrope")
FONTS = {w: os.path.join(FONT_DIR, f"{w}/Manrope_{w}.ttf") for w in ("800ExtraBold", "700Bold", "600SemiBold", "500Medium")}
_font_cache = {}


def p(*parts):
    return os.path.join(ROOT, *parts)


def f(v):
    return mark.f(v)


def svg(w, h, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{body}</svg>\n'


def tile(size, bg, fg, k=K, rx=RX, x=0, y=0, chip=None):
    corner = f' rx="{f(size * rx)}"' if rx else ""
    r = f'<rect x="{f(x)}" y="{f(y)}" width="{f(size)}" height="{f(size)}"{corner} fill="{bg}"/>' if bg else ""
    return r + mark.mark_group(fg, chip, box=size, scale=size * k / 64, cx=x + size / 2, cy=y + size / 2)


def text(s, weight, size, x, baseline, fill, tracking=-0.02, kern=None):
    """Outlined text (Manrope). Returns (svg, advance width)."""
    if weight not in _font_cache:
        font = TTFont(FONTS[weight])
        _font_cache[weight] = (font, font.getGlyphSet(), font.getBestCmap(), font["head"].unitsPerEm)
    font, gs, cmap, upm = _font_cache[weight]
    sc = size / upm
    pen = SVGPathPen(gs, ntos=lambda v: f(v))
    cx = x
    kern = kern or {}
    for i, ch in enumerate(s):
        g = cmap[ord(ch)]
        tp = TransformPen(pen, (sc, 0, 0, -sc, cx, baseline))
        gs[g].draw(tp)
        cx += gs[g].width * sc + tracking * size
        if i + 1 < len(s):
            cx += kern.get(ch + s[i + 1], 0) * size
    cx -= tracking * size
    return f'<path d="{pen.getCommands()}" fill="{fill}"/>', cx - x


WORD_KERN = {"Br": -0.005, "ro": 0.0, "ok": -0.005, "ke": -0.01, "en": 0.0}


def wordmark(mark_fill, text_fill, height=128):
    """Mark + "Broken" lockup. Height = the mark's 64-unit box; returns (svg, width, height)."""
    box = height
    m = mark.mark_group(mark_fill, box=box, scale=box / 64)
    fs = box * 0.62
    gap = box * 0.16
    word, ww = text("Broken", "800ExtraBold", fs, box + gap, box / 2 + fs * 0.36, text_fill, kern=WORD_KERN)
    return m + word, box + gap + ww + box * 0.04, box


# --- Rendering ---------------------------------------------------------------------------------
def render(jobs):
    """jobs: list of (svg_text, width, height, out_png)."""
    tmp = tempfile.mkdtemp(prefix="broken-brand-")
    spec = []
    for i, (s, w, h, out) in enumerate(jobs):
        fn = os.path.join(tmp, f"{i}.svg")
        with open(fn, "w") as fh:
            fh.write(s)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        spec.append({"svg": fn, "width": w, "height": h, "out": out})
    jf = os.path.join(tmp, "jobs.json")
    with open(jf, "w") as fh:
        json.dump(spec, fh)
    env = dict(os.environ)
    if "NODE_PATH" not in env:
        env["NODE_PATH"] = subprocess.check_output(["npm", "root", "-g"]).decode().strip()
    subprocess.run(["node", os.path.join(HERE, "render.cjs"), jf], check=True, env=env)
    shutil.rmtree(tmp)


def flatten(path, bg=None):
    """Removes the alpha channel (App Store icons must be opaque)."""
    im = Image.open(path).convert("RGBA")
    base = Image.new("RGBA", im.size, bg or (0, 0, 0, 255))
    base.alpha_composite(im)
    base.convert("RGB").save(path, optimize=True)


def optimise(path):
    im = Image.open(path)
    im.save(path, optimize=True)


def write(rel, content):
    full = p(rel)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as fh:
        fh.write(content)


def main():
    jobs = []
    opaque = []

    # ---- Master SVGs -------------------------------------------------------------------------
    mk = lambda fill: svg(64, 64, mark.mark_group(fill, box=64, scale=1))  # noqa: E731
    write("docs/brand/broken-mark.svg", mk(ACCENT))
    write("docs/brand/broken-mark-dark.svg", mk(ACCENT_DARK))
    write("docs/brand/broken-mark-white.svg", mk(WHITE))
    icon_svg = svg(1024, 1024, tile(1024, ACCENT, WHITE))
    write("docs/brand/broken-icon.svg", icon_svg)
    write("docs/brand/broken-icon-dark.svg", svg(1024, 1024, tile(1024, SURFACE_DARK, ACCENT_DARK)))
    for name, mf, tf in (("broken-wordmark", ACCENT, INK), ("broken-wordmark-dark", ACCENT_DARK, INK_DARK), ("broken-wordmark-white", WHITE, WHITE)):
        body, w, h = wordmark(mf, tf)
        write(f"docs/brand/{name}.svg", svg(round(w), h, body))

    full = lambda size, bg, fg, k=K: svg(size, size, tile(size, bg, fg, k=k, rx=0))  # noqa: E731
    rounded = lambda size, bg, fg, k=K: svg(size, size, tile(size, bg, fg, k=k))  # noqa: E731

    # ---- Mobile sources (apps/mobile/assets; expo prebuild reads these) ------------------------
    A = "apps/mobile/assets"
    jobs.append((full(1024, ACCENT, WHITE), 1024, 1024, p(A, "icon.png")))
    opaque.append(p(A, "icon.png"))
    # iOS 18 dark: transparent background (the system draws it), light accent mark.
    jobs.append((full(1024, None, ACCENT_DARK), 1024, 1024, p(A, "icon-dark.png")))
    # iOS 18 tinted: grayscale, opaque; the system tints by luminance.
    jobs.append((full(1024, "#000000", WHITE), 1024, 1024, p(A, "icon-tinted.png")))
    opaque.append(p(A, "icon-tinted.png"))
    # Android adaptive icon: 108dp canvas, 72dp visible, 66dp safe circle. Keep the mark the same
    # share of the visible icon as on iOS (K of 72/108).
    kfg = K * 72 / 108
    jobs.append((full(1024, None, WHITE, k=kfg), 1024, 1024, p(A, "adaptive-icon.png")))
    jobs.append((full(1024, None, WHITE, k=kfg), 1024, 1024, p(A, "adaptive-icon-monochrome.png")))
    # Splash: the icon tile on the splash background (expo-splash-screen, imageWidth 120).
    jobs.append((rounded(1024, ACCENT, WHITE), 1024, 1024, p(A, "splash-icon.png")))
    jobs.append((rounded(48, ACCENT, WHITE), 48, 48, p(A, "favicon.png")))
    # In-app mark (white; tinted with the look's onAccent colour by src/components/Brand.tsx).
    for s, suf in ((48, ""), (96, "@2x"), (144, "@3x")):
        jobs.append((svg(s, s, mark.mark_group(WHITE, box=s, scale=s / 64)), s, s, p(A, f"brand-mark{suf}.png")))

    # ---- iOS asset catalog (same files `expo prebuild --platform ios` writes) -------------------
    I = "apps/mobile/ios/Huddle/Images.xcassets"
    jobs.append((full(1024, ACCENT, WHITE), 1024, 1024, p(I, "AppIcon.appiconset/App-Icon-1024x1024@1x.png")))
    opaque.append(p(I, "AppIcon.appiconset/App-Icon-1024x1024@1x.png"))
    jobs.append((full(1024, None, ACCENT_DARK), 1024, 1024, p(I, "AppIcon.appiconset/App-Icon-dark-1024x1024@1x.png")))
    jobs.append((full(1024, "#000000", WHITE), 1024, 1024, p(I, "AppIcon.appiconset/App-Icon-tinted-1024x1024@1x.png")))
    opaque.append(p(I, "AppIcon.appiconset/App-Icon-tinted-1024x1024@1x.png"))
    for s, suf in ((120, ""), (240, "@2x"), (360, "@3x")):
        for name in ("image", "dark_image"):  # the same tile in light and dark (backgrounds differ)
            jobs.append((rounded(s, ACCENT, WHITE), s, s, p(I, f"SplashScreenLogo.imageset/{name}{suf}.png")))

    # ---- Web ---------------------------------------------------------------------------------
    W = "apps/web/public"
    write(f"{W}/favicon.svg", svg(64, 64, tile(64, ACCENT, WHITE)).replace(' width="64" height="64"', "", 1))
    for s in (16, 32, 48):
        jobs.append((rounded(s, ACCENT, WHITE), s, s, p(W, f"favicon-{s}.png")))
    jobs.append((full(180, ACCENT, WHITE), 180, 180, p(W, "apple-touch-icon.png")))
    opaque.append(p(W, "apple-touch-icon.png"))
    for s in (192, 512):
        jobs.append((rounded(s, ACCENT, WHITE), s, s, p(W, f"icon-{s}.png")))
        # maskable: full bleed, mark inside the 80% safe circle
        jobs.append((full(s, ACCENT, WHITE, k=0.6), s, s, p(W, f"icon-maskable-{s}.png")))
        opaque.append(p(W, f"icon-maskable-{s}.png"))
    write(f"{W}/site.webmanifest", json.dumps({
        "name": "Broken",
        "short_name": "Broken",
        "description": "Team chat that stays simple.",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": BG_LIGHT,
        "theme_color": "#F3F1EC",  # matches the pages' theme-color (calm nav)
        "icons": [
            {"src": "/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
            {"src": "/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
            {"src": "/icon-maskable-192.png", "sizes": "192x192", "type": "image/png", "purpose": "maskable"},
            {"src": "/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"},
        ],
    }, indent=2) + "\n")

    # Open Graph image (1200x630)
    og = [f'<rect width="1200" height="630" fill="{BG_LIGHT}"/>']
    # oversized, soft mark bleeding off the right edge
    og.append(mark.mark_group(ACCENT_SOFT, box=640, scale=640 * 1.18 / 64, cx=1010, cy=330))
    og.append(tile(104, ACCENT, WHITE, x=96, y=112))
    w_, _ = text("Broken", "800ExtraBold", 64, 96 + 104 + 26, 112 + 52 + 64 * 0.36, INK, kern=WORD_KERN)
    og.append(w_)
    og.append(text("Team chat that", "800ExtraBold", 76, 92, 362, INK, tracking=-0.03)[0])
    og.append(text("stays simple.", "800ExtraBold", 76, 92, 448, INK, tracking=-0.03)[0])
    og.append(text("Channels, DMs, huddles and a Today inbox.", "500Medium", 28, 96, 512, MUTED, tracking=-0.005)[0])
    og.append(text("broken.team", "700Bold", 26, 96, 560, ACCENT, tracking=0)[0])
    og_svg = svg(1200, 630, "".join(og))
    jobs.append((og_svg, 1200, 630, p(W, "og-image.png")))
    opaque.append(p(W, "og-image.png"))
    jobs.append((og_svg, 1200, 630, p("docs/brand/broken-og.png")))
    opaque.append(p("docs/brand/broken-og.png"))

    # ---- Store artwork -----------------------------------------------------------------------
    S = "docs/store/assets"
    jobs.append((full(512, ACCENT, WHITE), 512, 512, p(S, "play-icon-512.png")))
    opaque.append(p(S, "play-icon-512.png"))
    jobs.append((full(1024, ACCENT, WHITE), 1024, 1024, p(S, "app-store-icon-1024.png")))
    opaque.append(p(S, "app-store-icon-1024.png"))
    fg = [f'<rect width="1024" height="500" fill="{ACCENT}"/>']
    fg.append(f'<g opacity="0.09">{mark.mark_group(WHITE, box=500, scale=500 * 1.25 / 64, cx=850, cy=250)}</g>')
    body, ww, hh = wordmark(WHITE, WHITE, height=132)
    fg.append(f'<g transform="translate(96 150)">{body}</g>')
    fg.append(text("Team chat that stays simple.", "600SemiBold", 40, 100, 360, "#E1F2EE", tracking=-0.01)[0])
    jobs.append((svg(1024, 500, "".join(fg)), 1024, 500, p(S, "play-feature-graphic-1024x500.png")))
    opaque.append(p(S, "play-feature-graphic-1024x500.png"))

    render(jobs)
    for o in opaque:
        flatten(o)
    for s, _, _, out in jobs:
        if out not in opaque:
            optimise(out)

    # favicon.ico (16/32/48) from the rendered PNGs
    imgs = [Image.open(p(W, f"favicon-{s}.png")).convert("RGBA") for s in (16, 32, 48)]
    imgs[-1].save(p(W, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)], append_images=imgs[:-1])
    os.remove(p(W, "favicon-16.png"))
    print(f"brand: wrote {len(jobs)} images")


if __name__ == "__main__":
    main()
