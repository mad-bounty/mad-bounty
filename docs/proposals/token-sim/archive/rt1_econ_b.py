#!/usr/bin/env python3
"""RT1 addendum: the mechanisms that decide the verdict.

T13 pump-then-sell neutrality (does manipulating the pool to sell your own emission pay?)
T14 the ratchet's permanent, non-emission payoff (bond + fee discount)
T15 the pool's structural price drift: how much external buying holds MAD flat
T16 relayer credit capture (50% of every fee's emission)
T17 multi-asset vault: what the contract actually does with a MAD deposit
"""
import math

P0 = 0.01
BETA = 0.5
SWAP = 0.003
MAX_STEP = 2.0


def hdr(t):
    print("\n" + "=" * 92)
    print(t)
    print("=" * 92)


def sell(x, y, dy):
    dy_eff = dy * (1 - SWAP)
    dx = x * dy_eff / (y + dy_eff)
    return x - dx, y + dy, dx


def buy(x, y, dx):
    dx_eff = dx * (1 - SWAP)
    dy = y * dx_eff / (x + dx_eff)
    return x + dx, y - dy, dy


# ---------------------------------------------------------------- T13
hdr("T13. Is 'pump the pool, then sell your own emission' profitable?")
X0, Y0 = 25_000.0, 25_000.0 / P0
F = 5_000.0
T = BETA * F / P0                       # 250,000 MAD the epoch mints at p_ref=$0.01
x, y, base = sell(X0, Y0, T)
print(f"  sell-only: {T:,.0f} MAD -> ${base:,.2f}   ({base/(BETA*F):.1%} of the ${BETA*F:,.0f} budget)")
for c in (1.5, 2.0, 4.0):
    dx = X0 * (math.sqrt(c) - 1)
    x1, y1, dy = buy(X0, Y0, dx)
    x2, y2, out = sell(x1, y1, T + dy)
    print(f"  pump {c:>3.1f}x (buy ${dx:>8,.0f}) then sell: net ${out - dx:>9,.2f}  "
          f"vs unpumped ${base:>8,.2f}  delta ${out - dx - base:>+8,.2f}")
print("  algebra: net pumped proceeds = [(X+dx)(T+dy) - dx(Y+T)]/(Y+T), and X*dy - dx*Y = -dx*dy,")
print("  so the dx*dy terms cancel exactly and net = X*T/(Y+T) = the unpumped proceeds. Cpmm round")
print("  trips are path independent: pumping to sell your own emission is neutral before fees and")
print("  strictly negative after them. The doc's conclusion is right; its stated reason is not.")

# ---------------------------------------------------------------- T14
hdr("T14. The ratchet's real payoff is not the emission at all. bond = D/p, and p only rises.")
print("  doc S4.7: 'the price used only ever overstates the token, so manipulation can make a bond")
print("  *bigger*, never smaller.'  But the token amount is D/p, so the bond's MARKET value is")
print("  D*mkt/p <= D and falls monotonically with p:")
for r in (1, 2, 4, 8, 16):
    print(f"    p_ref/mkt = {r:>3}: a $20 bond costs the worker ${20/r:>6.2f} of real USDC and "
          f"deters a ${1000:>4} escrow -> leverage {1000/(20/r):>7.0f}:1")
print("  the inequality is inverted. Overstating p can only ever SHRINK the bond.")
print()
print("  permanent payload #2 is the 150bps fee discount, which is unconditional and keyed to the")
print("  same p_ref. So after any sustained rally or any successful pump, revenue is 350bps forever.")
F_yr = 100_000.0
give_up = 0.30 * F_yr
print(f"    revenue $100k/yr -> $70k/yr. forgone ${give_up:,.0f}/yr, NPV@20% ${give_up/0.2:,.0f}")
print(f"    who captures it: the worker, because _accept pays worker = reward - fee + deposit")
print(f"    and the fee is 150bps smaller. At $2M/yr reward volume that is ${0.015*2e6:,.0f}/yr.")
print("  pump cost to ratchet p_ref by 8x (3 steps) on a $25k pool:")
steps = 3
for label, per_step in (("unwind at the top (fees only)", 2 * SWAP * X0 * (math.sqrt(2) - 1)),
                        ("price fully reverts (Table D IL)", X0 * (math.sqrt(2) - 1) ** 2 / math.sqrt(2))):
    cost = steps * per_step
    payback = cost / (0.015 * 2e6) * 12
    print(f"    {label:<34} ${cost:>8,.0f} for 3 steps -> payback {payback:>4.1f} months")
