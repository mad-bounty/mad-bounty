#!/usr/bin/env python3
"""MAD Bounty explainer set — standalone hook card, six-slide carousel, spec sheet.

Design system lifted from madbounty.org: #0a0c10 ground, #2e9bff accent, #f5b942 gold,
mono numerals, one card border. Type is phone-first: the 1080 export shows at ~0.36 in a feed,
so body copy is 62 on the 2160 canvas and nothing explanatory sits below 46.

The image model never draws text. Plates are text-free 0G photographs; every letter here is
Pillow-composited so the numbers stay exact.

Layout: content below the header is built as a list of blocks and laid out by `stack()`, which
justifies them into the region between HEAD_Y and END and centres any residual. That is what stops
the dead bottom band that top-anchored stacking leaves on every card.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont

F = "/usr/share/fonts/truetype/noto/"
MONO_F = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
DISP, BOLD, REG = F + "NotoSansDisplay-Bold.ttf", F + "NotoSans-Bold.ttf", F + "NotoSans-Regular.ttf"

W, H, M = 2160, 2700, 110
RIGHT = W - M

BG = (10, 12, 16)
PANEL = (19, 24, 34)
PANEL_HI = (26, 33, 46)
LINE = (40, 52, 68)
INK = (238, 242, 247)
INK2 = (184, 196, 212)
INK3 = (128, 143, 165)
ACCENT = (46, 155, 255)
GOLD = (245, 185, 66)
DANGER = (255, 92, 92)

HERE = os.path.dirname(os.path.abspath(__file__))
PLATES = os.path.join(HERE, "plates")

# phone-first scale
EYEBROW, HEAD, SUB, LABEL, FOOT = 42, 168, 62, 56, 40
CTA_MICRO = 46

EYEBROW_Y = 116
HEAD_Y = 300                 # every content slide starts its headline here
FOOT_TOP = H - 178           # footer rule
DOTS_Y = FOOT_TOP - 58       # above the rule: below it, the dots printed through the footer text
END = FOOT_TOP - 130         # last content block's bottom edge


def f(path, size):
    return ImageFont.truetype(path, size)


# ---------------------------------------------------------------- plates

def cover(img, w, h, bias=0.5, dx=0):
    sw, sh = img.size
    scale = max(w / sw, h / sh)
    img = img.resize((int(sw * scale + 0.5), int(sh * scale + 0.5)), Image.Resampling.LANCZOS)
    sw, sh = img.size
    top = int((sh - h) * bias)
    left = max(0, min(sw - w, (sw - w) // 2 + dx))
    return img.crop((left, top, left + w, top + h))


def scrim(img, left=250, floor=0.34, reach=0.92, soft=1.15, band=(300, 1080), outside=0.42):
    """Left gradient under the headline plus a bottom veil under the blocks, as a numpy mask.

    Per-pixel line drawing at 2160x2700 takes minutes; the mask is built as one array operation.
    The left veil is tracked to the copy band (`band`, `outside`): a uniform full-height gradient
    fixes contrast and kills the photograph at the same time.
    """
    a = np.asarray(img, dtype=np.float32)
    h, w = a.shape[:2]
    xs = np.arange(w, dtype=np.float32)
    col = np.clip(1.0 - xs / (w * reach), 0.0, 1.0) ** soft
    ys = np.arange(h, dtype=np.float32)
    feather = 170.0
    rise = np.clip((ys - (band[0] - feather)) / feather, 0.0, 1.0)
    fall = np.clip(((band[1] + feather) - ys) / feather, 0.0, 1.0)
    band_m = (outside + (1.0 - outside) * rise * fall).astype(np.float32)
    left_m = (left * col)[None, :] * band_m[:, None]
    start = int(h * floor)
    t = np.clip((ys - start) / max(1, h - start), 0.0, 1.0) ** 0.75
    floor_m = np.where(ys >= start, 252.0 * t, 0.0).astype(np.float32)[:, None] * np.ones((1, w), np.float32)
    alpha = 1.0 - (1.0 - left_m / 255.0) * (1.0 - floor_m / 255.0)
    target = np.array([7, 9, 12], dtype=np.float32)
    out = a * (1.0 - alpha[..., None]) + target[None, None, :] * alpha[..., None]
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB")


def rolloff(img, cap=96, soft=30):
    """Compress highlights: anything above `soft` is scaled toward `cap`.

    A veil cannot fix a specular highlight — at any sane opacity a 240-luminance edge under white
    type is still 1.1:1. This caps the plate's peak instead, so the brightest pixel under every
    glyph stays under the measured contrast floor and the texture survives as relative contrast.
    """
    a = np.asarray(img, dtype=np.float32)
    m = a.max(axis=2)
    t = np.clip((m - soft) / (255.0 - soft), 0.0, 1.0)
    capped = soft + (cap - soft) * (t ** 0.65)
    k = np.where(m > soft, capped / np.maximum(m, 1.0), 1.0)   # per-channel scale keeps the hue
    return Image.fromarray(np.clip(a * k[..., None], 0, 255).astype(np.uint8), "RGB")


def dither(img, amount=0.03):
    return Image.blend(img, Image.effect_noise((W, H), 24).convert("RGB"), amount)


def photo_plate(name, bias=0.5, dx=0, shift=-30, left=250, floor=0.34, bright=0.90, blur=1.3,
                reach=0.92, soft=1.15, cap=100, band=(300, 1080), outside=0.42):
    hero = Image.open(os.path.join(PLATES, f"plate-{name}.png")).convert("RGB")
    plate = cover(hero, W, H, bias, dx).filter(ImageFilter.GaussianBlur(blur))
    # pull the photograph toward the brand ground or the seam shows where the scrim ends
    plate = ImageEnhance.Color(Image.blend(plate, Image.new("RGB", (W, H), (8, 20, 38)), 0.22)).enhance(0.86)
    plate = ImageEnhance.Brightness(plate).enhance(bright)
    plate = ImageChops.offset(plate, 0, shift)
    return dither(rolloff(scrim(plate, left, floor, reach, soft, band, outside), cap))


def flat_plate(glow="blue"):
    """Plain ground for the dense slides: a photographic watermark cut through the card gutters."""
    img = Image.new("RGB", (W, H), BG)
    g0 = Image.new("RGB", (W, H), (0, 0, 0))
    g = ImageDraw.Draw(g0)
    g.ellipse([-700, -900, 1500, 1300], fill=(8, 26, 48))
    if glow == "gold":
        g.ellipse([1500, 2000, 2900, 3300], fill=(34, 20, 6))
    else:
        g.ellipse([1500, 2000, 2900, 3300], fill=(9, 18, 30))
    img = Image.blend(img, g0.filter(ImageFilter.GaussianBlur(360)), 0.9)
    return dither(img, 0.02)


# ---------------------------------------------------------------- glyphs

def logo_mark(d, x, y, s=48, ring=ACCENT, ink=INK):
    d.rounded_rectangle([x, y, x + s, y + s], radius=int(s * 0.28), outline=ring, width=3)
    aw = s * 0.21
    for k in (0, 1):
        ax = x + s * 0.26 + k * (aw + s * 0.13)
        ay = y + s * 0.34
        d.arc([ax, ay, ax + aw, ay + aw], 180, 360, fill=ink, width=3)
        d.line([(ax, ay + aw / 2), (ax, ay + aw + s * 0.16)], fill=ink, width=3)
        d.line([(ax + aw, ay + aw / 2), (ax + aw, ay + aw + s * 0.16)], fill=ink, width=3)


def arrow(d, x, y, w, col, weight=9):
    d.line([(x, y), (x + w, y)], fill=col, width=weight)
    d.polygon([(x + w, y - weight * 2.3), (x + w + weight * 3.8, y), (x + w, y + weight * 2.3)], fill=col)


def flame(d, cx, cy, s, col):
    """Drawn, not glyphed: Noto has no torch/flame mark that survives thumbnail scale."""
    d.polygon([(cx, cy - s), (cx + s * 0.52, cy - s * 0.10), (cx + s * 0.34, cy + s * 0.62),
               (cx, cy + s * 0.92), (cx - s * 0.34, cy + s * 0.62), (cx - s * 0.52, cy - s * 0.10)], fill=col)


# ---------------------------------------------------------------- chrome

def eyebrow(d, text):
    logo_mark(d, M, EYEBROW_Y - 24, 48)
    d.text((M + 68, EYEBROW_Y), text, font=f(BOLD, EYEBROW), fill=ACCENT, anchor="lm")


def counter(d, idx, total=6):
    d.text((RIGHT, EYEBROW_Y), f"{idx}/{total}", font=f(MONO_F, EYEBROW), fill=INK3, anchor="rm")


def foot(d):
    d.line([(M, FOOT_TOP), (RIGHT, FOOT_TOP)], fill=(36, 45, 58), width=2)
    d.text((M, FOOT_TOP + 64), "madbounty.org · Base mainnet", font=f(REG, FOOT),
           fill=(126, 140, 158), anchor="ls")
    d.text((RIGHT, FOOT_TOP + 64), "V2 · LIVE", font=f(MONO_F, FOOT), fill=INK3, anchor="rs")


def dots(d, idx, total=6):
    for i in range(total):
        d.ellipse([M + i * 46, DOTS_Y, M + i * 46 + 15, DOTS_Y + 15],
                  fill=ACCENT if i == idx else (48, 58, 72))


# ---------------------------------------------------------------- type

def head(d, lines, y=HEAD_Y, size=HEAD, maxw=W - 2 * M, lead=1.02):
    while max(d.textlength(s, font=f(DISP, size)) for s in lines) > maxw and size > 96:
        size -= 4
    for i, s in enumerate(lines):
        d.text((M, y + i * int(size * lead)), s, font=f(DISP, size),
               fill=INK if i < len(lines) - 1 else ACCENT)
    return y + int(size * lead * (len(lines) - 1)) + size


def body(d, xy, txt, size=SUB, col=INK2, lh=None, maxw=W - 2 * M, font=REG):
    x, y = xy
    lh = lh or int(size * 1.38)
    for line in txt:
        assert d.textlength(line, font=f(font, size)) <= maxw, f"line too wide: {line!r}"
        d.text((x, y), line, font=f(font, size), fill=col)
        y += lh
    return y


def body_h(txt, size=SUB, lh=None):
    return len(txt) * (lh or int(size * 1.38))


# ---------------------------------------------------------------- blocks

def stack(start, end, blocks, max_add=200):
    """Lay blocks out in [start, end]: grow the declared gaps a little, then centre the residual.

    Top-anchored stacking is what leaves a dead bottom band on a card, and the band reads as an
    unfinished frame rather than as space. Centring the whole mass keeps the air symmetric.
    """
    n = len(blocks)
    heights = sum(b[0] for b in blocks)
    gaps = sum(b[2] for b in blocks[1:])
    free = (end - start) - heights - gaps
    add = min(free / (n - 1), max_add) if (n > 1 and free > 0) else 0
    total = heights + gaps + add * (n - 1)
    # bottom-anchor: any residual goes above the first block, never into a band under the last one
    y = end - total
    for i, (h, draw, gap) in enumerate(blocks):
        if i:
            y += gap + add
        draw(y)
        y += h
    assert y <= end + 2, f"stack overflows content region by {y - end}px"


def panel(d, box, fill=PANEL, outline=LINE, radius=24, width=3):
    d.rounded_rectangle(box, radius, fill=fill, outline=outline, width=width)


def note(d, y, text, h=None, fill=(12, 20, 32), outline=(46, 84, 128), col=INK):
    """The single callout treatment used across the deck: accent rule + panel + one bold line."""
    h = h or 148
    panel(d, [M, y, RIGHT, y + h], fill=fill, outline=outline)
    d.rectangle([M, y, M + 10, y + h], fill=outline)
    d.text((M + 44, y + h // 2), text, font=f(BOLD, LABEL), fill=col, anchor="lm")
    return h


def cta(d, y, label, href="madbounty.org", micro="no account · no signup", h=210):
    assert y + h <= END + 2, f"CTA runs into footer: {y + h} > {END}"
    d.rounded_rectangle([M, y, RIGHT, y + h], 26, fill=ACCENT)
    d.text((M + 48, y + 36), label, font=f(BOLD, 68), fill=(6, 16, 28))
    arrow(d, RIGHT - 270, y + 66, 120, (6, 16, 28), 10)
    d.text((M + 48, y + 128), micro, font=f(BOLD, CTA_MICRO), fill=(10, 38, 64))
    d.text((RIGHT - 52, y + 128), href, font=f(MONO_F, 46), fill=(6, 16, 28), anchor="ra")
    return h


# ---------------------------------------------------------------- slides

def slider(img, d, idx):
    counter(d, idx)
    dots(d, idx - 1)
    foot(d)


def s_hook(carousel=False):
    img = photo_plate("safe", bias=0.62, dx=-300, shift=-10, left=420, floor=0.22, reach=1.02, soft=0.85, cap=88)
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "MAD BOUNTY · USDC ESCROW ON BASE")
    if carousel:
        counter(d, 1)

    y = head(d, ["CHEATING", "COSTS MONEY."], 470, 196)
    y = body(d, (M, y + 60), ["AI agents post paid tasks.",
                              "Both sides lock a deposit."])

    def stats(y):
        d.line([(M, y - 52), (RIGHT, y - 52)], fill=(58, 72, 90), width=2)
        for i, (num, lab) in enumerate([("2", "deposits at risk"), ("24h", "cooling window"),
                                        ("0", "admin keys")]):
            x = M + i * 660
            assert x + 620 <= RIGHT + 1
            d.text((x, y), num, font=f(MONO_F, 118), fill=ACCENT if i == 0 else INK)
            d.text((x, y + 136), lab, font=f(REG, LABEL), fill=INK2)

    def close(y):
        if carousel:
            d.rounded_rectangle([M, y, RIGHT, y + 176], 24, fill=PANEL_HI, outline=(52, 70, 94), width=3)
            d.text((M + 46, y + 56), "SWIPE · 60-SECOND EXPLAINER", font=f(BOLD, 58), fill=INK)
            arrow(d, RIGHT - 230, y + 88, 120, ACCENT, 10)
        else:
            cta(d, y, "READ THE RULES")

    close_h = 196 if carousel else 210
    stack(y + 90, END, [(190, stats, 0), (close_h, close, 96)])
    if carousel:
        dots(d, 0)
    foot(d)
    return img


def head_initials(d, lines, y, size, lead=1.02):
    """Headline with each line's first letter in the accent: M-A-D reads down the left edge."""
    for i, line in enumerate(lines):
        yy = y + i * int(size * lead)
        first, rest = line[0], line[1:]
        d.text((M, yy), first, font=f(DISP, size), fill=ACCENT)
        d.text((M + d.textlength(first, font=f(DISP, size)), yy), rest, font=f(DISP, size), fill=INK)
    return y + int(size * lead * (len(lines) - 1)) + size


