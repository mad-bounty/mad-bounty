#!/usr/bin/env python3
"""RT4 T1 - does the self-dealer ever net more than he paid?

Re-grades RT1 #1 under the growth premise (research/RT-PREMISE-BRIEF.md): a participant
whose reward is worth more because the price ran is the reward working. The only break is
a payer who gets back MORE USDC than he paid, or a protocol/LP drain.

Ledger per $1 of fee, outsider = one contract as poster+worker+verifier (R2 path 1, cost =
fee only, +$0.0034 gas per round trip).  Budget B = beta*F, split EARNED/TEAM.
  tokens per $1 of fee = EARNED*beta/p_mint
  cash value          = tokens * market * h        (h = realisation factor vs pool depth)
  P&L                 = -1 + value + vsub          (vsub = verifier subsidy if self-verified)
Team adds ops (its own cash line) and the team tranche.

Prints:
  T1  P&L vs market/p_ref at market/p_ref = 1,2,3,10, two mint rules.
  T2  the ceiling: max realisation is EARNED*beta, so break-even needs vsub >= 1-EARNED*beta.
  T3  the residual when p_mint lags spot inside the epoch (30-day TWAP vs close).
  T4  value at stake for a full-bucket farm at base-case volume.
  T5  what a FLAT per-verdict subsidy does (the one line that inverts the whole thing).
"""
BETA, EARNED, TEAM = 0.30, 0.80, 0.20
VSUB, OPS = 0.20, 0.10
P0 = 0.01
GAS = 0.0034


def ledger(p_mint, market, h=1.0, vsub=0.0, ops=0.0, team_tranche=False, fee=1.0):
    """per $1 of fee. returns (tokens, cash value, pnl)"""
    tokens = EARNED * BETA * fee / p_mint
    value = tokens * market * h
    pnl = -fee + value + vsub * fee + ops * fee
    if team_tranche:
        pnl += TEAM * BETA * fee / p_mint * market * h
    return tokens, value, pnl


def hdr(t):
    print("\n" + "=" * 96)
    print(t)
    print("=" * 96)


hdr("T1  farm P&L per $1 of fee, p_mint rule x market/p_ref.  vsub=0.20 (self-verified), h=1.0")
print(f"  {'rule':<26}{'mkt/p_ref':>10}{'p_mint':>9}{'cost/MAD':>10}{'MAD/$fee':>10}"
      f"{'value':>9}{'P&L outsider':>14}{'P&L team':>11}")
for rule in ("max(p_ref, TWAP)", "TWAP only (uncapped)"):
    for mult in (1.0, 2.0, 3.0, 10.0):
        mkt = P0 * mult
        p_mint = max(P0, mkt) if rule.startswith("max") else mkt
        tok, val, pnl_out = ledger(p_mint, mkt, vsub=VSUB)
        _, _, pnl_team = ledger(p_mint, mkt, vsub=VSUB, ops=OPS, team_tranche=True)
        cost = 1.0 / tok if tok else 0
        print(f"  {rule:<26}{mult:>10.1f}{p_mint:>9.4f}{cost:>10.4f}{tok:>10,.1f}"
              f"{val:>9.3f}{pnl_out:>13.1%}{pnl_team:>11.1%}")

hdr("T2  the ceiling. realised value per $1 of fee cannot exceed EARNED*beta, whatever the price path")
print(f"  EARNED*beta            = {EARNED*BETA:.3f}   (earner gets 80% of a beta=0.30 budget)")
print(f"  budget incl. team      = {BETA:.3f}")
print(f"  break-even needs vsub >= 1 - {EARNED*BETA:.2f} = {1-EARNED*BETA:.3f} of the fee, paid in cash")
print(f"  pinned vsub is {VSUB:.2f}; invariant-3 headroom left = {0.70-OPS-VSUB:.3f}")
print("  => no price path, no poison of the TWAP, no depth, makes the farm cash-positive while vsub<=0.76.")
print(f"  gas per round trip ${GAS} -> at the $1 floor fee is $0.05, so a farm pays "
      f"{GAS/0.05:.0%} of the fee in gas on top.")

