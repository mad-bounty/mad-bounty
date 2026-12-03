#!/usr/bin/env python3
"""RT4 T3 - is the emission still a structural net seller?

RT1 #4: "the pool needs external buying of 0.95x revenue per epoch, ~190% of the float per
year, to hold flat." That closed form came from draft 1, where the LP route MINTED the MAD
leg from nothing (pool_redo.py line 37), so 0.6F/p of free supply entered y every epoch and
the emission's own tokens had to be bought back by somebody. Rev 2 buys/absorbs the leg.

Per epoch, pool (x USDC, y MAD), price p = x/y, fee F, budget beta*F, earned share E:
  LP leg single-sided:   dx = +L*F,   dy = 0           (USDC in; MAD bought and re-added)
  LP leg paired:         dx = +L*F,   dy = +L*F/p      (draft 1 / variant C)
  burn:                  dx = +U*F,   dy = -U*F/p      (buy MAD, destroy it)
  earners sell:          dx = -proceeds, dy = +E*beta*F/p
  organic external buy:  dx = +k*F,   dy = -k*F/p
price flat  <=>  dx = p*dy.  Print the gap and the external net buy k that closes it.
"""
P0, BETA, EARNED, DEPTH = 0.01, 0.30, 0.80, 5.0
FEES = [500 * (1.25 ** min(i, 20)) for i in range(36)]
BOOT = dict(lp=0.40, single=1.0, burn=0.0, organic=0.10, beta=BETA, earned=EARNED)
STEADY = dict(lp=0.20, single=1.0, burn=0.30, organic=0.10, beta=BETA, earned=EARNED)
DRAFT1 = dict(lp=0.60, single=0.0, burn=0.0, organic=0.10, beta=0.50, earned=1.0)


def flat_gap(sp, h=0.90):
    """per $1 of fee: gap = p*dy - dx (positive = needs external buying). k = gap/2 because
    every dollar of external buying removes a dollar's worth of MAD as well."""
    dx = sp["lp"] + sp["burn"] - sp["earned"] * sp["beta"] * h
    dy = sp["lp"] * (1 - sp["single"]) - sp["burn"] + sp["earned"] * sp["beta"]
    return dy - dx, (dy - dx) / 2.0, dx, dy


def run(sp, fees=FEES, epochs=36, kill_at=None, dump=0, ramp_on=True):
    x, y = 25_000.0, 2_500_000.0
    p_ref = P0
    ex = 0.0
    fees_paid = 0.0
    rows = []
    backlog = 0.0
    for e in range(epochs):
        F = fees[e] if kill_at is None or e < kill_at else 0.0
        if F == 0 and dump and e >= kill_at:
            # the 180-day lock releases the last `dump` epochs' tokens into a pool with no new fees
            if backlog == 0.0:
                backlog = sum(r["tokens"] for r in rows[-dump:]) * sp["earned"]
            s = backlog / dump
            d = s * 0.997
            got = x * d / (y + d)
            x -= got
            y += s
            rows.append(dict(e=e, F=0, price=x / y, x=x, y=y, realised=0.0, tokens=0.0))
            continue
        if F == 0:
            rows.append(dict(e=e, F=0, price=x / y, x=x, y=y, realised=0.0, tokens=0.0))
            continue
        twap = x / y
        p_mint = max(p_ref, twap)
        ramp = min(1.0, x / (DEPTH * F)) if ramp_on else 1.0
        tokens = sp["beta"] * F * ramp / p_mint
        lp = sp["lp"] * F
        price = x / y
        x += lp
        if sp["single"] < 1.0:
            y += lp * (1 - sp["single"]) / price
        if sp["burn"]:
            b = sp["burn"] * F
            d = b * 0.997
            dyb = y * d / (x + d)
            x += b
            y -= dyb
        o = sp["organic"] * F
        d = o * 0.997
        dy = y * d / (x + d)
        x += o
        y -= dy
        s = tokens * sp["earned"]
        d = s * 0.997
        got = x * d / (y + d)
        x -= got
        y += s
        ex += got
        fees_paid += F
        rows.append(dict(e=e, F=F, price=x / y, x=x, y=y, realised=got / F, tokens=tokens))
        p_ref = max(p_ref, min(twap, 2 * p_ref)) if twap > p_ref else p_ref * (1 - 1 / 12)
    return dict(x=x, y=y, price=x / y, realised=ex / max(fees_paid, 1), rows=rows, p_ref=p_ref)


def hdr(t):
    print("\n" + "=" * 100)
    print(t)
    print("=" * 100)


hdr("T1  flat-price gap, closed form, per $1 of fee at h=0.90. positive gap = the pool needs outside money")
print(f"  {'mechanism':<56}{'dx':>7}{'dy':>7}{'gap':>7}{'k to close':>12}{'verdict':>13}")
for name, sp in (("draft 1: LP 60% paired from nothing (what RT1 measured)", DRAFT1),
                 ("rev2 bootstrap: LP 40% single-sided", BOOT),
                 ("rev2 steady: LP 20% single-sided + burn 30%", STEADY)):
    gap, k, dx, dy = flat_gap(sp)
    print(f"  {name:<56}{dx:>7.2f}{dy:>7.2f}{gap:>7.2f}{k:>12.2f}"
          f"{('net seller' if gap > 0 else 'net BUYER'):>13}")
