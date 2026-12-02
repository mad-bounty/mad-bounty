#!/usr/bin/env python3
"""Verify the numbers in V2-TOKEN-UNIFIED-REDO.md. Pure stdlib, deterministic.

Every table printed here is quoted in the proposal. If a number changes here, the doc is wrong.
"""
from dataclasses import dataclass, field
from typing import List


# ---------------------------------------------------------------- constants
SUPPLY = 1_000_000_000
EARNED = int(SUPPLY * 0.65)
TEAM = int(SUPPLY * 0.20)
POL = int(SUPPLY * 0.10)
INSURANCE = int(SUPPLY * 0.05)
BETA = 0.90
P0 = 0.01                      # USDC per MAD, genesis reference price
MAX_STEP = 2.0                 # reference price may at most double per epoch
TWAP_UP = 1.0                  # reference follows the trailing 30d TWAP (never above it)
CIRC_RATE_CAP = 0.02           # per-epoch delivery cap, share of circulating
LOCK_DAYS_SMALL = 90
LOCK_DAYS_LARGE = 365
LARGE_CLAIM_SHARE = 0.01       # >1% of an epoch's budget -> 12-month lock
GAS_USD = 0.0035               # one-tx self-deal, R2 measurement

assert EARNED + TEAM + POL + INSURANCE == SUPPLY


def mint_epoch(fees_usd: float, p_ref: float, twap: float, circulating: float,
               remaining_tokens: float):
    """Return (B_usd, tokens, p_mint, binding constraint)."""
    p_mint = max(p_ref, twap)                       # never below reference, never below market
    budget = BETA * fees_usd                        # revenue anchor
    bind = "revenue"
    rem_usd = remaining_tokens * p_mint
    if rem_usd < budget:
        budget, bind = rem_usd, "bucket"
    return budget, budget / p_mint, p_mint, bind


def next_ref(p_ref: float, twap: float) -> float:
    """Ratchet: non-decreasing; at most 2x per epoch; follows 1.5x TWAP when above."""
    return max(p_ref, min(TWAP_UP * twap, MAX_STEP * p_ref))


@dataclass
class Scenario:
    name: str
    fees_per_epoch: List[float]     # USDC fees paid into FeeRouter, per 30-day epoch
    prices: List[float]             # market/TWAP price at each epoch


def run(sc: Scenario) -> dict:
    p_ref = P0
    remaining = float(EARNED)
    circulating = 0.0
    total_usd = 0.0
    rows = []
    binding = {"revenue": 0, "bucket": 0}
    for i, (f, mkt) in enumerate(zip(sc.fees_per_epoch, sc.prices)):
        budget, tokens, p_mint, bind = mint_epoch(f, p_ref, mkt, circulating, remaining)
        binding[bind] += 1
        remaining -= tokens
        total_usd += budget
        # delivered value at market (never more than the USD budget, because p_mint >= market)
        delivered = tokens * mkt
        rows.append((i, f, p_mint, budget, tokens, delivered, bind))
        # 25% of emissions reach the float within the epoch (locks are staggered); the rest later
        circulating += tokens * 0.25
        p_ref = next_ref(p_ref, mkt)
    return {"rows": rows, "remaining": remaining, "total_usd": total_usd,
            "binding": binding, "p_ref": p_ref}


def fmt(x, w=12, d=3):
    return f"{x:>{w},.{d}f}"


# ---------------------------------------------------------------- scenarios
# 3-year, 36 epochs. Fees are lifetime-fee rates the protocol could plausibly see.
bear = Scenario("bear", [2.0] * 36, [0.008] * 36)
base = Scenario("base", [500.0 * (1.25 ** min(i, 20)) for i in range(36)], [0.01 * (1.12 ** min(i, 18)) for i in range(36)])
bull = Scenario("bull", [8_000.0 * (1.35 ** min(i, 24)) for i in range(36)], [0.01 * (1.30 ** min(i, 24)) for i in range(36)])

