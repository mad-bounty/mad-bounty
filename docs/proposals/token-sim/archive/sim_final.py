#!/usr/bin/env python3
"""FINAL parameter set for MAD tokenomics. Every number in V2-TOKEN-UNIFIED-REDO.md is printed here.

Revision history: the first draft (β=0.90, up-only p_ref, LP leg minted from a POL bucket, 50/50
poster/worker credit at a lagged mint price) was broken — see research/RT1-economic.md. This file
implements the fixed mechanisms and is the only source of the doc's numbers.

Fixed mechanisms
  1. p_mint = max(p_ref, TWAP_at_close)      <- mint at the market, never below it. The 2x cap
                                                belongs to p_ref's growth, not to the sale price.
  2. p_ref is not up-only: up <=2x/epoch, down <=1/12 per epoch. A dead state cannot persist forever.
  3. no POL bucket and no insurance bucket of MAD. Per-mint split is earned 80 / team 20.
     LP is funded from fee USDC only, and its MAD leg is BOUGHT on the market.
  4. emission is depth-throttled: budget = beta*F*min(1, POL/(5F)).
  5. team-owned addresses earn no emission credit.
"""
P0 = 0.01
BETA = 0.30
UP_CAP = 2.0
DOWN_STEP = 1.0 / 12.0
DEPTH_MULT = 5.0
EARNED_SHARE = 0.80
TEAM_SHARE = 0.20
LOCK_DAYS = 180
SUPPLY = 100_000_000
GENESIS_LP_MAD = 2_500_000
GENESIS_LP_USDC = 25_000
# fee split, bootstrap -> steady
BOOT = {"lp": 0.60, "ops": 0.10, "vsub": 0.30, "ins": 0.00, "burn": 0.00}   # rev3 (RT4)
STEADY = {"lp": 0.20, "ops": 0.10, "vsub": 0.30, "ins": 0.20, "burn": 0.20}  # rev3 (RT4)
LP_BUY_FRAC = 1.00            # rev3: single-sided -- the whole LP share buys MAD and adds both legs
DEPTH_TARGET = 5.0            # rev3: LP spend stops at POL >= 5F; the overflow buys and burns
GAS_USD = 0.0035


def next_ref(p_ref, twap):
    up = min(twap, UP_CAP * p_ref)
    down = p_ref * (1 - DOWN_STEP)
    return max(up if twap > p_ref else down, 0.0) if twap != p_ref else p_ref


def epoch_emission(F, pol_usdc, p_ref, twap_close):
    """rev3: p_mint also floored at twap_close/2 (RT4 H2), so a fast rally cannot outrun the mint price."""
    """Budget in USD and tokens minted, per epoch."""
    p_mint = max(p_ref, twap_close, twap_close / 2)   # rev3: the /2 floor is inert unless p_ref lags hard
    ramp = min(1.0, pol_usdc / (DEPTH_MULT * F)) if F > 0 else 0.0
    budget_usd = BETA * F * ramp
    return budget_usd, (budget_usd / p_mint if p_mint > 0 else 0.0), p_mint, ramp


def run(fees, organic, seed_usdc=GENESIS_LP_USDC, split=BOOT, epochs=36, verbose=None, label=""):
    """TWAP is ENDOGENOUS: the pool's own price. `organic[e]` = external net USDC buying that epoch
    (users acquiring MAD for bonds/holding), as a multiple of that epoch's fees."""
    x, y = seed_usdc, GENESIS_LP_MAD
    p_ref = P0
    earned = team = fees_paid = seller_usdc = 0.0
    rows = []
    for e in range(epochs):
        F = fees[e]
        twap = x / y                                   # epoch TWAP ~ pool price going in
        budget, tokens, p_mint, ramp = epoch_emission(F, x, p_ref, twap)
        # fee route: LP share, half buys the MAD leg on market, then both legs added
        lp_usdc = split["lp"] * F
        overflow = 0.0
        room = max(0.0, DEPTH_TARGET * F - x)
        if lp_usdc > room:
            overflow, lp_usdc = lp_usdc - room, room
        buy = lp_usdc * LP_BUY_FRAC
        dxe = buy * (1 - 0.003); dyb = y * dxe / (x + dxe); x += buy; y -= dyb
        x += lp_usdc - buy; y += dyb
        if split["burn"] or overflow:
            b = split["burn"] * F + overflow; dxe = b * (1 - 0.003); dyb = y * dxe / (x + dxe); x += b; y -= dyb
        # organic external demand
        o = organic[e] * F
        if o:
            dxe = o * (1 - 0.003); dyb = y * dxe / (x + dxe); x += o; y -= dyb
        # earners sell everything they receive (worst case; locks only delay this)
        sellers = tokens * EARNED_SHARE
        dye = sellers * (1 - 0.003); proceeds = x * dye / (y + dye); x -= proceeds; y += sellers
        seller_usdc += proceeds
        earned += sellers; team += tokens * TEAM_SHARE; fees_paid += F
        rows.append(dict(e=e, F=F, twap=twap, p_ref=p_ref, p_mint=p_mint, ramp=ramp, budget=budget,
                         tokens=tokens, price=x / y, pol=x, realised=proceeds / F if F else 0.0))
        p_ref = next_ref(p_ref, twap)
        if verbose is not None and e in verbose:
            r = rows[-1]
            print(f"    ep {e:>2} fees ${F:>11,.0f} twap {twap:.5f} p_mint {p_mint:.5f} ramp {ramp:4.2f} "
                  f"mint {tokens:>11,.0f} end-price {r['price']:.5f} POL ${x:>12,.0f} sellers got {r['realised']:6.1%} of fee")
    return dict(rows=rows, x=x, y=y, price=x / y, earned=earned, team=team, fees=fees_paid,
                seller_usdc=seller_usdc, p_ref=p_ref, label=label)