print("  and if the higher price simply STICKS the attacker keeps the tokens he bought, so the real")
print("  cost is bounded by the IL and is often zero. Payoff is permanent and uncapped in time.")

# ---------------------------------------------------------------- T15
hdr("T15. The fee-funded pool is a structural net seller. External buying needed to hold MAD flat.")
print("  per epoch, with F of fees, LP share 0.60, BETA 0.50, and every recipient selling:")
print("    dX = +0.60F (LP add) - 0.45F (sale proceeds) = +0.15F")
print("    dY = +0.60F/p (LP add) + 0.50F/p (sold tokens) = +1.10F/p")
print("    flat price needs dX = p*dY = 1.10F, so the deficit is 0.95F of NET EXTERNAL USDC per epoch.")
print(f"  {'F/epoch$':>10} {'external buy to hold flat':>27} {'% of reward volume':>19} {'per year$':>12}")
for F in (500, 5_000, 50_000):
    need = 0.95 * F
    print(f"  {F:>10,} {need:>27,.0f} {need/(F/0.05):>18.1%} {need*12:>12,.0f}")
print("  (reward volume = F/0.05 = 20F, so the requirement is a flat 4.75% of gross reward volume,")
print("   forever, with zero net external selling allowed to offset it)")
print("  the doc's Table G decline is not a stress case, it is the mechanism working as built.")
print()
print("  and that requirement is enormous relative to the token itself. At gate-1 volume:")
F = 100_000 / 12
float_yr = 0.5 * F / P0 * 12          # tokens emitted per year at p_ref=$0.01
print(f"    F=${F:,.0f}/epoch -> {0.95*F*12:,.0f}/yr of net external USDC needed")
print(f"    vs a float of {float_yr:,.0f} MAD = ${float_yr*P0:,.0f} at p_ref")
print(f"    i.e. net external buying of {0.95*F*12/(float_yr*P0):.0%} of the token's own market cap, per year, to be flat.")
print("  (the 90-day lock delays this by ~3 epochs; it does not change the steady-state flow)")

# ---------------------------------------------------------------- T16
hdr("T16. Credit follows msg.sender of post(), so the front end is a 50% toll booth on emissions.")
print("  'credit: 50% of each bounty's fee to its poster' and poster == msg.sender of post().")
print("  any relayer / paymaster / SDK / app that posts on a user's behalf is the agent, and takes")
print("  half of every fee's emission at zero cost and zero risk:")
for F in (5_000, 50_000):
    per_epoch = 0.25 * F
    print(f"    F=${F:>6,}/epoch -> relayer capture ${per_epoch:>7,.0f}/epoch of emission "
          f"(${per_epoch*12:>9,.0f}/yr at p_ref)")
print("  this is not sybil resistance, it is a toll: 25% of all fees' emission, forever, to whoever")
print("  owns the posting path. The team's own app and MCP server are that path.")

# ---------------------------------------------------------------- T17
hdr("T17. The merged spec never defines the multi-asset vault, and _accept is USDC-only.")
print("  v1 _accept: toWorker = reward - fee + deposit ; _pay(vault -> worker, toWorker)")
print("  with Asset.MAD, `claim` pulls MAD into the vault and `deposit` is a USDC number.")
print("    - the MAD is stranded in the vault (no path out), and")
print("    - the USDC payout is short by D, or takes D out of a vault holding no USDC -> owed[].")
print("  'the bond round-trips on Paid' (S4.7) is asserted. It is not specified, and the one")
print("  function that has to implement it is unit-blind.")

# ---------------------------------------------------------------- T18
hdr("T18. Fee-credit identity check: is there ANY path where credit is minted above fee paid?")
print("  credit is 'the fee actually paid', so the identity holds for: 500bps, 350bps, timeout,")
print("  reverse (charged once, credited once), sole participant, 100% credit via one contract.")
print("  the only over-credit found is bucket arithmetic, not fraud:")
print("    every $1 of fee mints 0.5/p earned + 0.2308/p team + 0.1154/p POL + 0.0577/p insurance")
print("    = 0.7692/p MAD per $1 of fee, of which 30.8% is the team's tranche on OTHER people's fees.")
print("  so the protocol mints 1.54 tokens of supply for every token an earner receives. That is a")
print("  real, quantified dilution of the earner's claim, and it is paid for by fee revenue only if")
print("  the fee revenue is real. The team tranche is minted against fees it may itself have paid.")
