#!/usr/bin/env python3
"""RT1: adversarial economic analysis of V2-TOKEN-UNIFIED-REDO.md.

Deliberately independent of sim_redo.py / pool_redo.py. Every table here is quoted in
research/RT1-economic.md. Where a number disagrees with the proposal, this script is the
authority and the proposal is wrong.

Run: python3 rt1_econ.py
"""
import math

# ---------------------------------------------------------------- design constants (doc §9)
SUPPLY = 1_000_000_000
EARNED_SH, TEAM_SH, POL_SH, INS_SH = 0.65, 0.20, 0.10, 0.05
BETA = 0.50                      # doc §4.4
P0 = 0.01                        # USDC per MAD
FEE_USDC_BPS = 500
FEE_MAD_BPS = 350
GAS_SELFDEAL = 0.0035            # R2, one-tx self-deal at R=$1
GAS_AT_100 = 0.0031
MAX_STEP = 2.0                   # p_ref may at most double per epoch
SEED_USDC = 25_000.0
SEED_MAD = 2_500_000.0
SWAP_FEE = 0.003                 # full-range CPMM, 30bps
DEFAULT_FEE_BPS = 500

# bucket mint per 1 token of "earned"
TEAM_PER_EARNED = 20 / 65
POL_PER_EARNED = 10 / 65
INS_PER_EARNED = 5 / 65
TOTAL_PER_EARNED = 1 + TEAM_PER_EARNED + POL_PER_EARNED + INS_PER_EARNED   # 1.5385


def hdr(t):
    print("\n" + "=" * 92)
    print(t)
    print("=" * 92)


# ============================================================ T1: the fee IS a mint price
hdr("T1. The fee is an uncapped primary sale at 2*p_mint.\n"
    "    pay f -> receive BETA*f/p_mint tokens  =>  cost per token = f / (BETA*f/p_mint) = p_mint/BETA = 2*p_mint")
print(f"  {'p_mkt/p_mint':>12} {'cost/MAD':>10} {'sale/MAD':>9} {'gross ret/$1':>13} {'net after 2% slip':>18} {'+gas@R=1k':>10}")
for ratio in (0.25, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 5.0, 10.0):
    gross = BETA * ratio                     # USD of MAD per USD of fee, at market
    net = BETA * ratio * (1 - 0.02)
    pnl1k = net - 1 - GAS_AT_100 / (1000 * 0.05)
    print(f"  {ratio:>12.2f} {2*P0:>10.4f} {ratio*P0:>9.4f} {gross:>13.3f} {net:>18.3f} {pnl1k:>10.3%}")
print("  break-even sale price = 2.00x p_mint (before slippage), 2.04x after 2% slippage.")
print("  the doc's 'no primary sale, nothing to arbitrage' (S4.3) is contradicted by S4.5: 2*p_mint IS a mint price.")

# ============================================================ T2: p_mint vs market, three regimes
hdr("T2. Does 'tokens are always minted at p >= market' hold?\n"
    "    p_mint(e) = p_ref set at close of e-1 = max(p_ref, min(TWAP, 2*p_ref))")
print("  a genuine ramp in the underlying, p_ref starts at market:")
print(f"  {'epoch':>6} {'mkt':>9} {'p_ref':>9} {'mint=mkt?':>10} {'mint/mkt':>9} {'farm realised/$1 fee':>22}")
p_ref, mkt = P0, P0
for e in range(7):
    p_mint = p_ref                                   # price carried into the epoch
    ratio = mkt / p_mint
    realised = BETA * ratio * (1 - 0.02)
    flag = "yes" if abs(ratio - 1) < 1e-9 else f"NO ({ratio:.2f}x)"
    print(f"  {e:>6} {mkt:>9.4f} {p_mint:>9.4f} {flag:>10} {ratio:>9.2f} {realised:>21.1%}")
    p_ref = max(p_ref, min(mkt, MAX_STEP * p_ref))   # ratchet at close (TWAP~mkt in a ramp)
    mkt *= 3.0                                       # +200%/epoch: a normal new-token month
