#!/usr/bin/env python3
"""Stephen 12-02: 'we can just change the token allocation for the LP position.'
Compare LP funding methods on the sim_final base case (fees grow to $43k/epoch, organic demand 0.10*F,
every earner sells immediately, beta 0.30, depth throttle on).

 A  rev2: LP 40% of fees, half the USDC market-buys the MAD leg (no LP token allocation)
 B  LP 40% of fees, full USDC paired with MAD from a fixed POL allocation
 C  LP 60% of fees (Stephen's bootstrap share), paired from a fixed POL allocation
POL allocation is drawn at the pool price; we report how much of it is used.
"""
P0, BETA, EARNED, DEPTH = 0.01, 0.30, 0.80, 5.0
FEES = [500 * (1.25 ** min(i, 20)) for i in range(36)]


def run(lp_share, buy_frac, organic=0.10, fees=FEES):
    x, y = 25_000.0, 2_500_000.0
    p_ref = P0
    alloc_used = 0.0
    extracted = 0.0
    for F in fees:
        twap = x / y
        p_mint = max(p_ref, twap)
        ramp = min(1.0, x / (DEPTH * F))
        tokens = BETA * F * ramp / p_mint
        lp = lp_share * F
        buy = lp * buy_frac
        if buy:
            d = buy * 0.997; dy = y * d / (x + d); x += buy; y -= dy
            x += lp - buy; y += dy
        else:
            price = x / y
            alloc_used += lp / price
            x += lp; y += lp / price
        o = organic * F
        d = o * 0.997; dy = y * d / (x + d); x += o; y -= dy
        s = tokens * EARNED; d = s * 0.997; got = x * d / (y + d); x -= got; y += s
        extracted += got
        p_ref = max(p_ref, min(twap, 2 * p_ref)) if twap > p_ref else p_ref * (1 - 1 / 12)
    return x / y, x, alloc_used, extracted / sum(fees)


print(f"{'variant':<52}{'end price':>10}{'POL USDC':>12}{'LP alloc MAD used':>19}{'earner cash/$fee':>18}")
for name, lp, bf in (("A rev2: LP 40%, half market-buys MAD leg", 0.40, 0.5),
                     ("B LP 40%, paired from POL allocation", 0.40, 0.0),
                     ("C LP 60%, paired from POL allocation", 0.60, 0.0)):
    for org in (0.10, 0.0):
        p, pol, used, ex = run(lp, bf, org)
        print(f"{name + f' (demand {org:.2f}F)':<52}{p:>10.4f}{pol:>12,.0f}{used:>19,.0f}{ex:>17.1%}")