hdr("T3  residual: inside a 30-day epoch a 30-day TWAP lags the close. mult = spot growth over the epoch")
print("  TWAP30 for a log-linear path = p0*(M-1)/ln M ; value multiplier = spot/TWAP = M*ln(M)/(M-1)")
print(f"  {'M in one epoch':>16}{'TWAP/spot':>11}{'discount':>10}{'realised/$fee':>15}"
      f"{'+vsub':>9}{'P&L':>9}{'  with p_mint>=close/2':>22}")
for M in (1.0, 1.5, 3.0, 10.0, 20.0, 24.0, 30.0, 50.0):
    import math
    if M == 1.0:
        ratio = 1.0
    else:
        ratio = M * math.log(M) / (M - 1)
    realised = EARNED * BETA * ratio
    capped = EARNED * BETA * min(ratio, 2.0)
    print(f"  {M:>16.1f}{1/ratio:>11.2f}{1-1/ratio:>9.0%}{realised:>15.1%}"
          f"{realised+VSUB:>9.1%}{-(1-(realised+VSUB)):>9.1%}{capped+VSUB-1:>22.1%}")
# exact break-even multiple
lo, hi = 2.0, 100.0
for _ in range(60):
    mid = (lo + hi) / 2
    r = mid * math.log(mid) / (mid - 1)
    if EARNED * BETA * r + VSUB < 1:
        lo = mid
    else:
        hi = mid
print(f"  break-even growth inside ONE epoch = {hi:.1f}x.  With the mint floor at close/2 the ceiling")
print(f"  is {EARNED*BETA*2:+.2f} + vsub {VSUB:.2f} = {EARNED*BETA*2+VSUB:.2f} per fee dollar at ANY growth.")

hdr("T4  value at stake: one farm taking 100% of a 36-epoch base-case budget (sim_final base)")
FEES36 = sum(500 * (1.25 ** min(i, 20)) for i in range(36))
budget36 = BETA * FEES36            # before the depth throttle; ramp only reduces it
print(f"  fees paid               ${FEES36:>12,.0f}")
print(f"  emission budget         ${budget36:>12,.0f}   (0.8 earned = ${EARNED*budget36:,.0f})")
print(f"  farm net at h=1         ${-(1-EARNED*BETA-VSUB)*FEES36:>12,.0f}   "
      f"({-(1-EARNED*BETA-VSUB):.1%} of fees)")
print(f"  protocol net cash from that farm ${(1-EARNED*BETA-VSUB)*FEES36:>12,.0f}")
print("  => a farm is a revenue source: it pays 1.00 and takes back 0.44. The protocol's exposure to it")
print("     is bounded at vsub=0.20 of its own fees, and the loss the farm eats is unbounded in SIZE, not value.")

hdr("T5  the one line that inverts it: vsub paid FLAT per verdict instead of as a share of that fee")
print("  per bounty: fee f = 5% of R. profit = vsub_flat - (1-EARNED*beta)*f - gas")
print(f"  {'bounty R':>10}{'fee f':>9}" + "".join(f"{'v=$'+format(v,'.2f'):>10}" for v in (0.01, 0.05, 0.25, 1.0, 2.0)))
for R in (1, 10, 100, 1000):
    f = max(R * 0.05, 0.05)
    row = f"  {R:>10,}{f:>9.2f}"
    for v in (0.01, 0.05, 0.25, 1.0, 2.0):
        pnl = v - (1 - EARNED * BETA) * f - GAS
        row += f"{pnl:>10.3f}"
    print(row)
print("  => flat stipend: post $1 bounties at $0.05 of fee, self-verify, collect. At v=$0.25 each bounty")
print("     nets +$0.19 with no work, unbounded in count. That is H. vsub MUST be min(stipend, 0.20*feePaid[id]).")
print(f"     with the cap: max vsub per $1 of fee = 0.20 -> farm floor stays {-(1-EARNED*BETA-VSUB):.1%}.")
