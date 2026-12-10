# Pipeline log — MAD Bounty explainer set, 2026-12-10

Second run of the social-infographic pipeline (first was Mad Table). Everything here is measured.

## What the mechanic actually is

Read from the deployed code and the frozen v2 manual, not from the category. Verified live on Base
mainnet while writing: `nextId()` = 38 on the v2 core, `gmvPaid()` = 0 on FeeRouter, 47 on the v1
core. So the copy describes the mechanism, and nothing on any card claims usage or volume.

Claims on the cards, and where each comes from:

| Card claim | Source |
|---|---|
| Poster locks the reward, worker locks a deposit | `MADBountyCoreV2.post` / `claim` (`_pull(... b.deposit)`) |
| 10% deposit floor, up to 100% of reward | `minDeposit()` = ceil(10%), `p.deposit <= p.reward` |
| $1,000 max reward | `MAX_REWARD` (v2 manual §1) |
| 5% fee, only when a worker is paid | fee locked at post, `_accept` moves `reward - fee + deposit` |
| 24h cooling, then burn | `finalizeReject` requires `now > deadline`; `_reverse` inside it |
| 3 revision rounds | `round < 3` guard in `_revise` |
| Silent verifier pays the worker | `payOnTimeout`, permissionless |
| 0 admin keys / no pause / no upgrade | no owner, no proxy (`VERSION()`, `TERMS()`) |

## Image plates — 0G, $0 to $0.11

Five text-free plates, `plates/runs.jsonl` has model, size, latency, bytes.

| Plate | Model | Size | Latency | Role |
|---|---|---|---|---|
| safe | bytedance/seedream-5.0-flash | 1920×2400 | 14.6 s | hook |
| gap | bytedance/seedream-5.0-flash | 1920×2400 | 18.7 s | the problem |
| rail | bytedance/seedream-5.0-flash | 1920×2400 | 16.1 s | unused — see below |
| burn | bytedance/seedream-5.0-flash | 1920×2400 | 14.3 s | why burn |
| chip | qwen-image-3.0-pro | 1200×1500 | 52.0 s | agent-first |

`rail` was generated for the four-states card and dropped: four identical carriages read as "same
thing repeated", not "four stages", and the dense grid needs a plain plate anyway.

## QA: vision gave up, so I instrumented the renderer

Four vision passes produced coordinates that moved every time and never converged. It flagged
"unreadable text over the photo" three rounds running on a card whose measured worst contrast was
4.7:1. Two of its reports also contradicted each other on the same element.

So `qa.py` replaced eyeballing with measurement. It renders each card twice — once with text
suppressed (the plate as it ships), once with drawing suppressed and every glyph run recorded — then
asserts:

- **bounds** — every string inside the margin, none crossing the footer rule
- **overlap** — no two glyph runs overlap by more than 4px
- **contrast** — each string's colour vs the **brightest** plate pixel under its own cell, not the
  average. Targets 3:1 for ≥56px, 4.5:1 below.
- **dead band** — lowest content block within 70px of the content floor

This found three real failures vision had rated "fine" and one it kept misreporting:

- Headline over the vault's lit edge: **1.1:1**. White text on a 240-luminance highlight.
- `CHECK A PROMISE.` over the pipe flange: 1.2:1.
- Body copy over the same pipe: 2.7:1.

### What actually fixes a specular highlight

A veil cannot. At any opacity that still leaves the photograph legible, a 240-luminance edge sits
behind white type at 1.1:1 — the harness proved it across four veil settings. The fix is
`rolloff()`: compress the plate's highlights into a cap (88–100) with a per-channel scale so the hue
survives. Peak plate luminance under every glyph is now bounded, and the texture survives as
*relative* contrast, which is what the eye reads anyway.

Second lesson: a uniform full-height left gradient fixes contrast and kills the photograph. The veil
is now tracked to the copy band (`band`, `outside=0.42`) with a 170px feather, so the subject stays
legible below the type. Tracked **and** feathered — an unfeathered band showed up as a hard rectangle
edge in the plate.

### Layout: bottom-anchored, not top-anchored

Every card was rebuilt around `stack()`, which justifies blocks into the region between the headline
and the content floor. The residual goes **above** the first block, never into a band under the last
one. Top-anchored stacking was leaving 90–170px of empty frame at the bottom of most cards, which
reads as unfinished rather than minimal.

Other defects the measurement chain caught, each a real bug:

- **`anchor="ls"` on a mono numeral** printed the cap height above the card's top edge. Numbers sat
  straddling their own borders on two cards.
- **A value clipped by 31px** (`10% of reward, minimum` at 68px mono in a 870px cell). Fixed by
  splitting value and qualifier, and the measure is now asserted in the renderer.
- **Pagination dots on the footer text.** Dots sat below the rule and printed through
  "madbounty.org" on every card. They now sit above it.
- **The CTA promised "the mechanic" on slide 1 but slide 2 was the problem.** Now "swipe ·
  60-second explainer".

## Type scale

1080 export shows at ~0.36 in a feed. On the 2160 canvas: eyebrow 42, headline 152–196, body 62,
cards 54–58, gloss 48–52, footer 40. Nothing explanatory below 46. When copy did not fit, words were
cut, not type.

## Cost

Plates: 5 generations, two models, ~115 s of wall clock, **no retries**. Renders are free (local).

## Next

- Run hook vs carousel as separate posts, a few hours apart. Same audience at once teaches nothing.
- The `rail` plate is still on disk if the four-states card ever gets a photographic treatment.
- If the deck is reused for v3, `qa.py` runs unchanged — only the copy and the plates move.
