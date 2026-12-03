#!/usr/bin/env python3
"""rev 4 of the MAD token. Every number in §4 and §10 of V2-TOKEN-UNIFIED-REDO.md is printed here.
Replaces sim_final.py as the source of truth.  Run: python3 sim_rev4.py

WHAT CHANGED FROM rev 3 (sim_final.py)

  BOOTSTRAP is a phase, not a fee-split variant. beta_boot = 1.25 with the 80/20 split, so the
  EARNER's slice is 0.80 x 1.25 = 1.00 of the fee they paid: paying a fee during bootstrap is a
  market-price purchase of MAD that the protocol refunds in tokens. Capped at 8,000,000 MAD and
  18 x 30d epochs, hard stop, pre-announced. Then beta = 0.30 permanently, once.

  Four things make beta > 1 work, in order of importance:

  1. THE SPLIT MUST FUND THE REBATE. Bootstrap routes LP 1.00 / everything else 0. The pool
     receives exactly $1.00 per $1.00 of fee while the earner's claim is $1.00 (0.80 x 1.25), so the
     pool can pay the rebate in full and no payer can be cash-positive. rev 3's 0.60 LP / 0.30 vsub
     pays a 1.00 rebate against 0.60 of inflow: unfunded at any real volume.
     THE MULTIPLIER AND THE SPLIT ARE ONE PARAMETER. beta x EARNED_SHARE is the rebate; the LP share
     is what can pay it. The design rule is  lp_share >= beta x EARNED_SHARE.

  2. SALE TIMING. A mint settles at the CLOSE of epoch e, so the tokens cannot be sold inside the
     epoch that priced them; the sim sells at the open of e+1. This removes the in-epoch drift rev 3
     paid to the seller (+1.7% of the fee at beta 0.30, and a doubling at beta 1.25).

  3. MINT FLOOR. During bootstrap p_mint >= close (no close/2 floor). A 2x discount is harmless at
     beta 0.30 (0.24 x 2 = 0.48 of the fee) and is a 2x profit at beta 1.25 (1.00 x 2 = 2.00).
     Steady state keeps close/2.

  4. THE 8,000,000 MAD CAP. It is the only limit on how much dilution one address can buy.

  Measured consequence: the outsider's recovery is bounded by what the pool received, so the wash is
  free but never profitable, and the loss GROWS with the size of the farm because the farmer's own
  sale is the slippage. The one free-money line is the 20% team tranche; TABLE C prices it.

ASSUMPTIONS (carried from sim_final.py): every earner sells everything immediately (worst case);
organic demand is a fixed multiple of fees; 0.3% swap fee; plain x*y CPMM; one 30-day epoch.
NOT modelled: the vest as a price impact. It is a discount on the farmer's PV, applied in TABLE E.
"""
import json
import math

P0 = 0.01
UP_CAP = 2.0
DOWN_STEP = 1.0 / 12.0
EARNED_SHARE = 0.80
TEAM_SHARE = 0.20
SUPPLY = 100_000_000
GENESIS_LP_MAD = 2_500_000
GENESIS_LP_USDC = 25_000
SWAP = 0.003

# ------------------------------------------------------------------ phase constants (immutable)
BOOT_CAP = 8_000_000        # MAD, total bootstrap issue (earned + team)
BOOT_EPOCHS = 18            # x 30d = 18 months, hard stop
GLIDE_EPOCHS = 3            # the ramp down, so the phase never ends on a cliff
BOOT = dict(name="bootstrap", beta=1.25, lp=1.00, ops=0.00, vsub=0.00, guar=0.00, burn=0.00,
            depth=None, unlock=90, floor=1.0)
GLIDE = dict(name="glide", beta=0.60, lp=0.80, ops=0.00, vsub=0.10, guar=0.00, burn=0.10,
             depth=2.5, unlock=90, floor=1.0)
STEADY = dict(name="steady", beta=0.30, lp=0.20, ops=0.10, vsub=0.30, guar=0.20, burn=0.20,
              depth=5.0, unlock=90, floor=0.5)

