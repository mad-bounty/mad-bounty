#!/usr/bin/env python3
"""Measured QA for the explainer set — no eyeballing.

Vision QA reported "text unreadable over the photo" three rounds running, with coordinates that
moved every time. This harness instruments the renderer instead of guessing:

  pass A  text is suppressed  -> the plate as it will ship, with no glyphs
  pass B  drawing is suppressed, strings are recorded -> exact bbox and fill of every glyph run

Then it measures bounds, the footer band, pairwise overlap, and contrast between each string's
colour and the BRIGHTEST plate pixel under its own cell (not the average — one bright highlight
arc under one word is what actually breaks readability). Exit code is non-zero on failure, so this
is a gate, not a report.
"""
import os
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import render as R  # noqa: E402

_orig_text = ImageDraw.ImageDraw.text
MODE = {"m": "draw"}
REG = []


def _text(self, xy, s, *a, **kw):
    if MODE["m"] == "record":
        REG.append(dict(xy=xy, s=s, font=kw.get("font"), anchor=kw.get("anchor", "la"), fill=kw.get("fill")))
        return None
    if MODE["m"] == "suppress":
        return None
    return _orig_text(self, xy, s, *a, **kw)


ImageDraw.ImageDraw.text = _text

CASES = [("hook", lambda: R.s_hook(False)),
         ("carousel-1", lambda: R.s_hook(True)),
         ("carousel-2", R.s_problem),
         ("carousel-3", R.s_mechanic),
         ("carousel-4", R.s_states),
         ("carousel-5", R.s_burn),
         ("carousel-6", R.s_agents),
         ("spec-sheet", R.s_spec),
         ("hook-mad", lambda: R.s_hook_mad(False)),
         ("carousel-1-mad", lambda: R.s_hook_mad(True))]

MIN_RATIO = 3.0        # large text; WCAG AA for 18pt+ is 3:1
MIN_RATIO_SMALL = 4.5  # eyebrow, footer, card glosses
SMALL = 56             # px on the 2160 canvas


def ch(c):
    c /= 255.0
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def rel(p):
    return 0.2126 * ch(p[0]) + 0.7152 * ch(p[1]) + 0.0722 * ch(p[2])


def ratio(a, b):
    la, lb = rel(a), rel(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def bbox(rec):
    font = rec["font"]
    x0, y0, x1, y1 = font.getbbox(rec["s"], anchor=rec["anchor"])
    x, y = rec["xy"]
    return (x + x0, y + y0, x + x1, y + y1)


def run(name, fn):
    MODE["m"] = "suppress"
    plate = fn().convert("RGB")
    MODE["m"] = "record"
    REG.clear()
    fn()
    MODE["m"] = "draw"
    items = [(r["s"], bbox(r), r["fill"], r["font"].size) for r in REG
             if isinstance(r["font"], ImageFont.FreeTypeFont)]
    px = plate.load()
    fails, notes = [], []

    for s, bb, fill, size in items:
        x0, y0, x1, y1 = bb
        if x0 < R.M - 8 or x1 > R.W - R.M + 8:
            fails.append(f"margin  {s!r} spans {x0:.0f}..{x1:.0f} (limit {R.M}..{R.W - R.M})")
        if y1 > R.H or y0 < 0:
            fails.append(f"canvas  {s!r} at y {y0:.0f}..{y1:.0f}")
        if y0 < R.FOOT_TOP + 8 and y1 > R.FOOT_TOP - 2:
            fails.append(f"footer  {s!r} crosses the rule at {R.FOOT_TOP}")

    worst = []
    for s, bb, fill, size in items:
        if not fill or len(fill) < 3:
            continue
        x0, y0, x1, y1 = [int(v) for v in bb]
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(R.W, x1), min(R.H, y1)
        if x1 <= x0 or y1 <= y0:
            continue
        bright = (0, 0, 0)
        for x in range(x0, x1, max(1, (x1 - x0) // 80)):
            for y in range(y0, y1, max(1, (y1 - y0) // 24)):
                p = px[x, y]
                if rel(p) > rel(bright):
                    bright = p
        r = ratio(fill[:3], bright)
        need = MIN_RATIO_SMALL if size < SMALL else MIN_RATIO
        worst.append((r, s, bright, need))
        if r < need:
            fails.append(f"contrast {r:.1f}<{need}  {s!r} over {bright}")

    for i in range(len(items)):
        for j in range(i + 1, len(items)):
            a, b = items[i][1], items[j][1]
            ox = min(a[2], b[2]) - max(a[0], b[0])
            oy = min(a[3], b[3]) - max(a[1], b[1])
            if ox > 4 and oy > 4:
                fails.append(f"overlap {items[i][0]!r} x {items[j][0]!r} ({ox:.0f}x{oy:.0f}px)")

    content = [bb[3] for _, bb, _, _ in items if bb[3] < R.FOOT_TOP]
    if content:
        gap = R.END - max(content)
        if gap > 70:
            notes.append(f"dead band above footer: {gap:.0f}px")

    wmin = min(worst, key=lambda w: w[0]) if worst else (0, "-", (0, 0, 0), 0)
    print(f"\n=== {name} ===  strings={len(items)}  worst={wmin[0]:.1f} ({wmin[1]!r})")
    for x in fails:
        print("  FAIL", x)
    for x in notes:
        print("  note", x)
    return not fails


if __name__ == "__main__":
    ok = True
    for n, fn in CASES:
        ok &= run(n, fn)
    print("\nRESULT:", "pass" if ok else "FAIL")
    sys.exit(0 if ok else 1)
