#!/usr/bin/env python3
"""RT3: all-in cost of one bounty on canonical MAD vs forks, for a cost-optimising agent.

Every input is either measured (marked M) or an explicit assumption (marked A). Change the A's and rerun.
No randomness. Prints tables used in docs/proposals/research/RT3-fork-agent.md.
"""

R = 200.0                       # task size the poster agent is deciding on
D = max(1.0, 0.02 * R)          # M: v1 minDeposit(R)  -> $4
BETA = 0.50                     # M: doc §4.4
REALISED = (0.11, 0.47)         # M: doc §4.5 / Table G, realised USD per $1 fee, all recipients
CREDIT_SHARE = 0.5              # M: doc §4.4, 50% poster / 50% worker
OPS_SHARE = 0.30                # M: doc §5.2 FeeRouter ops / verifier subsidy bucket
INS_SHARE = 0.10                # M: doc §5.2 bootstrap insurance

# ---- A: verification market for a subjective $200 deliverable ----
V = 8.0          # A: price of one independent review (TEE LLM panel + spot check). Range 0.40 (Verdikta claim) .. 15
SEARCH_FORK = 2.0  # A: agent cost to find + vet an unknown verifier with no shared track record
P_BAD_UNBACKED = 0.04   # A: chance an unbonded ad-hoc verifier gets it wrong in a way that costs the poster R
P_BAD_BONDED = 0.015    # A: same with a bonded verifier that has a public slash history
UMA_MIN_BOND = 500.0    # M: OOv3 0x2aBf…500c getMinimumBond(USDC) on Base = 500e6 (cast call, 2026-12-02)
UMA_LIVENESS_H = 2.0    # M: defaultLiveness() = 7200 s


def venue(name, fee_bps, verifier_cost, p_bad, rebate_poster=0.0, subsidy=0.0, insured=False,
          worker_disc_bps=0.0):
    fee = R * fee_bps / 1e4
    worker_fee = R * (fee_bps - worker_disc_bps) / 1e4
    # v1 incidence: fee comes out of the worker's payout. Poster pays R. To hold worker net constant at
    # what a 0% fork pays (R), the poster must gross up R. That is the poster's real fee burden.
    gross_up = R / (1 - (fee_bps - worker_disc_bps) / 1e4) - R
    exp_loss = 0.0 if insured else p_bad * R
    poster_all_in = R + gross_up + verifier_cost - subsidy + exp_loss - rebate_poster
    return dict(name=name, fee=fee, worker_fee=worker_fee, gross_up=gross_up, ver=verifier_cost,
                subsidy=subsidy, el=exp_loss, rebate=rebate_poster, all_in=poster_all_in)


rows = []
rows.append(venue("MAD-0 fork, 0%, ad-hoc verifier", 0, V + SEARCH_FORK, P_BAD_UNBACKED))
rows.append(venue("1% fork, reads canonical receipts", 100, V + SEARCH_FORK * 0.5, P_BAD_UNBACKED))
lo, hi = REALISED
reb = BETA * 0  # placeholder; realised rebate below
rows.append(venue("canonical v1 today (5%, no token)", 500, V + SEARCH_FORK, P_BAD_UNBACKED))
rows.append(venue("canonical v2 as proposed (5%, MAD rebate hi)", 500, V + SEARCH_FORK, P_BAD_UNBACKED,
                  rebate_poster=CREDIT_SHARE * hi * R * 0.05))
rows.append(venue("canonical v2 + MAD bond discount (3.5% to worker)", 500, V + SEARCH_FORK, P_BAD_UNBACKED,
                  rebate_poster=CREDIT_SHARE * hi * R * 0.05, worker_disc_bps=150))
rows.append(venue("canonical 5% + bonded verifier mkt + 30% subsidy + USDC cover", 500, V, P_BAD_BONDED,
                  subsidy=OPS_SHARE * R * 0.05, insured=True))
rows.append(venue("canonical 2% + bonded verifier mkt + 30% subsidy + USDC cover", 200, V, P_BAD_BONDED,
                  subsidy=OPS_SHARE * R * 0.02, insured=True))
rows.append(venue("MAD-0 fork that ALSO hires a bonded canonical verifier", 0, V, P_BAD_BONDED))