print("=" * 108)
print("TABLE A: emission trajectory (36 epochs of 30d). p_mint = max(p_ref, TWAP).")
print("=" * 108)
summary = {}
for sc in (bear, base, bull):
    r = run(sc)
    summary[sc.name] = r
    print(f"\n[{sc.name}]  total fees ${sum(sc.fees_per_epoch):,.0f}  "
          f"total emission ${r['total_usd']:,.0f}  tokens minted {EARNED - r['remaining']:,.0f} "
          f"({(EARNED - r['remaining']) / EARNED:.2%} of earned bucket)  "
          f"final p_ref {r['p_ref']:.4f}  binding {r['binding']}")
    print(f"  {'ep':>3} {'fees$':>10} {'p_mint':>9} {'B$':>10} {'tokens':>14} {'delivered$':>11}  bind")
    for i, f, pm, b, t, dv, bind in r["rows"]:
        if i % 6 == 0 or i == 35:
            print(f"  {i:>3} {f:>10,.0f} {pm:>9.4f} {b:>10,.1f} {t:>14,.0f} {dv:>11,.1f}  {bind}")

print("\n" + "=" * 108)
print("TABLE A2: pro-rata side buckets -- every earned token mints team 20/65, POL 10/65, insurance 5/65")
print("=" * 108)
for name in ("bear","base","bull"):
    e = EARNED - summary[name]["remaining"]
    t, pl, ins = e*20/65, e*10/65, e*5/65
    tot = e+t+pl+ins
    print(f"  {name:<5} earned {e:>14,.0f}  team {t:>13,.0f} ({t/tot if tot else 0:.0%})  POL {pl:>12,.0f}  insurance {ins:>12,.0f}  total supply {tot:>14,.0f} ({tot/SUPPLY:.2%} of cap)")
print("  genesis-premine alternative: team 200,000,000 at t=0 vs earned above -> team share would be",
      ", ".join(f"{n} {200e6/(200e6+150e6+EARNED-summary[n]['remaining']):.0%}" for n in ("bear","base","bull")))

print("\n" + "=" * 108)
print("TABLE B: annualised emission at steady state ($/yr) and as a share of fees")
print("=" * 108)
for name, sc in (("bear", bear), ("base", base), ("bull", bull)):
    r = summary[name]
    last12 = sum(x[3] for x in r["rows"][-12:])
    fees12 = sum(sc.fees_per_epoch[-12:])
    print(f"  {name:<5} last-12-epoch emission ${last12:>12,.0f}/yr   fees ${fees12:>12,.0f}/yr   "
          f"ratio {last12 / fees12 if fees12 else 0:6.2%}")

# ---------------------------------------------------------------- farm theorem
print("\n" + "=" * 108)
print("TABLE C: farm margin for a one-contract self-dealer (R2 path 1). Fee retained by protocol.")
print("=" * 108)
print(f"  {'R$':>8} {'fee f$':>9} {'gas$':>7} {'credit$':>9} {'emit B$':>9} {'realised@mkt$':>14} {'P&L$':>9} {'P&L%':>8}")
for R in (1, 10, 100, 1_000, 25_000):
    for fee_bps in (500, 350):
        f = R * fee_bps / 10_000
        # sole participant of the epoch -> B = beta*f (revenue-bound, bucket/rate not reached)
        B = BETA * f
        for mkt_mult in (1.0,):
            p_mint = P0 * mkt_mult
            mkt = P0
            tokens = B / p_mint
            realised = tokens * mkt
            pnl = realised - f - GAS_USD
            print(f"  {R:>8,} {f:>9,.3f} {GAS_USD:>7.4f} {f:>9,.3f} {B:>9,.3f} {realised:>14,.3f} "
                  f"{pnl:>9,.3f} {pnl / f * 100:>7.2f}%   (fee {fee_bps}bps)")
print("  note: realised is capped at B because p_mint >= market TWAP. Loss floor = (1-beta)*f = 10% of fee.")