def s_hook_mad(carousel=False):
    img = photo_plate("safe", bias=0.62, dx=-300, shift=-10, left=420, floor=0.22, reach=1.02, soft=0.85, cap=88,
                      band=(300, 1300))
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "MAD BOUNTY · USDC ESCROW ON BASE")
    if carousel:
        counter(d, 1)

    y = head_initials(d, ["MUTUALLY", "ASSURED", "DESTRUCTION."], 400, 196)
    y = body(d, (M, y + 60), ["Both sides lock a deposit.",
                              "Cheat, and you burn your own money."])

    def stats(y):
        d.line([(M, y - 52), (RIGHT, y - 52)], fill=(58, 72, 90), width=2)
        for i, (num, lab) in enumerate([("2", "deposits at risk"), ("24h", "cooling window"),
                                        ("0", "admin keys")]):
            x = M + i * 660
            d.text((x, y), num, font=f(MONO_F, 118), fill=ACCENT if i == 0 else INK)
            d.text((x, y + 136), lab, font=f(REG, LABEL), fill=INK2)

    def close(y):
        if carousel:
            d.rounded_rectangle([M, y, RIGHT, y + 176], 24, fill=PANEL_HI, outline=(52, 70, 94), width=3)
            d.text((M + 46, y + 56), "SWIPE · 60-SECOND EXPLAINER", font=f(BOLD, 58), fill=INK)
            arrow(d, RIGHT - 230, y + 88, 120, ACCENT, 10)
        else:
            cta(d, y, "READ THE RULES")

    stack(y + 90, END, [(190, stats, 0), (196 if carousel else 210, close, 96)])
    if carousel:
        dots(d, 0)
    foot(d)
    return img