print("  => in any regime where the market outruns 2x/epoch the mint price is BELOW market,")
print("     the minter is buying below market, and the farm is profitable AT MINT with no waiting.")

# ============================================================ T3: CPMM realism for the realised rebate
def cpmm_sell(x, y, dy, fee=SWAP_FEE):
    dy_eff = dy * (1 - fee)
    dx = x * dy_eff / (y + dy_eff)
    return x - dx, y + dy, dx


def cpmm_buy(x, y, dx, fee=SWAP_FEE):
    dx_eff = dx * (1 - fee)
    dy = y * dx_eff / (x + dx_eff)
    return x + dx, y - dy, dy


def epoch_sim(F, beta=BETA, lp_share=0.60, burn=0.0, seed=SEED_USDC, epochs=36,
              pin_ref_to_market=True, fixed_ref=None):
    """Steady F per epoch. Sells every emission immediately. Returns realised $ per $1 of fee."""
    x, y = seed, seed / P0
    p_ref = P0
    total_got = 0.0
    for _ in range(epochs):
        price = x / y
        p_mint = max(p_ref, min(price, MAX_STEP * p_ref)) if pin_ref_to_market else fixed_ref
        add_x = lp_share * F
        x, y = x + add_x, y + add_x / price
        if burn:
            x, y, _ = cpmm_buy(x, y, burn * F)
        tok = beta * F / p_mint
        x, y, got = cpmm_sell(x, y, tok)
        total_got += got
        if pin_ref_to_market:
            p_ref = max(p_ref, min(price, MAX_STEP * p_ref))
    return total_got / (epochs * F), x / y, x


hdr("T3. Realised USDC per $1 of fee, CPMM, every recipient dumps. The doc's '11-47%' (Table G)\n"
    "    is an artefact of minting at a p_ref the market had already fallen below, not of pool depth.")
print(f"  {'F/epoch$':>10} {'p_ref':>16} {'realised/$1 fee':>16} {'end price':>10} {'end POL$':>10}")
for F in (500, 5_000, 50_000):
    r1, p1, x1 = epoch_sim(F, pin_ref_to_market=True)
    print(f"  {F:>10,} {'tracks market':>16} {r1:>15.1%} {p1:>10.5f} {x1:>10,.0f}")
for F in (500, 5_000, 50_000):
    r2, p2, x2 = epoch_sim(F, pin_ref_to_market=False, fixed_ref=P0)
    print(f"  {F:>10,} {'pinned at $0.01':>16} {r2:>15.1%} {p2:>10.5f} {x2:>10,.0f}")
print("  the pinned rows reproduce pool_redo's 17-40%. The gap is the p_ref/market ratio, i.e.")
print("  minting at a reference the market already broke, NOT thin liquidity.")

# ============================================================ T4: team self-deal ledger
hdr("T4. Team wash-trade ledger, per $1 of fee. ops and insurance return to the team; 60% is locked POL.\n"
    "    Team = sole participant of the epoch (fees dominated by itself), so it takes the whole earned bucket.")
print(f"  {'item':<46} {'USD per $1 fee':>15}")
rows = [
    ("paid in (fee)", -1.0),
    ("ops 30% -> team-controlled", 0.30),
    ("insurance 10% -> team-controlled reserve", 0.10),
    ("POL 60% -> locked forever (l_p value to team)", 0.0),
    ("earned tokens 0.5/p * p * x", None),
    ("team tranche 20/65 of earned * p * x", None),
]
for label, v in rows:
    if v is not None:
        print(f"  {label:<46} {v:>15.2f}")
print(f"  {'earned + tranche at x of p_ref (x = realised frac)':<46}")
for x in (0.35, 0.50, 0.878, 0.918, 0.95, 1.00):
    tok = (BETA + BETA * TEAM_PER_EARNED) * x
    pnl_team = 0.40 + tok - 1.0
    pnl_out = BETA * x - 1.0
    print(f"    x={x:<5.3f} tokens {tok:>6.3f}   team P&L {pnl_team:>+7.3f}   outsider P&L {pnl_out:>+7.3f}")