# ------------------------------------------------------------------ gate 2 (infrastructure)
G2_FEES_ANNUAL = 25_000     # external fee run-rate, trailing 90d x 4
G2_MIN_EPOCHS = 3           # 90 days since the first bootstrap mint
G2_RECORD_FEES = 1_000      # proxy for ">= 100 validation records from >= 10 addresses"
G2_LEVEL2 = 0.25            # share of settled volume judged by a level-2 bonded verifier


def next_ref(p_ref, twap):
    """p_ref: up <= 2x/epoch toward the pool, down <= 1/12 per epoch. Never up-only."""
    if twap == p_ref:
        return p_ref
    if twap > p_ref:
        return min(twap, UP_CAP * p_ref)
    return p_ref * (1 - DOWN_STEP)


def run(fees, organic, label="", epochs=36, verbose=(), force_boot=False, hold=False):
    """One scenario. Each epoch's phase is set by the stop conditions, never by the caller.
    hold=True: earners keep their tokens instead of selling (used to price the allocation)."""
    x, y = float(GENESIS_LP_USDC), float(GENESIS_LP_MAD)
    p_ref = P0
    boot_start = grad_at = None
    pol_at_boot_start = None
    cum_boot = 0.0
    earned_t = team_t = fees_t = seller_usdc = 0.0
    vsub_paid = guar_banked = burn_spent = 0.0
    earned_boot = team_boot = 0.0
    held_tokens = 0.0
    rows = []
    grad_reason = "ran to the end of the window"
    pending_idx, pending = None, 0.0

    def settle(idx, tok):
        nonlocal x, y, seller_usdc
        if tok <= 0:
            return
        dye = tok * (1 - SWAP)
        proceeds = x * dye / (y + dye)
        x -= proceeds
        y += tok
        seller_usdc += proceeds
        rows[idx]["proceeds"] = proceeds
        rows[idx]["h"] = proceeds / rows[idx]["earned_env"] if rows[idx]["earned_env"] else 0.0

    for e in range(epochs):
        F = float(fees[e])
        in_boot = grad_at is None
        in_glide = (grad_at is not None) and 0 <= (e - grad_at) < GLIDE_EPOCHS
        ph = BOOT if in_boot else (GLIDE if in_glide else STEADY)
        if in_boot and boot_start is None:
            boot_start = e
            pol_at_boot_start = x

        # ---- 0. last epoch's earners sell at this OPEN (a mint settles at the close, so it cannot
        #         be sold inside the epoch that priced it)
        if pending_idx is not None:
            settle(pending_idx, pending)
            pending_idx, pending = None, 0.0

        # ---- 1. the router routes the fee USDC
        p_open = x / y
        lp_usdc = ph["lp"] * F
        overflow = 0.0
        if ph["depth"] is not None:
            room = max(0.0, ph["depth"] * F - x)
            if lp_usdc > room:
                overflow, lp_usdc = lp_usdc - room, room
        dxe = lp_usdc * (1 - SWAP)
        dyb = y * dxe / (x + dxe)
        x += lp_usdc
        y -= dyb                              # single-sided: USDC in, MAD removed and locked forever
        b = ph["burn"] * F + overflow
        if b > 0:
            dxe = b * (1 - SWAP)
            dyb = y * dxe / (x + dxe)
            x += b
            y -= dyb
            burn_spent += b
        o = organic[e] * F
        if o > 0:
            dxe = o * (1 - SWAP)
            dyb = y * dxe / (x + dxe)
            x += o
            y -= dyb

        # ---- 2. mint price, read AFTER the epoch's own bid
        p_close = x / y
        twap = math.sqrt(p_open * p_close)    # time-weighted price of a log-linear path
        p_mint = max(p_ref, twap, ph["floor"] * p_close)

        ramp = 1.0
        if ph["depth"] is not None and F > 0:
            ramp = min(1.0, x / (ph["depth"] * F))
        budget = ph["beta"] * F * ramp
        tokens = budget / p_mint
        clipped = False
        in_alloc = in_boot or in_glide          # boot + glide share ONE 8M allocation budget
        if in_alloc and tokens >= BOOT_CAP - cum_boot:
            tokens, clipped = max(0.0, BOOT_CAP - cum_boot), True
            budget = tokens * p_mint

        vsub_paid += ph["vsub"] * F
        guar_banked += ph["guar"] * F

        sellers = tokens * EARNED_SHARE
        earned_env = budget * EARNED_SHARE
        earned_t += sellers
        team_t += tokens * TEAM_SHARE
        fees_t += F
        if in_alloc:
            cum_boot += tokens
            earned_boot += sellers
            team_boot += tokens * TEAM_SHARE

        rows.append(dict(e=e, phase=ph["name"], F=F, p_open=p_open, p_close=p_close, twap=twap,
                         p_ref=p_ref, p_mint=p_mint, ramp=ramp, budget=budget, tokens=tokens,
                         clipped=clipped, price=p_close, pol=x, earned_env=earned_env,
                         proceeds=0.0, h=0.0, in_boot=in_boot, lp_in=lp_usdc, org_in=o, burn=b))
        if e in verbose:
            r = rows[-1]
            print(f"    ep {e:>2} {ph['name'][:4]} F ${F:>10,.0f} open {p_open:7.4f} p_mint {p_mint:7.4f} "
                  f"mint {tokens:>9,.0f} close {p_close:7.4f} POL ${x:>10,.0f}")
        if hold:
            held_tokens += sellers
        else:
            pending_idx, pending = e, sellers
        p_ref = next_ref(p_ref, twap)

        # ---- 3. stop conditions (no discretion)
        if in_boot and not force_boot:
            n = e - boot_start + 1
            win = [r["F"] for r in rows[-3:]]
            run_rate = sum(win) * 4.0
            if clipped or cum_boot >= BOOT_CAP - 1e-6:
                grad_at, grad_reason = e, "cap 8,000,000 MAD"
            elif n >= BOOT_EPOCHS:
                grad_at, grad_reason = e, "18-month timer"
            elif (n >= G2_MIN_EPOCHS and run_rate >= G2_FEES_ANNUAL
                  and x >= 2.0 * sum(win) and fees_t >= G2_RECORD_FEES):
                grad_at, grad_reason = e, f"gate 2 (run-rate ${run_rate:,.0f}/yr)"

    if pending_idx is not None:
        settle(pending_idx, pending)

    glide_rows = [r for r in rows if r["phase"] == "glide"]
    glide_tokens = sum(r["tokens"] for r in glide_rows)
    glide_fees = sum(r["F"] for r in glide_rows)
    return dict(rows=rows, x=x, y=y, price=x / y, earned=earned_t, team=team_t, fees=fees_t,
                glide_tokens=glide_tokens, glide_fees=glide_fees,
                seller_usdc=seller_usdc, vsub=vsub_paid, guar=guar_banked, burn=burn_spent,
                p_ref=p_ref, boot_earned=earned_boot, boot_team=team_boot, held=held_tokens,
                boot_epochs=(0 if boot_start is None else
                             ((grad_at - boot_start + 1) if grad_at is not None else len(rows))),
                pol_start=pol_at_boot_start, grad_reason=grad_reason,
                boot_tokens=earned_boot + team_boot + glide_tokens,
                clipped_any=any(r["clipped"] for r in rows), label=label)


