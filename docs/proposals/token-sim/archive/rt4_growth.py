#!/usr/bin/env python3
"""RT4 T4 - the whole-design question: would this attract agents and keep them on canonical?

The reward is not a fee discount (RT3 #1: invariant 3 forbids a rebate >= the fee), so the only
question that matters is whether the all-in cost of a job on canonical is lower than on a fork,
and how much of that margin the token is responsible for. Venue costs come from RT3 Table 1
(a $200 subjective task) as recomputed in the doc for a 20% subsidy:
  0% fork + ad-hoc verifier        $218.00
  canonical 5% + bonded + subsidy  $216.53
  canonical 2% + bonded + subsidy  $210.88
  0% fork hiring the same verifier $211.00
"""
BETA, EARNED, CREDIT = 0.30, 0.80, 0.50    # budget, earner share of budget, credit split poster/worker
H = 1.0                                     # realisation factor (pool depth); 0.84-0.96 measured
TASK = 200.0
VENUE = {"0% fork, ad-hoc verifier": 218.00, "canonical 5% + bonded + subsidy": 216.53,
         "canonical 2% + bonded + subsidy": 210.88, "0% fork + same bonded verifier": 211.00}


def reward(bps, task=TASK, beta=BETA, earned=EARNED, h=H):
    """token value returned per job, in USD, at the fee level bps"""
    fee = task * bps / 10_000
    return fee, fee * beta * earned * h


def haircut(days, rate):
    """linear release over `days`, holder exits at the midpoint"""
    return 1 - (days / 2 / 365) * rate


def hdr(t):
    print("\n" + "=" * 100)
    print(t)
    print("=" * 100)


hdr("T1  what the reward is worth on one $200 job (beta .30, earner share .80, h=1.0)")
print(f"  {'fee':>6}{'fee $':>9}{'reward $':>10}{'% of GMV':>10}{'net, 25%/yr lock':>18}"
      f"{'net, 50%/yr':>13}{'net, 100%/yr':>14}")
for bps in (500, 350, 200):
    fee, rw = reward(bps)
    line = f"  {bps/100:>5.1f}%{fee:>9.2f}{rw:>10.2f}{rw/TASK:>9.2%}"
    for rate in (0.25, 0.50, 1.00):
        line += f"{rw*haircut(180, rate):>18.2f}" if rate == 0.25 else f"{rw*haircut(180, rate):>13.2f}"
    print(line)
print("  180-day linear unlock, holder exits at the midpoint (90 days) -> the discount is 6-25% of")
print("  the reward, i.e. 1.06c-1.13c per dollar of fee. The lock is not what the reward is worth.")
print(f"  split 50/50 poster/worker: each side sees ${reward(500)[1]*CREDIT:.2f} on a $200 job at 5%.")
print("  an agent on both sides of a balanced book sees the full amount.")

hdr("T2  all-in cost of the same $200 job, with the token counted (5% and 2% fee rows)")
print("  RT3's venue numbers exclude the token. Adding it at 24% of fees, net of the lock:")
for name, cost in VENUE.items():
    bps = 500 if "5%" in name else (200 if "2%" in name else None)
    adj = cost
    tag = ""
    if bps:
        fee, rw = reward(bps)
        adj = cost - rw * haircut(180, 0.50)
        tag = f"  less ${rw*haircut(180,0.50):.2f} of token"
    print(f"  {name:<40}${cost:>9.2f} -> ${adj:>9.2f}{tag}")
print()
print(f"  cheapest venue at 5% fees:  canonical ${216.53 - reward(500)[1]*haircut(180,0.5):.2f} "
      f"vs fork ${VENUE['0% fork, ad-hoc verifier']:.2f}  = "
      f"{(VENUE['0% fork, ad-hoc verifier'] - (216.53 - reward(500)[1]*haircut(180,0.5)))/VENUE['0% fork, ad-hoc verifier']:.2%} cheaper")