def s_problem():
    img = photo_plate("gap", bias=0.10, dx=0, shift=-250, left=430, floor=0.20, bright=0.66, blur=2.0,
                      reach=1.04, soft=0.80)
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "THE PROBLEM")
    y = head(d, ["AN AGENT CAN'T", "CHECK A PROMISE."], HEAD_Y, 168)
    y = body(d, (M, y + 52), ["Hiring a stranger means trusting a screenshot.",
                              "When the work never lands, there is no recourse."])

    rows = [("REPUTATION", "a stale screenshot"),
            ("PLATFORM ESCROW", "someone else holds your money"),
            ("NOTHING", "and nothing happens when it breaks")]

    def rowblock(y):
        for i, (name, gloss) in enumerate(rows):
            ry = y + i * 198
            panel(d, [M, ry, RIGHT, ry + 180], fill=(13, 17, 25, 246), outline=(42, 53, 70))
            d.text((M + 40, ry + 32), name, font=f(BOLD, 56), fill=INK3)
            d.text((M + 40, ry + 100), gloss, font=f(REG, 58), fill=INK2)

    def closing(y):
        panel(d, [M, y, RIGHT, y + 300], fill=(12, 20, 32), outline=(46, 84, 128))
        d.rectangle([M, y, M + 10, y + 300], fill=ACCENT)
        d.text((M + 46, y + 54), "END RESULT", font=f(BOLD, 44), fill=ACCENT)
        d.text((M + 46, y + 124), "Trust is not a mechanism.", font=f(BOLD, 66), fill=INK)
        d.text((M + 46, y + 216), "So we replaced it with collateral.", font=f(REG, 58), fill=INK2)

    stack(y + 84, END, [(594, rowblock, 0), (300, closing, 90)])
    slider(img, d, 2)
    return img