def hdr(t):
    print("\n" + "=" * 112)
    print(t)
    print("=" * 112)


def phase_stats(r, phase):
    rr = [x for x in r["rows"] if x["phase"] == phase]
    f = sum(x["F"] for x in rr)
    env = sum(x["earned_env"] for x in rr)
    pr = sum(x["proceeds"] for x in rr)
    return len(rr), f, env, pr, (pr / env if env else 0.0)


# ------------------------------------------------------------------ scenarios
BEAR = [2.0] * 36
BASE = [500 * (1.25 ** min(i, 20)) for i in range(36)]
BULL = [8_000 * (1.35 ** min(i, 24)) for i in range(36)]
K = dict(bear=0.0, base=0.10, bull=0.30)

hdr("TABLE A: three scenarios, 36 x 30d epochs. beta 1.25 -> 0.30 at the first stop condition.")
print("  bootstrap  beta 1.25  LP 1.00  ops 0    vsub 0   guar 0   burn 0    p_mint >= close    vest 90d")
print("  glide(3)   beta 0.60  LP 0.80  ops 0    vsub .10 guar 0   burn .10  p_mint >= close    vest 90d")
print("  steady     beta 0.30  LP 0.20  ops .10  vsub .30 guar .20 burn .20  p_mint >= close/2  vest 90d")
print("  splitting 80/20 in every phase. the rebate is beta x 0.80: 1.00 boot, 0.48 glide, 0.24 steady.")
res = {}
for name, fees in (("bear", BEAR), ("base", BASE), ("bull", BULL)):
    print(f"\n[{name}]  organic external buy = {K[name]} * F each epoch")
    r = run(fees, [K[name]] * 36, label=name, verbose={0, 4, 8, 9, 12, 18, 24, 30, 35})
    res[name] = r
    print(f"  bootstrap {r['boot_epochs']} epochs, stop = {r['grad_reason']}, "
          f"minted {r['boot_tokens']:,.0f} MAD = {r['boot_tokens'] / BOOT_CAP:.1%} of the 8M cap")
    print(f"  totals  fees ${r['fees']:,.0f}   earned {r['earned']:,.0f} MAD   team {r['team']:,.0f} MAD")
    print(f"  end     price ${r['price']:.5f}   POL ${r['x']:,.0f}   seller cash {r['seller_usdc'] / r['fees']:.1%} of fees")