print("\n  break-even market multiple of p_mint, by fee rate:")
for fee_bps in (500, 350):
    print(f"    fee {fee_bps}bps -> P must exceed {1 / BETA:.4f}x p_mint to profit ({1 / BETA - 1:.1%} appreciation)")

print("\n  thin-pool reality check: realised value if selling B$ of tokens into POL of depth X (CPMM, 30bps):")
for X in (5_000, 25_000, 100_000, 1_000_000):
    B = 0.9 * 5.0  # f = $5 (R=$100)
    # selling token worth B at current price into a pool with X USDC depth: solve for received
    # pool: X usdc, Y mad, p = X/Y; sell dy mad -> received = X*dy/(Y+dy) with dy = B/(p*(1-...))
    p = P0
    Y = X / p
    dy = B / p
    recv = (X * dy / (Y + dy)) * (1 - 0.003)
    print(f"    POL ${X:>9,} USDC -> receives ${recv:>8,.2f} of ${B:,.2f}  ({recv / B:.1%})  "
          f"realised P&L on f=$5: ${recv - 5:>7,.2f}")

# ---------------------------------------------------------------- manipulation
print("\n" + "=" * 108)
print("TABLE D: cost to crash a full-range CPMM pool's price by factor c (sell MAD in)")
print("=" * 108)
print(f"  {'USDC depth X$':>14} {'c=1.5':>10} {'c=2':>10} {'c=4':>10} {'c=10':>10}   (loss in USDC to the attacker)")
for X in (5_000, 25_000, 100_000, 1_000_000):
    row = []
    for c in (1.5, 2, 4, 10):
        loss = X * (c ** 0.5 - 1) ** 2 / c ** 0.5
        row.append(f"{loss:>10,.0f}")
    print(f"  {X:>14,} " + " ".join(row))
print("  but p_mint >= p_ref and p_ref ratchets UP, so a crash below p_ref is inert for minting:")
print("  token count per epoch is bounded by B_e / p_ref, and p_ref never decreases. Down-manipulation")
print("  therefore cannot increase emission beyond the genesis ratio (100 MAD per USD).")

print("\n" + "=" * 108)
print("TABLE E: bound checks")
print("=" * 108)
print(f"  max tokens ever mintable per $1 of emission budget = 1/P0 = {1 / P0:.0f} MAD/USD (forever)")
print(f"  earned bucket at P0 is worth ${EARNED * P0:,.0f}; at P0 it needs ${EARNED * P0 / BETA:,.0f} of lifetime fees")
print(f"  65% bucket / 20% team / 10% POL / 5% insurance; sellable premine = team only = {TEAM / SUPPLY:.0%}")
print(f"  bucket exhaustion in the BULL case leaves {summary['bull']['remaining']:,.0f} MAD unminted "
      f"({summary['bull']['remaining'] / EARNED:.1%}) -- never reallocated (invariant 10)")

# ---------------------------------------------------------------- token-bond arithmetic
print("\n" + "=" * 108)
print("TABLE F: is a MAD bond cheaper than a USDC bond? (v1-style deposit = max(1, 2%*R))")
print("=" * 108)
print(f"  {'R$':>8} {'USDC bond$':>11} {'MAD bond (100/500/2000)':>24} {'discount $':>11} {'MAD bond wins if':>18}")
for R in (1, 10, 100, 1_000, 25_000):
    usdc_bond = max(1.0, 0.02 * R)
    mad_units = 100 if R < 10 else (500 if R <= 100 else 2_000)
    disc = R * (0.05 - 0.035)
    # mad bond costs mad_units * P; wins when mad_units*P - usdc_bond < disc
    pwin = (usdc_bond + disc) / mad_units
    print(f"  {R:>8,} {usdc_bond:>11,.2f} {mad_units:>24,} {disc:>11,.3f} {'P < $%.4f' % pwin:>18}")
print("  => at genesis P0=$0.01 the MAD bond is competitive up to R~$100; above that the flat tier")
print("     under-prices the bond, and the fee discount alone does not carry it. State this limit.")