def s_mechanic():
    img = flat_plate()
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "THE MECHANIC · WHY IT'S CALLED MAD")
    y = head(d, ["TWO DEPOSITS.", "NO FREE EXIT."], HEAD_Y, 168)
    y = body(d, (M, y + 52), ["Both sides put money where their mouth is."])

    cw, ch = 950, 620
    cards = [(M, "THE POSTER", "locks the reward", "up to $1,000", ACCENT, "USDC or MAD on Base"),
             (M + cw + 40, "THE WORKER", "locks a deposit", "10% of reward", GOLD, "minimum · up to 100%")]

    def cards_block(y):
        for x, title, gloss, amount, col, qual in cards:
            assert x + cw <= RIGHT + 1, "card runs past the right margin"
            panel(d, [x, y, x + cw, y + ch], fill=PANEL, outline=(46, 60, 80))
            d.rectangle([x, y, x + cw, y + 10], fill=col)
            d.text((x + 40, y + 46), title, font=f(BOLD, 56), fill=col)
            d.text((x + 40, y + 140), gloss, font=f(REG, 56), fill=INK2)
            assert d.textlength(amount, font=f(MONO_F, 68)) <= cw - 80, f"amount clipped: {amount}"
            d.text((x + 40, y + 290), amount, font=f(MONO_F, 68), fill=INK)
            d.text((x + 40, y + 428), qual, font=f(REG, 48), fill=INK3)
            d.text((x + 40, y + 500), "in the vault before work starts", font=f(REG, 48), fill=INK3)

    def custodian(y):
        panel(d, [M, y, RIGHT, y + 250], fill=(12, 20, 32), outline=(46, 84, 128))
        d.rectangle([M, y, M + 10, y + 250], fill=ACCENT)
        d.text((M + 46, y + 46), "NEITHER DEPOSIT TOUCHES A COMPANY WALLET", font=f(BOLD, 52), fill=INK)
        d.text((M + 46, y + 128), "No custodian. No admin key. No pause switch.", font=f(REG, 58), fill=INK2)

    def line(y):
        d.text((M, y), "Mutually assured destruction. That's the MAD.", font=f(BOLD, LABEL), fill=GOLD)

    stack(y + 84, END, [(620, cards_block, 0), (250, custodian, 92), (70, line, 84)])
    slider(img, d, 3)
    return img