print(f"  team break-even x* = (1 - 0.40) / (0.5 * (1 + 20/65)) = {(1-0.40)/(BETA*(1+TEAM_PER_EARNED)):.4f}")
print(f"  outsider break-even x* = 1 / 0.5 = {1/BETA:.2f}  (unreachable: x <= 1)")
print("  => the team's discount is 40 points of fee. It needs a pool ~11x the epoch's emission")
print("     to clear break-even; the outsider can never get there at any depth.")
S = BETA  # emission in USD per $1 of fee
for x_target in (0.70, 0.878, 0.918):
    print(f"    realised x={x_target:.3f} needs POL/emission >= {x_target/(1-x_target):.2f}x "
          f"i.e. POL >= {x_target/(1-x_target)*BETA:.2f} epochs of fees")

# ============================================================ T5: at gate-1 volume
hdr("T5. The team faking gate 1 (fee run-rate >= $100k/yr) and the P&L of doing it")
gate1_fee_yr = 100_000.0
for feebps, label in ((500, "USDC bond 5.0%"), (350, "MAD bond 3.5% (after one ratchet)")):
    fee_per_dollar_reward = feebps / 10_000
    vol_needed = gate1_fee_yr / fee_per_dollar_reward
    n_bounty = vol_needed / 25_000                     # at the v2 level-2 cap of $25k
    print(f"  fee {label:<34} self-dealt volume ${vol_needed:>12,.0f}/yr  = {n_bounty:>5.0f} bounties of $25k/yr"
          f"  = {n_bounty/12:>4.2f}/mo")
print(f"  gas for that: {n_bounty:.0f} tx * ${GAS_SELFDEAL} = ${n_bounty*GAS_SELFDEAL:.2f}/yr  (irrelevant)")
print("  a *run-rate* is a rate: one month of $8,333 of fees prints a $100k/yr run-rate.")
F_month = gate1_fee_yr / 12
r, price, pol = epoch_sim(F_month, epochs=1)
print(f"  one month at F=${F_month:,.0f}: realised x = {r:.3f}  (emission ${BETA*F_month:,.0f} into ${pol:,.0f} POL)")
pnl = 0.40 + (BETA + BETA * TEAM_PER_EARNED) * r - 1.0
print(f"  team net on that month: ${pnl*F_month:+,.0f} on ${F_month:,.0f} of fees "
      f"({pnl:+.1%}), + ${0.60*F_month:,.0f} of permanently locked POL")
print(f"  an OUTSIDER doing the same: ${(BETA*r-1)*F_month:+,.0f} ({BETA*r-1:+.1%})")
print("  => faking gate 1 costs the team ~0 to +, and costs an outsider ~-50%. The gate is not evidence.")

# ============================================================ T6: gates 2 and 3
hdr("T6. Gate 2 (10 posters, 20 workers, half not us) and gate 3 (50% of volume via level>=1)")
print(f"  R2 measured price of one fake settled receipt, one tx, R=$1: ${0.0535}")
print(f"  30 distinct addresses * ${0.0535} = ${30*0.0535:.2f}  (plus ~$0.01 to fund 30 EOAs)")
print("  gate 3: 'level 1' = an allowlisted rule adapter. Route your own self-deals through `Fallback`")
print("          and the share is 100% at zero cost. Both gates are decoration; only gate 4 (a $25k")
print("          cheque) is a real constraint, and it is a spend, not a signal.")

# ============================================================ T7: bond deterrence collapse
hdr("T7. MAD bond = minDeposit(R)/p_ref. p_ref is up-only, so the bond's USD value only falls.")
print(f"  {'p_ref/mkt':>10} {'bond as % of face':>18} {'cost to abandon a $1k bounty':>30} {'poster at risk':>15}")
for ratio in (1, 2, 4, 8, 16, 32, 100):
    face = max(1.0, 0.02 * 1000)                 # minDeposit for R=$1000
    cost = face / ratio
    print(f"  {ratio:>10} {100/ratio:>17.1f}% {cost:>29.2f} {1000.0:>15,.0f}")