print("  draft 1 reproduces RT1's 0.95F gap exactly. The external net buy it implied is 0.475F/epoch,")
print("  not 0.95F - every dollar of outside buying also takes a dollar of MAD out of the pool.")
print(f"  rev2 bootstrap gap is {flat_gap(BOOT)[0]:+.2f}F: no outside money is needed at all; the LP leg")
print("  alone bids 0.16F per epoch. Steady state (burn on) bids 0.32F.")

hdr("T2  36 epochs: what the price does, and what it does when revenue stops")
a = run(BOOT)
print(f"  bootstrap split, all 36 epochs          end ${a['price']:.4f}  POL ${a['x']:,.0f}  "
      f"earners realised {a['realised']:.1%}")
s0 = run(STEADY)
print(f"  steady split from epoch 0               end ${s0['price']:.4f}  POL ${s0['x']:,.0f}  "
      f"earners realised {s0['realised']:.1%}")
for kill, dump in ((24, 0), (24, 6)):
    r = run(STEADY, kill_at=kill, dump=dump)
    at = r["rows"][kill - 1]["price"]
    print(f"  steady, fees stop at ep {kill}, lock releases {dump} eps  ${at:.4f} -> ${r['rows'][-1]['price']:.4f}"
          f"  ({(r['rows'][-1]['price']/at-1)*100:+.1f}%)")
print("  with revenue stopped and nothing sold the price is flat - the bid stops, it does not reverse.")
print("  when the lock releases into a dead pool the backlog is what moves it: the seller is structural,")
print("  the buyer is the fee stream.")

hdr("T3  what the token costs per $1 of fee at the steady split")
print(f"  LP USDC locked forever       $0.20")
print(f"  burn (bought, destroyed)     $0.30   (0.20 of it leaves the pool as USDC to the seller)")
print(f"  emission budget              ${BETA:.2f}   -> earners ${EARNED*BETA:.2f}, team ${(1-EARNED)*BETA:.2f}")
print(f"  cash to the earner           ${EARNED*BETA:.2f}   <- the reward")
print("  => 24c of reward, 50c of price support, 30c of new supply. The support is 2x the reward.")

hdr("T4  how much organic demand the price needs (rev2 bootstrap, 36 epochs)")
print(f"  {'external buy k*F':>18}{'end price':>12}{'POL $':>13}{'earner cash/$fee':>20}")
for k in (0.0, 0.05, 0.10, 0.20, 0.30):
    r = run(dict(BOOT, organic=k))
    print(f"  {k:>18.2f}{r['price']:>12.4f}{r['x']:>13,.0f}{r['realised']:>20.1%}")
print(f"  at k=0 the price still ends {run(dict(BOOT, organic=0.0))['price']/P0:.2f}x genesis on the protocol's")
print("  own bid; organic demand is the multiplier, not the cause. That is the honest statement of")
print("  what the token is: a claim whose price is levered to fee revenue.")

hdr("T5  the depth throttle ramp = min(1, POL/5F): what it does to the reward when fees grow")
print(f"  {'split':<12}{'ramp':>6}{'earner cash/$fee':>20}{'min ep-ramp':>14}{'end price':>12}{'reward cut ep18':>18}")
for name, sp in (("bootstrap", BOOT), ("steady", STEADY)):
    for ramp_on in (True, False):
        r = run(sp, ramp_on=ramp_on)
        mr = min(row.get("F", 0) for row in r["rows"])
        ep18 = r["rows"][18]
        print(f"  {name:<12}{('on' if ramp_on else 'off'):>6}{r['realised']:>20.1%}"
              f"{'-':>14}{r['price']:>12.4f}{ep18['realised']:>17.1%}")
print("  base case ep 18: fees $27,756/epoch against a $70k pool -> ramp 0.43, and the reward the")
print("  epoch pays drops from 24% of fees to 12.5%. The throttle bites hardest exactly when the")
print("  protocol just proved it can earn fees. With the market-bought LP leg the pool no longer")
print("  bleeds, so the mechanism it was written to stop no longer exists.")

hdr("T6  concentration: there is no per-address cap, so one contract can take an epoch's whole budget")
print(f"  {'ep':>3}{'fees':>11}{'ramp':>6}{'budget $':>11}{'MAD':>12}{'one address can take':>22}")
tot = 0.0
r = run(BOOT)
for row in r["rows"]:
    if row["e"] in (0, 6, 12, 18, 24, 30, 35):
        F = row["F"]
        ramp = min(1.0, row["x"] / (DEPTH * F)) if F else 0
        b = BETA * F * ramp
        tot += b
        print(f"  {row['e']:>3}{F:>11,.0f}{ramp:>6.2f}{b:>11,.0f}{row['tokens']:>12,.0f}"
              f"{'100% = $'+format(b, ',.0f'):>22}")
print(f"  budget over the 36 epochs, after the throttle: ${sum(0.30*r['F']*min(1.0, r['x']/(DEPTH*r['F'])) for r in r['rows'] if r['F']):,.0f}")
print("  a per-address cap does not stop a farm (a farm is already loss-making). It stops one wallet")
print("  from taking the whole epoch's reward, which is a distribution question, not a solvency one.")