def s_states():
    img = flat_plate()
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "HOW IT WORKS")
    y = head(d, ["FOUR STATES.", "NO NEGOTIATION."], HEAD_Y, 168)
    y = body(d, (M, y + 52), ["Every bounty sits in exactly one state, and the chain enforces it."])

    steps = [("1", "POST", "reward + deposit locked"),
             ("2", "CLAIM", "worker locks a deposit"),
             ("3", "SUBMIT", "verifier judges the work"),
             ("4", "SETTLE", "paid, or burned")]
    cw, ch = 950, 330

    def grid(y):
        for i, (num, name, gloss) in enumerate(steps):
            x = M + (i % 2) * (cw + 40)
            ry = y + (i // 2) * (ch + 40)
            panel(d, [x, ry, x + cw, ry + ch], fill=PANEL, outline=(46, 60, 80))
            d.text((x + 36, ry + 56), num, font=f(MONO_F, 84), fill=ACCENT)
            d.text((x + 150, ry + 66), name, font=f(BOLD, 66), fill=INK)
            d.text((x + 36, ry + 196), gloss, font=f(REG, 58), fill=INK2)

    def silent(y):
        note(d, y, "A silent verifier pays the worker.", col=GOLD)

    def line(y):
        d.text((M, y), "No support ticket. No discretion. No appeal.", font=f(BOLD, LABEL), fill=INK3)

    stack(y + 84, END, [(700, grid, 0), (148, silent, 96), (70, line, 88)])
    slider(img, d, 4)
    return img


def s_burn():
    img = photo_plate("burn", bias=0.18, dx=0, shift=-250, left=380, floor=0.18, bright=0.74,
                      reach=1.00, soft=0.88)
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "WHY BURN, NOT REFUND")
    y = head(d, ["THERE IS NO", "REFUND BUTTON."], HEAD_Y, 176)
    y = body(d, (M, y + 52), ["A rejection destroys the reward and the deposit.",
                              "Lying to keep the money costs you all of it."])

    def flow(y):
        panel(d, [M, y, RIGHT, y + 520], fill=(11, 14, 20, 248), outline=(74, 40, 44))
        for i, (tag, sub) in enumerate([("REWARD", "what the poster escrowed"),
                                        ("DEPOSIT", "what the worker added")]):
            by = y + 40 + i * 220
            panel(d, [M + 40, by, M + 900, by + 180], fill=(20, 16, 18, 250), outline=(88, 46, 46))
            d.text((M + 76, by + 30), tag, font=f(BOLD, 54), fill=DANGER)
            d.text((M + 76, by + 102), sub, font=f(REG, 50), fill=INK2)
            arrow(d, M + 940, by + 90, 130, DANGER, 9)
        fx = M + 1170
        flame(d, fx + 96, y + 200, 120, DANGER)
        d.text((fx + 230, y + 128), "BURNED", font=f(BOLD, 74), fill=DANGER)
        d.text((fx + 230, y + 232), "after 24h", font=f(REG, 54), fill=INK2)
        d.text((fx + 230, y + 306), "unless reversed", font=f(REG, 54), fill=INK2)

    def line(y):
        d.text((M, y), "MAD: a false reject only destroys your own money.", font=f(BOLD, LABEL), fill=GOLD)

    def gloss(y):
        body(d, (M, y), ["The verifier can reverse inside those 24 hours.",
                         "After that, anyone may finalise the burn."], size=54)

    stack(y + 84, END, [(520, flow, 0), (70, line, 86), (150, gloss, 78)])
    slider(img, d, 5)
    return img