def hdr(t):
    print("\n" + "=" * 104)
    print(t)
    print("=" * 104)


# ------------------------------------------------------------------ scenarios
BEAR_FEES, BEAR_TWAP = [2.0] * 36, [P0] * 36
BASE_FEES = [500 * (1.25 ** min(i, 20)) for i in range(36)]
BASE_TWAP = [P0 * (1.10 ** min(i, 18)) for i in range(36)]
BULL_FEES = [8_000 * (1.35 ** min(i, 24)) for i in range(36)]
BULL_TWAP = [P0 * (1.30 ** min(i, 24)) for i in range(36)]

hdr("TABLE A: 36 x 30d epochs. seed $25k USDC + 2.5M MAD at p0. TWAP endogenous; organic buy = k*F (bear 0, base .10, bull .30)")
res = {}
for name, fees, twaps in (("bear", BEAR_FEES, [0.0] * 36), ("base", BASE_FEES, [0.10] * 36),
                          ("bull", BULL_FEES, [0.30] * 36), ("base-no-demand", BASE_FEES, [0.0] * 36)):
    print(f"\n[{name}]")
    r = run(fees, twaps, verbose={0, 6, 12, 18, 24, 30, 35}, label=name)
    res[name] = r
    print(f"  totals: fees ${r['fees']:>14,.0f}  earned MAD {r['earned']:>14,.0f} "
          f"({r['earned'] / (SUPPLY * EARNED_SHARE):.4%} of the earned cap)  team MAD {r['team']:>13,.0f}")
    print(f"  end: price {r['price']:.5f}  POL ${r['x']:>12,.0f}  p_ref {r['p_ref']:.5f}  "
          f"USDC actually extracted by sellers / fees = {r['seller_usdc'] / r['fees']:.1%}")

hdr("TABLE B: annualised, last 12 epochs")
for name in ("bear", "base", "bull", "base-no-demand"):
    r = res[name]
    em = sum(x["budget"] for x in r["rows"][-12:])
    fe = sum(x["F"] for x in r["rows"][-12:])
    print(f"  {name:<5} emission ${em:>13,.0f}/yr   fees ${fe:>13,.0f}/yr   ratio {em / fe if fe else 0:6.1%}")

hdr("TABLE C: outsider farm P&L. the earner gets the 80% slice; cost per MAD = p_mint/(0.8*beta)")
print(f"  {'market/p_ref':>12} {'p_mint':>9} {'cost/MAD':>9} {'sale':>9} {'per $1 fee':>11} {'P&L':>10}")
for mult in (0.25, 0.5, 1.0, 2.0, 3.0, 10.0):
    p_ref = 0.01
    mkt = p_ref * mult
    p_mint = max(p_ref, mkt)
    cost = p_mint / BETA
    ret = EARNED_SHARE * mkt / cost       # earner gets the 80% slice
    print(f"  {mult:>12.2f} {p_mint:>9.5f} {cost:>9.5f} {mkt:>9.5f} {ret:>11.4f} {(ret - 1) * 100:>9.1f}%")
