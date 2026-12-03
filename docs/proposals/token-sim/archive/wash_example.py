#!/usr/bin/env python3
"""Worked example: why a 100%-rebate bootstrap cannot tell a self-dealer from a real user.

Parameters are the rev-4 bootstrap: beta_boot = 1.25, 80/20 earned/team, fee 5% of reward,
credit 50/50 poster/worker, p_mint = max(p_ref, TWAP, close/2), 90-day linear unlock,
LP share 60% of fees (single-sided market buy), gas ~$0.0035 per one-tx loop (R2 measured).
"""
BETA_BOOT = 1.25
EARNED = 0.80
TEAM = 0.20
FEE_BPS = 500
GAS = 0.0035
LP = 0.60
P0 = 0.01

def hdr(t):
    print("\n" + "=" * 92); print(t); print("=" * 92)

# ---------------------------------------------------------------- EXAMPLE 1
hdr("EXAMPLE 1 — one $100 bounty, three ways. p_mint = $0.01 (genesis).")
R = 100.0
fee = R * FEE_BPS / 10_000
budget = BETA_BOOT * fee
earned_usd = budget * EARNED
team_usd = budget * TEAM
p_mint = P0
mad_earned = earned_usd / p_mint

print(f"  reward ${R:.2f}  ->  fee 5% = ${fee:.2f}   mint budget = 1.25 x ${fee:.2f} = ${budget:.2f}")
print(f"  earner slice 80% = ${earned_usd:.2f}   team slice 20% = ${team_usd:.2f}")
print(f"  at p_mint ${p_mint}  ->  {mad_earned:,.0f} MAD to the earner, {team_usd/p_mint:,.0f} MAD to the team")

print("\n  (a) REAL PAIR: a poster and a worker who are different entities")
poster_cash = -R
worker_cash = (R - fee)          # contract: toWorker = reward - fee + deposit (deposit returns)
poster_mad = earned_usd * 0.5 / p_mint
worker_mad = earned_usd * 0.5 / p_mint
print(f"      poster : cash -${R:.2f},  MAD {poster_mad:,.0f} (= ${earned_usd*0.5:.2f} at mint)")
print(f"      worker : cash +${worker_cash:.2f},  MAD {worker_mad:,.0f} (= ${earned_usd*0.5:.2f} at mint)")
print(f"      pair net at mint price: cash -${fee:.2f}, MAD worth ${earned_usd:.2f}  =>  ${earned_usd - fee:+.2f}")
print(f"      AND: $100 of real work happened. Value was created outside the protocol.")

print("\n  (b) SELF-DEALER: one contract is poster + worker + verifier, all in ONE tx")
# he pays R, gets R-fee back as worker, plus both halves of the earner slice
cash = -R + (R - fee)
mad = mad_earned
print(f"      cash : -${R:.2f} paid, +${R-fee:.2f} back as worker  =>  -${fee:.2f}")
print(f"      MAD  : {mad:,.0f} (= ${earned_usd:.2f} at mint)   [he is both poster and worker]")
print(f"      gas  : -${GAS:.4f}")
print(f"      net at mint price: ${earned_usd - fee - GAS:+.2f}   <- costs him GAS ONLY")
print(f"      AND: nothing happened. No work. No value created.")

print("\n  (c) THE POINT")
print(f"      (a) and (b) end up in the SAME economic position: -${fee:.2f} cash, +${earned_usd:.2f} of MAD.")
print(f"      The protocol cannot tell them apart, because there is nothing to tell apart:")
print(f"      the rebate is exactly the fee for both. That is what 'free' means here.")

# ---------------------------------------------------------------- EXAMPLE 2
hdr("EXAMPLE 2 — the same loop, repeated. Who wins the emission?")
print("  A real job needs a capable worker and a real deliverable.")
print("  A wash loop needs 300k gas and one contract. R2 measured it at ~$0.0035.")
n = 1000
print(f"\n  {'':<26}{'cost per loop':>15}{'loops':>9}{'total cost':>13}{'MAD received':>15}")
for label, unit, loops in (
    ("1000 x $100 wash loops", fee + GAS, n),
    ("1000 x $100 real jobs", fee, n),
):
    tot = unit * loops
    mad = BETA_BOOT * fee * loops / p_mint * EARNED
    print(f"  {label:<26}{unit:>15.4f}{loops:>9,}{tot:>13,.2f}{mad:>15,.0f}")