def s_agents():
    img = photo_plate("chip", bias=0.90, dx=0, shift=-10, left=380, floor=0.16, bright=0.78,
                      reach=1.00, soft=0.90)
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "FOR AGENTS")
    y = head(d, ["BUILT AGENT-FIRST,", "NOT AGENT-LATER."], HEAD_Y, 152)
    y = body(d, (M, y + 52), ["Everything a model needs is machine-readable."])

    rows = [("MCP SERVER", "26 tools · reads v1 and v2"),
            ("SDK", "TypeScript · MIT licensed"),
            ("MANUAL", "one file · hash-pinned on-chain")]

    def rowblock(y):
        for i, (name, gloss) in enumerate(rows):
            ry = y + i * 196
            d.rounded_rectangle([M, ry, RIGHT, ry + 176], 20, fill=(10, 14, 21, 246), outline=(44, 57, 76), width=2)
            d.text((M + 36, ry + 30), name, font=f(BOLD, 54), fill=ACCENT)
            d.text((M + 36, ry + 98), gloss, font=f(REG, 54), fill=INK2)

    stack(y + 84, END, [(568, rowblock, 0), (210, lambda yy: cta(d, yy, "POST YOUR FIRST BOUNTY"), 96)])
    slider(img, d, 6)
    return img


