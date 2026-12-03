#!/usr/bin/env python3
"""RT4 T2 - is the LP leg fundable, and is 30M of a 100M cap enough for 36 epochs?

Re-grades RT1 #3 ("the 60% fee->LP route cannot be funded: the POL bucket produces 7.7c per
fee dollar and the route spends 60c") under the brief's rule that allocations are tunable.
lp_alloc_compare.py already showed variant C (LP 60%, MAD leg from a fixed POL allocation)
runs to an end price of $0.0035 and uses 105.5M MAD. This script answers:
  (a) does the pairing hold up, or does the allocation just dilute the pool?
  (b) how much allocation does each LP share actually need, and what price fits 30M?
  (c) what happens at the cap, with two fallbacks (market-buy the leg / hold the USDC)
  (d) a depth governor: fund the LP only until POL >= k*F, overflow to burn.

Base case = sim_final: fees 500*(1.25^i) capped at epoch 20, organic 0.10*F, beta 0.30,
seed $25k + 2.5M MAD at $0.01, every earner sells immediately.
"""
P0, BETA, EARNED, DEPTH = 0.01, 0.30, 0.80, 5.0
SUPPLY = 100_000_000
FEES = [500 * (1.25 ** min(i, 20)) for i in range(36)]
SLIP = 0.003


def run(lp_share, buy_frac, alloc=None, fallback="buy", gov=None, organic=0.10, fees=FEES,
        verbose=False):
    x, y = 25_000.0, 2_500_000.0
    p_ref = P0
    used = allocated_usdc = extracted = 0.0
    exhaust_epoch = None
    rows = []
    for e, F in enumerate(fees):
        twap = x / y
        p_mint = max(p_ref, twap)
        ramp = min(1.0, x / (DEPTH * F)) if F else 0.0
        tokens = BETA * F * ramp / p_mint
        want = lp_share * F
        lp = want
        overflow = 0.0
        if gov is not None:
            lp = max(0.0, min(want, gov * F - x))
            overflow = want - lp
        # --- LP leg
        if lp:
            buy = lp * buy_frac
            if buy:                                   # market-buy the MAD leg
                d = buy * (1 - SLIP)
                dy = y * d / (x + d)
                x += buy; y -= dy
                x += lp - buy; y += dy                # net: x += lp, y unchanged
                allocated_usdc += lp
            else:                                     # pair from the POL allocation
                price = x / y
                need = lp / price
                avail_usdc = lp
                if alloc is not None and alloc - used < need:
                    if exhaust_epoch is None:
                        exhaust_epoch = e
                    avail_usdc = (alloc - used) * price
                    if fallback == "buy":
                        d = avail_usdc * (1 - SLIP)
                        dy = y * d / (x + d)
                        x += avail_usdc; y -= dy
                        x += lp - avail_usdc; y += dy
                    else:
                        x += lp
                    used = alloc
                    allocated_usdc += lp
                else:
                    need = lp / price
                    used += need
                    x += lp; y += need
                    allocated_usdc += lp
        if overflow:                                  # governor: overflow is a market buy and burn
            b = overflow * (1 - SLIP)
            dy = y * b / (x + b)
            x += overflow; y -= dy                    # MAD bought then destroyed: y down, x up
        # --- organic demand
        o = organic * F
        if o:
            d = o * (1 - SLIP)
            dy = y * d / (x + d)
            x += o; y -= dy
        # --- earners sell everything
        s = tokens * EARNED
        d = s * (1 - SLIP)
        got = x * d / (y + d)
        x -= got; y += s
        extracted += got
        p_ref = max(p_ref, min(twap, 2 * p_ref)) if twap > p_ref else p_ref * (1 - 1 / 12)
        rows.append(dict(e=e, F=F, p_mint=p_mint, ramp=ramp, tokens=tokens, price=x / y,
                         x=x, y=y, realised=got / F if F else 0.0, used=used))
    return dict(price=x / y, x=x, y=y, used=used, locked=allocated_usdc,
                realised=extracted / sum(fees), fees=sum(fees), exhaust=exhaust_epoch, rows=rows)