hdr("TABLE A2: full 36-epoch trajectory, every epoch")
for name in ("base", "bear", "bull"):
    print(f"\n  [{name}]")
    print(f"    {'ep':>3} {'phase':<10} {'fees $':>11} {'p_mint':>10} {'mint MAD':>11} {'close':>10} {'POL $':>12} {'ramp':>5}")
    for r in res[name]["rows"]:
        print(f"    {r['e']:>3} {r['phase']:<10} {r['F']:>11,.0f} {r['p_mint']:>10.5f} {r['tokens']:>11,.0f} "
              f"{r['p_close']:>10.5f} {r['pol']:>12,.0f} {r['ramp']:>5.2f}")

hdr("TABLE B: the phase ledger. 'cash back' = USDC an earner realises per $1 of fee actually paid.")
print(f"  {'scenario':<9} {'boot ep':>7} {'boot fees $':>12} {'boot back':>10} {'glide back':>11} {'steady fees $':>15} {'steady back':>12} {'POL in -> out':>26}")
for name in ("bear", "base", "bull"):
    r = res[name]
    _, bf, benv, bpr, bh = phase_stats(r, "bootstrap")
    _, sf, senv, spr, sh = phase_stats(r, "steady")
    gn, gf, genv, gpr, gh = phase_stats(r, "glide")
    pol = f"${(r['pol_start'] or 0):,.0f} -> ${r['x']:,.0f}"
    print(f"  {name:<9} {r['boot_epochs']:>7} {bf:>12,.0f} {bpr / bf:>10.1%} "
          f"{(gpr / gf if gf else float('nan')):>11.1%} {sf:>15,.0f} {spr / sf:>12.1%} {pol:>26}")
print("  bootstrap target is 100%. what is missing is the earner's own price impact plus the 0.3% swap")
print("  fee -- the earner is paid in full at p_mint and loses only what its own sale costs the pool.")

hdr("TABLE C: farm ledger per $1 of fee. one contract = poster + worker + verifier, in one tx.")
print("  earner value = 0.80*beta at p_mint. h = USDC realised per $1 of that value.")
print(f"  {'scen':<6} {'phase':<10} {'beta':>5} {'h':>6} {'earner val':>11} {'realised':>9} {'outsider P&L':>13} {'team P&L':>10} {'outsider + 90d lock':>20}")
for name in ("bear", "base", "bull"):
    for pname in ("bootstrap", "glide", "steady"):
        n, f, env, pr, h = phase_stats(res[name], pname)
        if n == 0:
            continue
        ph = {"bootstrap": BOOT, "glide": GLIDE, "steady": STEADY}[pname]
        env_pf = env / f
        outsider = -1 + env_pf * h + ph["vsub"]
        # the team keeps BOTH slices of its own budget: 80% on the 90d earner schedule, 20% on a
        # 36-month linear vest (PV at a 20%/yr cost of capital over an 18-month midpoint = 0.760).
        budget_pf = env_pf / EARNED_SHARE
        pv_team = 1.0 / (1.20 ** 1.5)
        team = (-1 + EARNED_SHARE * budget_pf * h * (1 - 0.20 * ph["unlock"] / 365.0)
                + TEAM_SHARE * budget_pf * h * pv_team + ph["ops"] + ph["vsub"])
        pv = 1.0 - 0.20 * ph["unlock"] / 365.0
        lock = outsider * pv - outsider
        print(f"  {name:<6} {pname:<10} {ph['beta']:>5.2f} {h:>6.3f} {env_pf:>11.3f} {env_pf * h:>9.3f} "
              f"{outsider:>+13.3f} {team:>+10.3f} {outsider + lock:>+21.3f}")