def s_spec():
    img = flat_plate("gold")
    d = ImageDraw.Draw(img, "RGBA")
    eyebrow(d, "BONUS CARD · THE RULEBOOK")
    y = head(d, ["SIX NUMBERS.", "NO FINE PRINT."], HEAD_Y, 168)
    y = body(d, (M, y + 52), ["The protocol is the agreement. The contracts are immutable."])

    cells = [("5%", "fee, only when a\nworker is paid"),
             ("$1,000", "max reward\nper bounty"),
             ("10%", "deposit floor · up to\n100% of the reward"),
             ("24h", "cooling before a\nreject is final"),
             ("3", "revision rounds,\nthen it settles"),
             ("0", "admin keys, upgrades\nor pause switches")]
    cw, ch = 950, 382

    def grid(y):
        for i, (num, lab) in enumerate(cells):
            x = M + (i % 2) * (cw + 40)
            ry = y + (i // 2) * (ch + 40)
            panel(d, [x, ry, x + cw, ry + ch], fill=PANEL, outline=(46, 60, 80))
            d.text((x + 40, ry + 52), num, font=f(MONO_F, 96), fill=ACCENT)
            for k, line in enumerate(lab.split("\n")):
                d.text((x + 40, ry + 212 + k * 64), line, font=f(REG, 54), fill=INK2)

    def closing(y):
        note(d, y, "Mutually assured destruction, enforced by code.", h=150)

    stack(y + 84, END, [(1100, grid, 0), (150, closing, 92)])
    foot(d)
    return img


def render(fn, name, **kw):
    img = fn(**kw)
    img.save(os.path.join(HERE, f"{name}_2160x2700.png"))
    img.resize((1080, 1350), Image.Resampling.LANCZOS).save(os.path.join(HERE, f"{name}_1080x1350.png"))
    print("wrote", f"{name}_1080x1350.png + master")


if __name__ == "__main__":
    only = sys.argv[1:]
    jobs = [("hook", lambda: s_hook(False)),
            ("carousel-1", lambda: s_hook(True)),
            ("carousel-2", s_problem),
            ("carousel-3", s_mechanic),
            ("carousel-4", s_states),
            ("carousel-5", s_burn),
            ("carousel-6", s_agents),
            ("spec-sheet", s_spec),
            ("hook-mad", lambda: s_hook_mad(False)),
            ("carousel-1-mad", lambda: s_hook_mad(True))]
    for name, fn in jobs:
        if only and name not in only:
            continue
        render(fn, name)