def hdr(t):
    print("\n" + "=" * 108)
    print(t)
    print("=" * 108)


VARIANTS = [
    ("A40  LP 40%, half market-buys the leg (rev2)", dict(lp_share=0.40, buy_frac=0.50)),
    ("A60  LP 60%, half market-buys the leg", dict(lp_share=0.60, buy_frac=0.50)),
    ("C40  LP 40%, paired from POL allocation", dict(lp_share=0.40, buy_frac=0.0)),
    ("C60  LP 60%, paired from POL allocation", dict(lp_share=0.60, buy_frac=0.0)),
    ("C60/30M  as C60, capped, fallback=market buy", dict(lp_share=0.60, buy_frac=0.0, alloc=30e6)),
    ("C60/30M  as C60, capped, fallback=hold USDC", dict(lp_share=0.60, buy_frac=0.0, alloc=30e6, fallback="hold")),
    ("C60/2.5M as C60, capped at a genesis-sized allocation", dict(lp_share=0.60, buy_frac=0.0, alloc=2.5e6)),
    ("G40  LP 40%, single-sided leg, 5F depth target", dict(lp_share=0.40, buy_frac=1.0, gov=5.0)),
    ("G60  LP 60%, single-sided leg, 5F depth target", dict(lp_share=0.60, buy_frac=1.0, gov=5.0)),
    ("G40/10F same, deeper target", dict(lp_share=0.40, buy_frac=1.0, gov=10.0)),
    ("C60/30M+G60 governor (paired then capped)", dict(lp_share=0.60, buy_frac=0.0, alloc=30e6, gov=5.0)),
]

hdr("T1  LP variants on the base case: what the pairing costs, what it needs, what it does to price")
print(f"  {'variant':<54}{'end price':>10}{'POL $':>10}{'MAD alloc':>12}{'USDC locked':>13}"
      f"{'cash/$fee':>10}{'exhaust':>9}")
out = {}
for name, kw in VARIANTS:
    r = run(**kw)
    out[name] = r
    ex = "-" if r["exhaust"] is None else f"ep {r['exhaust']}"
    print(f"  {name:<54}{r['price']:>10.4f}{r['x']:>10,.0f}{r['used']:>12,.0f}"
          f"{r['locked']:>13,.0f}{r['realised']:>10.1%}{ex:>9}")

hdr("T2  why C dilutes: per-epoch contribution to the pool's MAD reserve (y) and USDC (x), variant C60")
print("  pairing adds BOTH legs at the pool's own ratio, so price is unchanged at the instant, but the")
print("  new MAD stays in y forever. Sells add more y. Only the USDC leg can move the price up.")
print(f"  {'ep':>3}{'fees':>12}{'pair MAD':>14}{'sell MAD':>14}{'dx from LP':>12}{'dy net':>14}{'price':>9}")
r = run(lp_share=0.60, buy_frac=0.0)
prev = None
for row in r["rows"]:
    if row["e"] in (0, 6, 12, 18, 24, 30, 35):
        pair = row["used"] - (prev or 0)
        prev = row["used"]
        print(f"  {row['e']:>3}{row['F']:>12,.0f}{pair:>14,.0f}{row['tokens']*EARNED:>14,.0f}"
              f"{0.6*row['F']:>12,.0f}{row['y']:>14,.0f}{row['price']:>9.4f}")
print(f"  pooled: {r['used']:,.0f} MAD paired against ${r['locked']:,.0f} of fee USDC "
      f"= average pairing price ${r['locked']/r['used']:.4f}")
print(f"  the same USDC in variant A buys MAD on market and holds y flat -> end price "
      f"{out['A40  LP 40%, half market-buys the leg (rev2)']['price']:.4f} vs {r['price']:.4f}.")