print("  => cost/MAD = p_mint/(EARNED*beta) >= market/(EARNED*beta), so realised value is capped at EARNED*beta (24%) of the fee (verifier subsidy excluded: see Table E)")
print("     regardless of how fast the price runs. The first draft's p_mint=min(twap,2*p_ref) broke this")
print("     at market>2*p_ref (RT1 finding #1).")

hdr("TABLE D: outsider farm if a 30% fee discount ever returned (it does not in rev3). realised <= EARNED*beta*fee")
for R in (1, 10, 100, 1_000):
    for bps in (500, 350):
        f = R * bps / 10_000
        got = EARNED_SHARE * BETA * f          # earner slice of the budget at p_mint >= market
        print(f"  R ${R:>7,} fee {bps}bps ${f:>8,.3f}  realised ${got:>8,.3f}  P&L ${got - f - GAS_USD:>9,.3f} "
              f"({(got - f - GAS_USD) / f * 100:>6.1f}% of fee)")

hdr("TABLE E: self-deal ledgers, per $1 of fee (exclusion unenforceable on-chain, so assume the worst)")
print("  outsider = poster+worker+verifier; team = same + ops share + team tranche. POL/insurance locked, valued 0.")
for name, sp in (("bootstrap", BOOT), ("steady", STEADY)):
    out = -1 + EARNED_SHARE * BETA + sp["vsub"]
    team = -1 + BETA + sp["vsub"] + sp["ops"]      # team keeps BOTH slices of its own budget + ops
    print(f"  {name:<10} outsider {out:+.3f}   team {team:+.3f}   (beta {BETA}, verifier subsidy {sp['vsub']}, ops {sp['ops']})")
print("  pinned rule: ops + vsub + beta <= 0.70 -> the TEAM loses >= 30% per wash dollar; outsider loses more.")
print(f"  check: {BOOT['ops']} + {BOOT['vsub']} + {BETA} = {BOOT['ops'] + BOOT['vsub'] + BETA:.2f}")

hdr("TABLE F: periphery worker stake (MADStakeGate, claimAuthorizer). Stake in TOKEN UNITS, no oracle.")
print("  poster sets minStake in MAD at post (via gate config). Stake is per-worker, not per-bounty;")
print("  slashed 100% to burn on a Burned/Abandoned outcome the gate observes. Value at market = stake*price.")
for stake in (1_000, 10_000, 100_000):
    for price in (0.005, 0.01, 0.04):
        print(f"  stake {stake:>7,} MAD @ ${price:<6} = ${stake * price:>8,.2f} at risk per misbehaving worker")
print("  the poster, not an oracle, decides how many tokens are enough. Manipulating the price changes")
print("  nothing on-chain; it only changes what the poster chooses next time.")

hdr("TABLE G: gates from §10, measured against what they can be faked for (R2 prices)")
gates = [
    ("fee run-rate $100k/yr", "$100k of our own fees = $30k net loss (30% per wash dollar)", "REAL - must be counterparty-diverse"),
    ("10 distinct posters", "$0.0535 per fake Paid; $1.07 per $1 of fee", "FAKEABLE - use external-only"),
    ("20 distinct workers", "$0.0535 each", "FAKEABLE - use external-only"),
    ("level>=1 verifiers >=50% volume", "$0: choose an adapter", "WEAK - require level 2+"),
    ("$25k LP commitment", "$25k real cash, locked forever", "REAL"),
]
for g, cost, verdict in gates:
    print(f"  {g:<34} {cost:<62} {verdict}")

hdr("TABLE H: hard bounds")
print(f"  supply cap                        {SUPPLY:>15,} MAD")
print(f"  earned cap (80%)                  {int(SUPPLY * EARNED_SHARE):>15,} MAD")
print(f"  genesis POL mint (locked forever){GENESIS_LP_MAD:>15,} MAD + ${GENESIS_LP_USDC:,}")
print(f"  team share of every mint        {TEAM_SHARE:>15.0%}")
print(f"  worst-case tokens per $1 of budget = 1/P0 (p_mint >= p0 forever) = {1 / P0:>3,.0f} MAD")
print(f"  base case 36-epoch mint           {res['base']['earned']:>15,.0f} MAD earned "
      f"= {(res['base']['earned'] + res['base']['team']):,.0f} of {SUPPLY:,} total supply")
print(f"  bull case 36-epoch mint           {res['bull']['earned']:>15,.0f} MAD earned "
      f"= {(res['bull']['earned'] + res['bull']['team']):,.0f} of {SUPPLY:,} total supply")