print("  a bonded worker who junk-submits and eats a BURN destroys R (the poster's escrow) at a cost")
print("  of D*(mkt/p_ref). At p_ref/mkt = 8 the ratio is 125:1 against the poster.")
print("  and the *fee discount* attached to the same bond is unconditional and permanent:")
print(f"  {'F/yr$':>10} {'revenue at 500bps':>18} {'at 350bps':>12} {'given up/yr':>13} {'NPV @20%':>10}")
for F_yr in (25_000, 100_000, 1_000_000):
    g = 0.30 * F_yr
    print(f"  {F_yr:>10,} {F_yr:>18,} {0.70*F_yr:>12,.0f} {g:>13,.0f} {g/0.20:>10,.0f}")
print("  cost of the pump that unlocks it forever (full-range CPMM, $25k depth, 2x step, held to revert):")
for X in (25_000, 100_000):
    for c in (2, 4):
        il = X * (math.sqrt(c) - 1) ** 2 / math.sqrt(c)
        roundtrip = 2 * SWAP_FEE * X * (math.sqrt(c) - 1)
        print(f"    POL ${X:>7,} c={c}: hold-to-revert ${il:>8,.0f} | momentary round-trip ${roundtrip:>6,.0f}")
print("  payback on a $9.1k 3-step pump (8x) against a 30% cut of $100k/yr revenue: "
      f"{9100/(0.30*100_000)*12:.1f} months")

# ============================================================ T8: manipulation cost, correctly
hdr("T8. The doc's Table D ($3,000 per 2x) is the wrong number for a TWAP pump.\n"
    "    Table D = buy, HOLD, price fully reverts = impermanent loss of a passive LP.")
X = 25_000.0
for c in (1.5, 2, 4):
    dx = X * (math.sqrt(c) - 1)
    il = X * (math.sqrt(c) - 1) ** 2 / math.sqrt(c)
    print(f"  c={c}: notional to move ${dx:>8,.0f} | round-trip (unwind at the top) ${2*SWAP_FEE*dx:>6,.0f}"
          f" | hold-to-revert ${il:>8,.0f}")
print("  a 30-day TWAP needs the high price held, so the IL applies. A short/spot observation does not.")
print("  the security of the ratchet is therefore entirely a function of an UNPINNED parameter:")
for win, label in ((30*24*60, "30d"), (60, "60min"), (1, "spot at close")):
    cost = 2 * SWAP_FEE * X * (math.sqrt(2) - 1) * min(1.0, win/(30*24*60)) + \
           (X * (math.sqrt(2)-1)**2/math.sqrt(2)) * min(1.0, win/(30*24*60))
    print(f"    TWAP window {label:>12}: cost of a 2x step ~ ${cost:>8,.0f}")
print("  'TWAP30' is never defined in the doc (30 days? 30 minutes?). A 50x error sits in that gap.")

# ============================================================ T9: insurance arbitrage
hdr("T9. Insurance bucket as a face-value redemption window for cheap MAD")
print("  release rule: 'only to top up a worker when a slashed verifier bond is short'.")
print("  attack: verifier and worker are the same owner. Bond V MAD bought on the market at m.")
print(f"  {'V face$':>9} {'mkt/p_ref':>10} {'bond cost$':>11} {'insurance pays':>15} {'profit$':>9}")
for V in (2_000, 8_000, 20_000):
    for ratio in (1.0, 0.25, 0.1):
        cost = V * ratio
        pay = V - cost
        print(f"  {V:>9,} {ratio:>10.2f} {cost:>11,.0f} {pay:>15,.0f} {pay:>9,.0f}")