hdr("T3  how much allocation does each share need, and what average price makes 30M enough")
print(f"  {'LP share':>9}{'USDC routed 36ep':>18}{'MAD needed @ base-case path':>30}{'MAD needed if p holds at $0.01':>32}")
for share in (0.20, 0.40, 0.60):
    r = run(lp_share=share, buy_frac=0.0)
    print(f"  {share:>8.0%}{r['locked']:>18,.0f}{r['used']:>30,.0f}{r['locked']/P0:>32,.0f}")
print()
for share in (0.20, 0.40, 0.60):
    r = run(lp_share=share, buy_frac=0.0)
    need_usdc = r["locked"]
    print(f"  LP {share:.0%}: ${need_usdc:,.0f} of fees must be paired. 30M MAD covers it iff the average")
    print(f"          pairing price >= ${need_usdc/30e6:.4f}  (breakeven on 30M); at a flat $0.01 it needs "
          f"{need_usdc/P0/1e6:.2f}M MAD")

hdr("T4  fundability: does the USDC side hold up? (RT1 #3's 7.8x shortfall, restated)")
print("  RT1's shortfall was between the 60% LP share and a 10%-of-mint POL bucket. With a dedicated")
print("  allocation the USDC side is fully funded by definition - the allocation is the token side.")
print("  What varies is only how many MAD it takes and whether taking them helps or hurts the price.")
print(f"  {'variant':<54}{'MAD per $1 of LP USDC':>24}{'effect on price':>18}")
for name in ("C40  LP 40%, paired from POL allocation", "C60  LP 60%, paired from POL allocation",
             "A40  LP 40%, half market-buys the leg (rev2)", "A60  LP 60%, half market-buys the leg"):
    r = out[name]
    print(f"  {name:<54}{r['used']/max(r['locked'],1):>24,.3f}"
          f"{('dilutive' if r['used'] else 'supportive'):>18}")

hdr("T4b allocation sizing: does a fixed cap survive the 36 epochs, and what does each cap cost?")
print(f"  {'LP share':>9}{'cap':>8}{'exhausts':>10}{'MAD used':>14}{'end price':>11}{'cash/$fee':>11}")
for share in (0.20, 0.40, 0.60):
    for cap in (15e6, 30e6, 50e6, None):
        r = run(lp_share=share, buy_frac=0.0, alloc=cap)
        lab = "none" if cap is None else f"{cap/1e6:.0f}M"
        ex = "-" if r["exhaust"] is None else f"ep {r['exhaust']}"
        print(f"  {share:>8.0%}{lab:>8}{ex:>10}{r['used']:>14,.0f}{r['price']:>11.4f}{r['realised']:>11.1%}")
print("  a cap does not fail gracefully in economic terms: the moment it binds, the rest of the LP")
print("  share silently becomes a single-sided USDC add, which is the variant that works anyway.")

hdr("T5  the governor: fund depth only to k*F, and route the rest to burn")
print(f"  {'variant':<46}{'end price':>11}{'POL $':>12}{'USDC locked':>13}{'cash/$fee':>11}{'burned $':>12}")
for name in ("G40  LP 40%, single-sided leg, 5F depth target",
             "G60  LP 60%, single-sided leg, 5F depth target",
             "G40/10F same, deeper target",
             "C60/30M+G60 governor (paired then capped)"):
    r = out[name]
    want = sum((0.4 if name.startswith("G40") else 0.6) * f for f in FEES)
    print(f"  {name:<46}{r['price']:>11.4f}{r['x']:>12,.0f}{r['locked']:>13,.0f}"
          f"{r['realised']:>11.1%}{want-r['locked']:>12,.0f}")
print(f"  A40 for reference{'':<28}{out['A40  LP 40%, half market-buys the leg (rev2)']['price']:>11.4f}"
      f"{out['A40  LP 40%, half market-buys the leg (rev2)']['x']:>12,.0f}"
      f"{out['A40  LP 40%, half market-buys the leg (rev2)']['locked']:>13,.0f}"
      f"{out['A40  LP 40%, half market-buys the leg (rev2)']['realised']:>11.1%}")