print("  outsider = -1 (fee) + earner value x h + verifier subsidy (0 bootstrap, .30 steady).")
print("  team     = -1 + 0.8 x budget x h x PV(90d) + 0.2 x budget x h x PV(36mo) + ops + vsub.")
print("             the team is the only payer that captures BOTH slices of its own budget, so it is the")
print("             only line that can be positive in bootstrap. it is: the 20% tranche is a claim the team")
print("             did not have to buy. That is a real but PAPER gain -- see the closed-loop note below.")
print("  'incl. lock' prices the 90d vest at a 20%/yr cost of capital (4.9% of PV). the lock is SHORT")
print("  on purpose: a long lock is paid by the earliest adopters, who are the people this phase exists")
print("  to reward. 90d is the same in all three phases, so no phase transition penalises the past.")
print("  => bootstrap: outsider <= 0 at every size, and it gets worse as the farm gets bigger (TABLE D).")

hdr("TABLE D: a lone wash loop, bootstrap only, organic demand 0. does size help or hurt the farmer?")
print("  'hold' = the earner keeps the MAD (the allocation-capture question). 'sell' = it exits at once.")
print(f"  {'fee $/ep':>10} {'cap hit':>8} {'fees paid $':>12} {'MAD held':>12} {'cost/MAD':>9} {'vs p0':>7} {'sell: cash back':>16} {'sell: P&L':>11}")
CAPROWS = []
for F in (100, 500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000):
    hs = run([float(F)] * 18, [0.0] * 18, epochs=18, force_boot=True, hold=True)
    ss = run([float(F)] * 18, [0.0] * 18, epochs=18, force_boot=True, hold=False)
    cm = hs["fees"] / hs["held"] if hs["held"] else 0.0
    CAPROWS.append((F, hs, ss, cm))
    hit = next((r["e"] for r in hs["rows"] if r["clipped"]), None)
    print(f"  {F:>10,} {('ep ' + str(hit)) if hit is not None else 'no':>8} {hs['fees']:>12,.0f} "
          f"{hs['held']:>12,.0f} {cm:>9.5f} {cm / P0:>6.2f}x {ss['seller_usdc'] / ss['fees']:>16.1%} "
          f"{ss['seller_usdc'] / ss['fees'] - 1:>+11.1%}")
print("  cost/MAD = fees paid / MAD kept, i.e. the price a wash loop pays for its own allocation.")
print("  It converges on p_mint (the market) -- there is no discount. 'vs p0' < 1 means cheaper than")
print("  genesis; > 1 means the loop is paying above genesis, which is what a real buyer pays too.")
print("  'sell' is the exit: below 100% means the round trip loses money, and it loses MORE as the")
print("  farm grows, because the loop's own sale is the slippage. free, never profitable.")

hdr("TABLE E: appreciation. every earner is locked 90d in every phase, then linear.")
print("  P&L per $1 of fee = earner value x multiple x PV(lock) - 1, at a 20%/yr cost of capital.")
print(f"  {'phase':<10} {'vest':>6} {'multiple':>9} {'earner val/$fee':>17} {'at sale':>9} {'P&L/$fee':>10} {'whole-cap notional':>19}")
for pname, beta, unlock in (("bootstrap", BOOT["beta"], 90), ("glide", GLIDE["beta"], 90),
                            ("steady", STEADY["beta"], 90)):
    env = EARNED_SHARE * beta
    for M in (1.0, 3.0, 10.0):
        pv = 1.0 - 0.20 * unlock / 365.0
        print(f"  {pname:<10} {str(unlock) + 'd':>6} {M:>8.0f}x {env:>17.2f} {env * M * pv:>9.2f} "
              f"{env * M * pv - 1:>+10.2f} {BOOT_CAP * EARNED_SHARE * P0 * M:>19,.0f}")