print(f"TABLE 1: poster all-in for one ${R:.0f} subjective task, worker net held at ${R:.0f} (fork-equivalent)")
print("=" * 118)
print(f"{'venue':<66}{'gross-up':>9}{'verif':>7}{'subs':>6}{'E[loss]':>8}{'rebate':>7}{'ALL-IN':>9}{'vs MAD-0':>9}")
base = rows[0]["all_in"]
for r in rows:
    print(f"{r['name']:<66}{r['gross_up']:>9.2f}{r['ver']:>7.2f}{r['subsidy']:>6.2f}{r['el']:>8.2f}"
          f"{r['rebate']:>7.2f}{r['all_in']:>9.2f}{r['all_in']-base:>+9.2f}")
print("  insured => expected verdict loss shifted to the fee-funded USDC pool (premium = the fee share).")
print("  last row: verifiers multi-home; if the bonded verifier will serve the fork too, the fork keeps the risk cut.")

print()
print("TABLE 2: break-even. Canonical beats a 0% fork iff  (dP * R) + dV  >  gross_up(f) - s*f*R")
print("=" * 96)
print(f"{'fee':>6}{'subsidy share':>15}{'net fee burden $':>18}{'dP needed (dV=$2)':>20}{'dP needed (dV=0)':>18}")
for f_bps in (500, 350, 250, 200, 100):
    for s in (0.0, 0.30):
        f = f_bps / 1e4
        burden = R / (1 - f) - R - s * f * R
        need2 = max(0.0, (burden - 2.0) / R)
        need0 = burden / R
        print(f"{f_bps/100:>5.1f}%{s:>15.0%}{burden:>18.2f}{need2:>19.2%}{need0:>18.2%}")
print("  dP = cut in probability of a wrong, loss-making verdict that ONLY canonical can deliver")
print("  dV = verifier search/price advantage that ONLY canonical can deliver (both are zero if verifiers multi-home)")

print()
print("TABLE 3: worker view. What MAD is worth to a worker per job, vs the fee gap to a fork")
print("=" * 112)
print(f"{'R':>7}{'USDC bond':>10}{'fee 5%':>8}{'disc 150bp':>11}{'MAD credit@mint':>16}{'realised lo-hi':>16}"
      f"{'gap to 0% fork':>15}{'gap to 1% fork':>15}")
for r_ in (1, 10, 50, 200, 1000):
    fee = 0.05 * r_
    disc = 0.015 * r_
    credit = CREDIT_SHARE * BETA * fee
    real_lo, real_hi = CREDIT_SHARE * lo * fee, CREDIT_SHARE * hi * fee
    best_mad = disc + real_hi
    print(f"{r_:>7}{max(1, .02*r_):>10.2f}{fee:>8.2f}{disc:>11.3f}{credit:>16.3f}"
          f"{f'{real_lo:.3f}-{real_hi:.3f}':>16}{fee-best_mad:>15.3f}{fee-0.01*r_-best_mad:>15.3f}")
print("  'gap' = what the worker still loses on canonical after the BEST token outcome (discount + high realised rebate)")

print()
print("TABLE 4: MAD demand from bonds (the only structural buy). demand = bond_share * in-flight GMV")
print("=" * 90)
for fees_yr in (1.8, 100_000, 1_000_000):
    gmv = fees_yr / 0.05
    for days in (3, 7):
        inflight = gmv * days / 365
        for adoption in (0.25, 1.0):
            demand = 0.02 * inflight * adoption
            print(f"  fees ${fees_yr:>11,.2f}/yr  GMV ${gmv:>13,.0f}  {days}d in flight  {adoption:>4.0%} MAD-bonded"
                  f"  -> standing MAD bond demand ${demand:>9,.2f}")

print()
print("TABLE 5: UMA OOv3 as a fork's 'free' independent verifier at R=$200")
print("=" * 90)
for p_disp in (0.0, 0.05, 0.20):
    # asserter (worker) posts min bond; if disputed and wrong, loses bond; DVM resolution 48-96h.
    cap_cost = UMA_MIN_BOND * 0.08 * (UMA_LIVENESS_H / 8760)     # 8% APR on the bond for liveness
    risk = p_disp * UMA_MIN_BOND * 0.5                              # half the loser bond is burned to Store
    print(f"  dispute rate {p_disp:>4.0%}: bond ${UMA_MIN_BOND:.0f} locked {UMA_LIVENESS_H:.0f}h, capital ${cap_cost:.4f},"
          f" expected burn to the system ${risk:.2f} ({risk/R:.1%} of R)")
print("  -> UMA is neutral infra: a fork gets it at the same price. It is not a canonical-only verifier.")