print("  insurance inflow: 10% of fees (USDC) + 5/65*BETA of fees in tokens")
for F in (500, 5_000, 50_000):
    print(f"    F=${F:>6,}/epoch -> ${0.10*F:>7,.0f}/epoch USDC + ${INS_PER_EARNED*BETA*F:>7,.0f}/epoch in tokens")
print("  one self-arranged slash of a cheap bond drains many epochs of the reserve. The reserve is a")
print("  liability written at face value against an asset the protocol may have crashed.")

# ============================================================ T10: burn / LP MEV
hdr("T10. Predictable MEV: the per-settlement LP add and the post-bootstrap buy+burn")
print("  '_accept' -> onFee is called on EVERY accepted bounty, so the router trades per settlement,")
print("  in a transaction whose size is fully determined by the public `post` (reward x feeBps).")
for F_ep, X_pol in ((5_000, 25_000), (50_000, 100_000)):
    buy = 0.20 * F_ep
    impact = buy / (X_pol + buy)
    print(f"    F=${F_ep:>6,}/epoch, POL ${X_pol:>7,}: burn buy ${buy:>6,.0f} -> {impact:>5.1%} impact, "
          f"front-run capture ~${buy*impact/2:>6,.0f}/epoch (${buy*impact/2*12:>7,.0f}/yr)")
print("  and after any p_ref divergence the 60% LP route is priced off p_ref, not the pool:")
for ratio in (1.0, 2.0, 4.0):
    print(f"    p_ref/mkt = {ratio:>4.1f}: naive addLiquidity at p_ref mis-prices the deposit by "
          f"{(1-1/ratio):>5.1%} of its notional, or the slippage bound reverts and the try/catch")
print("    swallows it -> the USDC sits in the router with no accounting and no withdraw path.")

# ============================================================ T11: the price ceiling
hdr("T11. The standing sale caps MAD's price at 2*p_ref, and p_ref can only rise 2x/epoch.")
print("  if MAD trades at P > 2*p_mint, paying fees mints tokens below market. The arb is size-unbounded")
print("  (up to the 650M earned bucket) and needs no capital beyond the fee.")
print(f"  {'trade at':>9} {'vs p_mint':>10} {'arb profit per $1 of fee':>26} {'cap after 1 epoch':>19}")
for mult in (1.0, 2.0, 3.0, 5.0, 10.0):
    print(f"  {mult:>9.1f}x {mult:>10.1f} {BETA*mult-1:>25.1%} {MAX_STEP:>18.0f}x")
print("  so: holders are short a call at 2*p_ref, struck monthly, and the premium is paid to the")
print("  protocol as fees -- but the tokens are minted, so the supply overhang is permanent.")

# ============================================================ T12: cap/bucket sanity
hdr("T12. Bucket and cap arithmetic (checks the doc's supply claims)")
print(f"  total mint per 1 earned token = {TOTAL_PER_EARNED:.4f} tokens "
      f"(earned {1/TOTAL_PER_EARNED:.0%}, team {TEAM_PER_EARNED/TOTAL_PER_EARNED:.0%}, "
      f"POL {POL_PER_EARNED/TOTAL_PER_EARNED:.0%}, ins {INS_PER_EARNED/TOTAL_PER_EARNED:.0%})")
print(f"  earned bucket {EARNED_SH*SUPPLY:,.0f} MAD at p0=${P0} = ${EARNED_SH*SUPPLY*P0:,.0f} of emission, "
      f"needs ${EARNED_SH*SUPPLY*P0/BETA:,.0f} of lifetime fees")
print(f"  genesis seed: {SEED_MAD:,.0f} MAD + ${SEED_USDC:,.0f} = ${SEED_MAD*P0:,.0f} of value at p0 -> "
      f"p0 is exactly the seed ratio ({SEED_USDC/SEED_MAD:.4f})")
print(f"  if the seed is only 2.5M MAD but the pool must also absorb 10/65 of every mint, the POL")
print(f"  bucket is consumed {(POL_PER_EARNED*SUPPLY - SEED_MAD)/(POL_PER_EARNED*SUPPLY):.2%} at genesis.")