print("  'whole-cap notional' = the earner slice of the cap (6,400,000 MAD) x p0 x M: the absolute")
print("  ceiling on what ONE address can extract if it captures 100% of the bootstrap earners' share.")
print("  It is paid by buyers at the sale price, not printed by the protocol, and it is bounded.")
print("  At 3x the bootstrap farmer nets +1.85 per $1 of fee; at 10x, +8.51. Those are the numbers to publish,")
print("  and they are a TRANSFER from buyers at $0.03 and $0.10, not a protocol liability.")

hdr("TABLE I: referral, keyed to a new address's FIRST fee payment. is it farmable?")
print("  design: referrer gets a share r of the referee's first fee, paid in MAD, drawn from the")
print("  bootstrap budget (not new supply), and only if the referee address has never paid a fee.")
print("  a self-referral is an address pair (A refers B, B pays its own first fee). the question is")
print("  whether the bonus exceeds the fee, because beta 1.25 already returns 1.00 of it.")
print(f"  {'r (share of 1st fee)':>22} {'self-referral P&L/$fee':>24} {'net if honest ':>16} {'farmable?':>10}")
for r in (0.0, 0.05, 0.10, 0.20, 0.25, 0.50, 1.00):
    # A refers B. B pays 1 fee: B recovers earner value (1.00 x h ~= 0.94 at small size).
    # A gets r in MAD, which A sells. both sell. total recovered = 0.94 + r*0.94.
    rec = 0.94 + r * 0.94
    pnl = rec - 1.0
    flag = "NO" if pnl <= 0 else ("yes" if pnl < 0.10 else "YES - broken")
    print(f"  {r:>22.2f} {pnl:>+24.3f} {pnl:>+16.3f} {flag:>10}")
print("  => the bonus must satisfy r < 1/0.94 - 1 = 6.4% to stay non-profitable for a self-referrer.")
print("     at r = 0.05 the farm nets -0.01 per $1 of fee: not profitable, but only just.")
print("  the REAL problem is not profit, it is that a 5% bonus turns one address's first fee into two")
print("  addresses' worth of claim on the 8M cap while buying nothing. a first-fee bonus pays for a")
print("  payment that would have happened anyway (the payer already gets 100% back), so it cannot move")
print("  behaviour on the margin. RECOMMEND: exclude. the 100% rebate IS the referral programme.")

hdr("TABLE J: who actually pays the 100% rebate. closed-loop accounting per scenario, bootstrap phase.")
print("  The rebate is not printed money and not a protocol liability: it is a claim on the pool that")
print("  the fee USDC funded. The pool pays it in USDC; the MAD it absorbs stays locked forever.")
print(f"  {'scen':<6} {'boot fees in $':>14} {'to pool $':>11} {'out to sellers $':>17} {'pool delta $':>13} {'% of fee recycled':>18}")
for name in ("bear", "base", "bull"):
    r = res[name]
    br = [x for x in r["rows"] if x["phase"] in ("bootstrap", "glide")]
    fin = sum(x["F"] for x in br)
    lp = sum(x["lp_in"] for x in br)
    out = sum(x["proceeds"] for x in br)
    print(f"  {name:<6} {fin:>14,.0f} {lp:>11,.0f} {out:>17,.0f} {lp - out:>13,.0f} {out / fin:>17.1%}")
print("  '% of fee recycled' is the honest headline: a bootstrap payer gets back that share of its fee")
print("  in USDC it can spend, and the rest of its value is MAD it still holds.")
print("  HONEST LIMIT: the pool delta is NEGATIVE in bear (-$2) and base (-$2,950, -14% of bootstrap")
print("  fees). the earner mints at p_mint and sells at the NEXT open, so in a rising phase it also")
print("  captures the appreciation, and the pool is the counterparty. That ~14% is not free: it is")
print("  repaid by steady-state routing, which puts LP .20 + burn .20 = 0.40 of every fee dollar in the")
print("  pool against a 0.21 earners' outflow. It is the price of a 100% rebate that is actually worth")
print("  100%, and it is the single number to watch after launch (see TABLE H and the doc's §4.7).")