print("\n  The wash loop costs $0.0035 more per iteration and produces the same MAD.")
print("  So the marginal participant in a 100% rebate phase is whoever can loop cheapest,")
print("  not whoever has real work. The emission flows to the bot by construction.")

# ---------------------------------------------------------------- EXAMPLE 3
hdr("EXAMPLE 3 — 'minted against our own fees': the numbers")
CAP_MAD = 8_000_000
print(f"  bootstrap cap: {CAP_MAD:,} MAD. At p_mint ${P0}, that is ${CAP_MAD*P0:,.0f} of MAD.")
fees_to_exhaust = CAP_MAD * p_mint / BETA_BOOT
print(f"  fees needed to exhaust it: {CAP_MAD:,} / (1.25/${P0}) = ${fees_to_exhaust:,.0f}")
print(f"  i.e. ${fees_to_exhaust*20:,.0f} of bounty volume at a 5% fee.\n")
print(f"  {'our own spend':>16}{'fees':>10}{'MAD minted':>14}{'% of cap':>10}{'cash to LP':>12}{'cash to ops':>12}")
for spend in (1_000, 5_000, 25_000, 100_000):
    f = spend * 0.05
    mad = BETA_BOOT * f / p_mint
    print(f"  {'$'+format(spend,','):>16}{'$'+format(round(f,2),','):>10}{mad:>14,.0f}{mad/CAP_MAD:>9.2%}{'$'+format(round(f*0.6,2),','):>12}{'$'+format(round(f*0.1,2),','):>12}")
print("\n  Note: our own cash mostly comes back to us. 60% -> LP we own, 10% -> ops we control.")
print("  So 'we paid $X of fees to mint to ourselves' understates it: the cash largely returns.")
print("  What does NOT come back is the ADOPTION: the cap is consumed by us, and the on-chain")
print("  record (already 44/46 ours) becomes pure noise.")

# ---------------------------------------------------------------- EXAMPLE 4
hdr("EXAMPLE 4 — what the wash trader actually extracts, and from whom")
print("  The wash trader holds MAD worth 1.0 x his fee and sells into the POL.")
print("  The POL was funded by 60% of EVERYONE's fees.\n")
print(f"  {'F_real':>10}{'F_wash':>10}{'POL USDC':>12}{'wash MAD $':>12}{'wash gets back':>15}{'from real users':>16}")
for real, wash in ((1_000, 0), (1_000, 1_000), (1_000, 9_000), (100, 10_000)):
    pol = LP * (real + wash)
    wash_mad_usd = BETA_BOOT * wash * EARNED      # what his MAD is worth at mint
    # selling x USD-worth into a pool of depth D (in USD terms, full range): receive D*x/(D+x)
    got = pol * wash_mad_usd / (pol + wash_mad_usd) if pol + wash_mad_usd else 0
    print(f"  {real:>10,}{wash:>10,}{pol:>12,.0f}{wash_mad_usd:>12,.0f}{got:>15,.0f}{got - min(wash_mad_usd, 0.6*wash):>16,.0f}")
print("\n  Read the last column: when wash volume is comparable to real volume, the wash trader")
print("  is recovering his own fees plus a share of the real users' LP contribution.")
print("  When he dominates, he mostly churns his own money and the protocol keeps the slippage.")

# ---------------------------------------------------------------- EXAMPLE 5
hdr("EXAMPLE 5 — the price path does not save you")
print("  The wash trader's position is a zero-premium option on MAD, sized at his fee.")
print(f"\n  {'MAD price vs mint':>20}{'1000 x $100 wash loops, P&L':>32}{'verdict':>14}")
for x in (0.25, 0.5, 1.0, 2.0, 3.0, 10.0):
    fees = n * fee
    pnl = fees * (x - 1) - n * GAS
    v = "loses" if pnl < 0 else ("free" if abs(pnl) < 1 else "gains")
    print(f"  {x:>20.2f}x{pnl:>32,.2f}{v:>14}")
print("\n  At 1x he breaks even minus gas. At 3x he triples his money on 1000 fake bounties.")
print("  The lock does not stop this; it only delays it. And a rising price is what the")
print("  bootstrap is supposed to produce, so the two mechanisms fight each other.")