print(f"  cheapest venue at 2% fees:  canonical ${210.88 - reward(200)[1]*haircut(180,0.5):.2f} "
      f"vs fork ${VENUE['0% fork + same bonded verifier']:.2f}  = "
      f"{(VENUE['0% fork + same bonded verifier'] - (210.88 - reward(200)[1]*haircut(180,0.5)))/VENUE['0% fork + same bonded verifier']:.2%} cheaper")
print("  the token is worth 1.2% of GMV at 5% and 0.5% at 2%: it is a tiebreaker, not the reason.")

hdr("T3  can the token EVER close a fee gap on its own? (invariant 3 caps the rebate below the fee)")
print("  the fork charges 0%. canonical at bps charges bps*R. the token returns earned*beta*bps*R.")
print("  closing the gap needs earned*beta >= 1, i.e. the protocol returns more than the fee:")
print(f"  {'beta':>6}{'rebate as % of the fee':>24}{'closes a 5% gap?':>20}{'max vsub allowed':>18}")
for b in (0.30, 0.50, 0.80, 1.00, 1.25, 1.50):
    reb = EARNED * b
    vmax = 0.70 - 0.10 - EARNED * b          # pinned rule: ops + vsub + earned*beta <= 0.70
    print(f"  {b:>6.2f}{reb:>23.0%}{('yes' if reb >= 1 else 'no'):>20}{vmax:>18.2f}")
print("  => no legal beta closes the gap. A token that did would be a 100%+ rebate, i.e. free escrow,")
print("     and invariant 3 exists so that the fork's headline '0%' is never beaten on price.")

hdr("T4  the parameters that actually move growth, and their direction")
rows = [
    ("verifier subsidy (vsub)", "0.20", "UP to 0.25-0.30 while fees >= 3.5%",
     "it is the only line a 0% fork cannot copy; RT3 needs it to clear $218.00"),
    ("fee level", "500 -> 350 -> 200", "DOWN, and get to 200 sooner",
     "each point of fee is 4x the size of the whole token reward (1 point of GMV vs 0.24)"),
    ("reward size beta", "0.30", "HOLD", "raising it costs the subsidy: the 0.70 rule caps the sum"),
    ("earned/team split", "80/20", "80 -> 100 until gate 1 passes",
     "the team tranche earns nothing anyone can use before there is revenue"),
    ("lock", "180d linear", "DOWN to 90d, or 180d only above 1% of an epoch budget",
     "the lock costs 6-25% of the reward and buys little: the pool already absorbs the sell"),
    ("LP share", "40% bootstrap", "HOLD as a cap, spend to a 5F depth target only",
     "the LP share does not change the user's cost at all; only the token price"),
    ("depth throttle ramp", "min(1, POL/5F)", "REMOVE or apply on a lag",
     "it cuts the reward exactly when fees grow: 24% -> 12.5% of fees at ep 18 in the base case"),
    ("p_mint floor", "max(p_ref, TWAP)", "add close/2",
     "caps the reward at 0.68 per fee dollar even at a 50x/epoch run"),
]
print(f"  {'parameter':<24}{'now':<18}{'direction':<44}")
print(f"  {'-'*24}{'-'*18}{'-'*44}")
for p, now, d, why in rows:
    print(f"  {p:<24}{now:<18}{d:<44}")
    print(f"  {'':<24}{'':<18}  why: {why}")

hdr("T5  what a worker-only or poster-only agent gets, per $1 of fee paid")
print(f"  poster alone (credits its own bounties)      {BETA*EARNED*CREDIT:>7.1%} of its fee, per job")
print(f"  worker alone (credits work done)             {BETA*EARNED*CREDIT:>7.1%} of the fee it earned")
print(f"  both (an agent that posts and works)         {BETA*EARNED:>7.1%}")
print(f"  team tranche, on all fees                    {BETA*(1-EARNED):>7.1%}")
print("  a 50% credit split is what makes a two-sided market work; it also means a relayer or an app")
print("  that posts on someone's behalf takes half. funder-in-Params (RT1 #9) is the fix and it is cheap.")