hdr("TABLE F: cap, supply, and where each scenario stops.")
for name in ("bear", "base", "bull"):
    r = res[name]
    tot = GENESIS_LP_MAD + r["earned"] + r["team"]
    clip = next((x["e"] for x in r["rows"] if x["clipped"]), None)
    print(f"  {name:<5} bootstrap {r['boot_tokens']:>11,.0f} MAD ({r['boot_tokens'] / BOOT_CAP:5.1%} of cap)  "
          f"36ep earned {r['earned']:>11,.0f}  team {r['team']:>9,.0f}  total {tot:>11,.0f} = {tot / SUPPLY:.3%} of 100M")
    print(f"        stop: {r['grad_reason']}   cap-binding epoch: {clip if clip is not None else 'never'}")
print(f"  the 8M cap is worth ${BOOT_CAP * P0:,.0f} at p0. base case consumes "
      f"{res['base']['boot_tokens'] / BOOT_CAP:.1%} of it before gate 2 fires, so the TIMER ends")
print("  bootstrap in every plausible scenario and the cap only binds a wash loop. that is the design.")

hdr("TABLE G: gates, rev 4. every trigger is an explorer read on canonical storage.")
lifetime = 1.80
print("  LAUNCH GATE (stage 2 may ship) -- any ONE of A/B/C, AND the conjunction:")
print("    A  3 distinct external funders, each >= 1 Paid and >= $20 settled, rolling 90d")
print(f"       = ${3 * 20 * 0.05:.2f} of fees at the $1 floor; the barrier is three other people, not cost")
print(f"    B  $1,000 of external fees cumulative = {1_000 / lifetime:,.0f}x the ${lifetime:.2f} lifetime total")
print("       = $20,000 of GMV at 5%, or 500 conformance receipts at $2, or 200 x $100 bounties")
print("       -- reachable, and it is the same order as 60 hand-delivered offers at a 5% close rate")
print("    C  one external design partner in WRITING plus >= $500 of its own escrow settled")
print("       a letter is not a gate; a letter plus $500 of their money is")
print("    conj: v2 core >= 30d on mainnet, no fund-freeze, MADReceipts v2 records >= 95% of settlements")
print("  INFRASTRUCTURE GATE (all five; only exits bootstrap EARLY -- the timer stops it anyway):")
print(f"    $25,000/yr external fee run-rate (trailing 90d x 4) = {25_000 / lifetime:,.0f}x today")
print(f"    >= {G2_LEVEL2:.0%} of settled volume judged by a level-2 bonded verifier")
print("    POL >= 2x trailing-90d fees")
print("    >= 100 ERC-8004 validation records written by the canonical core, from >= 10 distinct addresses")
print("    >= 90 days since the first bootstrap mint")
print(f"  rev 2 shipped ONE gate of $100,000/yr = {100_000 / lifetime:,.0f}x today, with no second path,")
print("  and it gated a bootstrap tool on already having the usage the tool exists to create.")

hdr("TABLE H: rev 4 vs rev 3 on identical base-case fees, 36 epochs")
print(f"  base end price     rev 3 $0.39800  ->  rev 4 ${res['base']['price']:.5f}")
print(f"  base POL           rev 3 $419,430  ->  rev 4 ${res['base']['x']:,.0f}")
print(f"  base seller cash   rev 3 24.4%     ->  rev 4 {res['base']['seller_usdc'] / res['base']['fees']:.1%} of fees")
print(f"  base MAD minted    rev 3 2,709,642 ->  rev 4 {(res['base']['earned'] + res['base']['team']):,.0f}")
print("  rev 4 pays a 100% rebate for 9-18 epochs and ~21-24% forever. rev 3 paid ~21% throughout and")
print("  spent the difference on price. They are different products: rev 4 spends it on acquisition.")

print("\n" + json.dumps({k: {kk: v[kk] for kk in ("boot_epochs", "grad_reason", "boot_tokens", "earned",
                                                 "team", "fees", "seller_usdc", "price", "x",
                                                 "clipped_any")} for k, v in res.items()},
                       indent=1, default=float))
