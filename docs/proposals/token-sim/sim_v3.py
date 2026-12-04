#!/usr/bin/env python3
"""MAD tokenomics v3 rev 2: verification sim (2026-12-03).

Every number in docs/proposals/archive/TOKENOMICS-v3-RND.md sections 1-17 comes from here.
NOTE: T1-T9 model rev 2 (fee credit, global P0=$0.001, 10M/40M LP split) and are historical.
T11 models rev 3 (CURRENT, section 18): no credit, p0=$0.002, claims = reserve/p0 (5M at $10k), 45M ladder.
Canonical rev-3 constants live in FeeRouter.sol: P0=2000, ALLOC_CAP=10M, LP_TARGET=$10k.
Use T10-T13 for current numbers. Re-run: python3 sim_v3.py

Rev 1 of this file had two defects that rev 2 fixes (TOKENOMICS-v3 §14, C-1/C-2):
  - T1 credited 100% of the fee and spent it on the SAME bounty that earned it, so net fee was $0 and the
    "P&L 0" result was an artefact. The doc said 80%.
  - T2 used floor 24% over $250k fees; the doc said 20% over $2.5M GMV.

Tests
  T1  return per $1 of net fee to one contract playing every role (incl. credit resold via a broker)
  T2  credit rate vs cumulative Paid GMV (the decay the FeeRouter implements)
  T3  continuous poster: effective discount (credit earned on NET vs on GROSS)
  T4  redemption surge: verifier subsidy with and without the 50% per-fee redemption cap
  T5  retroactive allocation: rev 1 (20% pro rata) vs rev 2 (unreturned fee converts at p0)
  T6  genesis liquidity: pump cost / dump impact by LP USDC; single-sided ladder vs core only
  T7  burn yield with credit and unused-share routing
  T8  at the locked gate: launch reserve, credit outstanding, retro size
  T9  deterrent stake: the stake that makes a cheat -EV, and the demand it creates
"""
from math import sqrt

FEE = 500 / 10_000            # 5% max, admin down-only (locked 12-03)

# ---------------------------------------------------------------- rev 2 parameters (§5, §7)
R_MAX = 0.50                  # credit rate at G = 0, earned on NET fee
R_FLOOR = 0.20                # permanent floor
G_END = 2_500_000.0           # cumulative Paid GMV at which the floor is reached
S_SUB = 0.30                  # verifier subsidy share of net fee (Panel verdicts only), cap $1.50
SUB_CAP = 1.50
Q_REF = 0.10                  # integrator (referrer) share of net fee
C_CAP = 0.50                  # max share of any single fee that credit may cover
SUPPLY = 100_000_000
P0 = 0.001                    # genesis price, USDC per MAD (FDV $100k)
RETRO_CAP = 10_000_000        # retro bucket ceiling; unused part burns at genesis


def credit_rate(g):
    return R_MAX - (R_MAX - R_FLOOR) * min(max(g, 0.0), G_END) / G_END


def t1():
    print("=" * 78)
    print("T1  one contract = funder + worker + Panel verifier + referrer: cash back per $1 net fee")
    print("=" * 78)
    print("  (credit valued at face: a broker can resell it by running a client's job through its")
    print("   address and charging less than the fee, so credit counts as cash-equivalent)")
    rows = [
        ("rev 1: credit 80% + subsidy 30%", 0.80, 0.30, 0.00),
        ("rev 2 at G=0: credit 50% + sub 30% + ref 10%", R_MAX, S_SUB, Q_REF),
        ("rev 2 at floor: credit 20% + sub 30% + ref 10%", R_FLOOR, S_SUB, Q_REF),
    ]
    for name, r, s, q in rows:
        back = r + s + q
        verdict = "FARM: profitable" if back > 1 else "loses"
        print(f"  {name:48s} back ${back:.2f}  margin {1 - back:+.2f}  {verdict}")
    print("  -> rev 1 is a 10%/cycle farm once credit is brokered. Invariant I-1: r + s + q <= 0.90.")
    print()


def t2():
    print("=" * 78)
    print("T2  credit rate vs cumulative Paid GMV (no timer)")
    print("=" * 78)
    for g in (0, 10_000, 100_000, 500_000, 1_000_000, 2_500_000, 10_000_000):
        print(f"  G = ${g:>11,}  ->  credit {credit_rate(g) * 100:5.1f}% of net fee")
    print(f"  cost for one actor to push G to the floor (grief early users): ${G_END * FEE:,.0f} of fees")
    print()


def t3_steady(r, earn_on_net=True, c=C_CAP, n=400):
    bal, nets = 0.0, []
    for _ in range(n):
        used = min(bal, c)
        bal -= used
        net = 1.0 - used
        bal += r * (net if earn_on_net else 1.0)
        nets.append(net)
    tail = nets[n // 2:]
    return sum(tail) / len(tail)


def t3():
    print("=" * 78)
    print("T3  continuous poster, fee = 1 per bounty: what they actually pay")
    print("=" * 78)
    for r in (0.80, R_MAX, R_FLOOR):
        a, b = t3_steady(r, True), t3_steady(r, False)
        print(f"  r={r:.2f}: earn on NET pays {a:.3f} (discount {1 - a:.1%}; r/(1+r) = {r / (1 + r):.1%})"
              f"   earn on GROSS pays {b:.3f} (discount {1 - b:.1%})")
    print("  -> rev 2 earns credit on net, so credit never earns credit.")
    print()


def t4():
    print("=" * 78)
    print("T4  redemption surge: $100 Panel bounty (fee $5), funder holds $50 of credit")
    print("=" * 78)
    for cap in (1.0, C_CAP):
        used = min(50.0, cap * 5.0)
        net = 5.0 - used
        sub = min(SUB_CAP, S_SUB * net)
        print(f"  per-fee redemption cap {cap:4.0%}: credit used ${used:.2f}  net ${net:.2f}  "
              f"verifier ${sub:.2f}  rest ${net - sub:.2f}")
    print("  -> uncapped, a fully-credited bounty pays its verifier $0 and buys back nothing.")
    print()


def t5():
    print("=" * 78)
    print("T5  retroactive allocation: what pre-launch fees buy")
    print("=" * 78)
    ext = 1_000.0
    for farm in (1_000.0, 10_000.0):
        share = farm / (farm + ext)
        tok = 0.20 * SUPPLY * share
        print(f"  rev 1 (20M pro rata, $0.01 p0): farmer ${farm:>6,.0f} net fee -> {tok / 1e6:4.1f}M MAD = "
              f"${tok * 0.01:>9,.0f} (x{tok * 0.01 / farm:.0f})  per-address cap: sybils make it free")
    for label, s, q in (("honest funder, own verifier", 0, 0), ("self-dealer w/ Panel sybil+referrer", S_SUB, Q_REF)):
        basis = 1 - R_MAX - s - q
        print(f"  rev 2 {label:36s}: $1 net -> credit {R_MAX:.2f} + cash {s + q:.2f} + "
              f"MAD@p0 {basis:.2f} = {R_MAX + s + q + basis:.2f}")
    print("  -> rev 2 returns exactly $1.00 at the genesis price. Any profit needs the market above p0:")
    print(f"     the reward working. Max ever bought this way: {RETRO_CAP / 1e6:.0f}M MAD = ${RETRO_CAP * P0:,.0f} at p0.")
    print()


class Pool:
    """Concentrated-liquidity pool; price = USDC per MAD; positions (pa, pb, L)."""

    def __init__(self, p, pos):
        self.p, self.pos = p, list(pos)

    def _L(self, lo, hi):
        return sum(L for a, b, L in self.pos if a <= lo * (1 + 1e-12) and b >= hi * (1 - 1e-12))

    def _edges(self):
        return sorted({x for a, b, _ in self.pos for x in (a, b)})

    def buy(self, usdc):
        out = 0.0
        while usdc > 1e-9:
            ups = [e for e in self._edges() if e > self.p * (1 + 1e-12)]
            if not ups:
                break
            nxt = ups[0]
            L = self._L(self.p, nxt)
            if L == 0:
                self.p = nxt
                continue
            need = L * (sqrt(nxt) - sqrt(self.p))
            if usdc >= need:
                out += L * (1 / sqrt(self.p) - 1 / sqrt(nxt)); usdc -= need; self.p = nxt
            else:
                sp = sqrt(self.p) + usdc / L
                out += L * (1 / sqrt(self.p) - 1 / sp); self.p = sp * sp; usdc = 0
        return out

    def sell(self, mad):
        got = 0.0
        while mad > 1e-9:
            dn = [e for e in self._edges() if e < self.p * (1 - 1e-12)]
            if not dn:
                break
            nxt = dn[-1]
            L = self._L(nxt, self.p)
            if L == 0:
                self.p = nxt
                continue
            need = L * (1 / sqrt(nxt) - 1 / sqrt(self.p))
            if mad >= need:
                got += L * (sqrt(self.p) - sqrt(nxt)); mad -= need; self.p = nxt
            else:
                sp = 1 / (1 / sqrt(self.p) + mad / L)
                got += L * (sqrt(self.p) - sp); self.p = sp * sp; mad = 0
        return got


def genesis(p0, usdc, ladder_mad, top=100.0, span=100.0):
    """Core: two-sided over [p0/span, p0*span], holding `usdc` below price. Ladder: MAD-only over [p0, p0*top]."""
    pa, pb = p0 / span, p0 * span
    L = usdc / (sqrt(p0) - sqrt(pa))
    pos = [(pa, pb, L)]
    core_mad = L * (1 / sqrt(p0) - 1 / sqrt(pb))
    if ladder_mad:
        a, b = p0, p0 * top
        pos.append((a, b, ladder_mad / (1 / sqrt(a) - 1 / sqrt(b))))
    return Pool(p0, pos), core_mad


def t6():
    LIQ = 50_000_000
    print("=" * 78)
    print(f"T6  genesis liquidity at p0 = ${P0} (FDV ${SUPPLY * P0:,.0f}); liquidity allocation {LIQ / 1e6:.0f}M MAD")
    print("=" * 78)
    print(f"  {'LP USDC':>9} {'core MAD':>9} {'USDC to pump 2x':>16} {'after 1M MAD dump':>18} {'after 5M dump':>14}")
    for usdc in (5_000, 10_000, 25_000, 50_000):
        pool, cm = genesis(P0, usdc, 0)
        L = pool.pos[0][2]
        pump = L * (sqrt(2 * P0) - sqrt(P0))
        d1 = Pool(P0, pool.pos); d1.sell(1e6)
        d5 = Pool(P0, pool.pos); d5.sell(5e6)
        print(f"  ${usdc:>8,} {cm / 1e6:>8.1f}M ${pump:>15,.0f} {d1.p / P0:>17.0%} {d5.p / P0:>13.0%}")
    usdc = 10_000
    _, cm = genesis(P0, usdc, 0)
    ladder = LIQ - cm
    with_l, _ = genesis(P0, usdc, ladder)
    core, _ = genesis(P0, usdc, 0)
    print(f"\n  chosen: ${usdc:,} USDC + {cm / 1e6:.1f}M MAD core, {ladder / 1e6:.1f}M MAD single-sided ladder [p0, 100 p0]")
    print(f"  {'net buy demand':>15} {'core only':>10} {'core+ladder':>12} {'MAD bought':>16} {'USDC locked in LP':>18}")
    for d in (10_000, 50_000, 250_000, 1_000_000):
        a = Pool(P0, core.pos); a.buy(d)
        b = Pool(P0, with_l.pos); out = b.buy(d)
        print(f"  ${d:>14,} {a.p / P0:>9.1f}x {b.p / P0:>11.1f}x {out / 1e6:>15.1f}M ${usdc + d:>17,}")
    print("  -> the ladder converts a demand spike into permanent locked depth instead of a candle early")
    print("     holders dump into. It costs no USDC and its proceeds never leave the pool.")
    print()


def t7():
    print("=" * 78)
    print("T7  burn yield = buyback share x 5% x (net/gross) x GMV / market cap")
    print("=" * 78)
    for gmv, cap in ((100_000, 100_000), (1_000_000, 1_000_000), (1_000_000, 10_000_000), (10_000_000, 10_000_000)):
        lo = 0.30 * FEE / (1 + R_FLOOR) * gmv / cap      # every share paid, all posters at the floor
        hi = 0.70 * FEE * gmv / cap                      # no Panel verdicts, no referrer, no credit
        print(f"  GMV ${gmv:>11,}/yr, cap ${cap:>11,}: {lo:6.2%} .. {hi:6.2%}")
    print("  formula to publish: yield = b x 5% x (net/gross) x GMV / cap, b in [0.30, 0.70] realised per period")
    print()


def t8():
    print("=" * 78)
    print("T8  at the locked gate: launch reserve, credit outstanding, retro (team-funded excluded)")
    print("=" * 78)
    for ext, team, panel, ref in ((1_000, 500, 0.10, 0.20), (5_000, 1_000, 0.20, 0.50)):
        net = ext + team
        sub = net * panel * S_SUB
        refp = net * ref * Q_REF
        reserve = net - sub - refp
        credit = net * R_MAX
        basis = ext * (1 - R_MAX) - ext * panel * S_SUB - ext * ref * Q_REF
        tok = basis / P0
        print(f"  ext ${ext:,} + team ${team:,} net: reserve ${reserve:,.0f}  credit liability ${credit:,.0f}  "
              f"retro {tok / 1e6:.2f}M MAD ({tok / SUPPLY:.2%}); burned unused {(RETRO_CAP - tok) / 1e6:.2f}M")
    print("  -> reserve USDC > retro value at p0 in every case: early users can always exit into it.")
    print()


def t9():
    print("=" * 78)
    print("T9  deterrent stake: S x P(caught) >= cheat gain  ->  S >= R / P(caught)")
    print("=" * 78)
    for R in (10, 100, 1_000):
        for pc in (0.5, 0.9):
            s_usd = R / pc
            print(f"  reward ${R:>5,}  P(caught) {pc:.0%}: stake ${s_usd:>6,.0f}  = {s_usd / P0 / 1e6:6.2f}M MAD at p0, "
                  f"{s_usd / (P0 * 10) / 1e6:5.2f}M at 10x p0")
    locked_frac = lambda open_gmv, ratio, cap: open_gmv * ratio / cap
    print("  demand sink = open staked bounty value x stake ratio. At $100k of open staked work, ratio 1.5:")
    for cap in (100_000, 1_000_000, 10_000_000):
        print(f"    cap ${cap:>11,}: {locked_frac(100_000, 1.5, cap):7.1%} of supply locked")
    print("  -> real at small caps, negligible at large ones. A demand sink, not a valuation thesis.")
    print()


def t10():
    print("=" * 78)
    print("T10 GMV needed for a 5%/yr burn yield (b = buyback share of net, net/gross = 1)")
    print("=" * 78)
    for cap in (1_000_000, 5_000_000, 10_000_000):
        for b in (0.30, 0.70):
            gmv = 0.05 * cap / (b * FEE)
            print(f"  cap ${cap:>11,}  b={b:.2f}: GMV ${gmv:>12,.0f}/yr = {gmv / 100:>9,.0f} $100 bounties "
                  f"or {gmv / 1000:>7,.0f} $1,000 bounties")
    print()


def t11():
    """rev 3 (Stephen 12-03): no credit. Pre-launch fee -> LP reserve; funder gets fee/P0 MAD. FDV $200k."""
    p0, LIQ = 0.002, 50_000_000
    print("=" * 78)
    print(f"T11 rev 3: fee-funded LP at p0 ${p0} (FDV ${SUPPLY * p0:,.0f}); claims = reserve / p0 (self-backed)")
    print("=" * 78)
    for R in (5_000, 10_000, 20_000):
        pool, cm = genesis(p0, R, LIQ - R / p0)
        L = pool.pos[0][2]
        pump = L * (sqrt(2 * p0) - sqrt(p0))
        w = Pool(p0, pool.pos); w.sell(1e6)
        a = Pool(p0, pool.pos); got = a.sell(R / p0)
        h = Pool(p0, pool.pos); h.sell(R / p0 / 2)
        b = Pool(p0, pool.pos); b.buy(50_000)
        print(f"  reserve ${R:>6,}: GMV to fill ${R / FEE:>9,.0f} | claims {R / p0 / 1e6:.1f}M | 2x ${pump:>6,.0f} | "
              f"1M dump {w.p / p0:4.0%} | all claims dump {a.p / p0:4.0%} (recover {got / R:.0%}) | half {h.p / p0:4.0%} | "
              f"$50k buy {b.p / p0:.1f}x")
    print("  (GMV to fill assumes no Panel/referral payouts; those lower the reserve per $ of fee)")
    print("  6 months after launch, reserve $10k, claims vest linearly, 50% of fees buy back + burn:")
    for gmv_m in (0, 20_000, 50_000, 100_000):
        row = []
        for sf in (1.0, 0.5):
            pool, _ = genesis(p0, 10_000, LIQ - 10_000 / p0)
            P = Pool(p0, pool.pos); burned = 0.0
            for _ in range(6):
                P.sell(10_000 / p0 / 6 * sf)
                burned += P.buy(gmv_m * FEE * 0.5)
            row.append(f"sell {sf:.0%}: {P.p / p0:4.0%} of p0, {burned / 1e6:.2f}M burned")
        print(f"    GMV ${gmv_m:>7,}/mo -> " + " | ".join(row))
    print("  -> a fee-only pool is a 53c-on-the-dollar exit if every early user sells at once, at ANY size;")
    print("     post-launch GMV of ~$50k/mo is what holds p0 against steady selling.")
    print()




def t12():
    """Reviewer-stake game theory (StakedPanel). Rational, fast agents; R = $100 bounty."""
    print("=" * 78)
    print("T12 reviewer stake: does it change any rational agent's best move?  (R = $100)")
    print("=" * 78)
    R, S, gas, sub = 100.0, 150.0, 0.01, 1.50
    # G1 equivocation: signer sells an accept sig to the worker and a reject sig to the poster.
    for pay in ("upfront", "conditional"):
        b = 20.0
        gain = 2 * b if pay == "upfront" else b          # conditional: only the winning side pays
        honest = b if pay == "conditional" else b        # selling one side only
        for slasher_cut in (0.0, 0.25):
            # who slashes? the losing buyer holds the conflicting sig. Burn-only: slashing pays it nothing.
            slasher_gain = slasher_cut * S - gas
            p_slash = 1.0 if slasher_gain > 0 else 0.0   # rational: slashes only if it pays
            ev = gain - p_slash * S
            print(f"  G1 equivocate, bribes {pay:11s}, slasher gets {slasher_cut:.0%}: "
                  f"slash credible={p_slash == 1.0!s:5s} EV ${ev:+7.2f} vs one-side ${honest:+.2f}"
                  f" -> {'equivocates' if ev > honest else 'does not'}")
    # G2 one-sided bribe: worker pays panel to accept junk. Stake is never slashable (consistent sigs).
    for stake in (0.0, S):
        bribe_cost_to_panel = 0.0                        # nothing on-chain happens to a consistent signer
        print(f"  G2 one-sided bribe to accept junk, stake ${stake:>5.0f}: panel loss ${bribe_cost_to_panel:.2f}"
              f" -> min bribe ~$0 + reputation; worker gain up to R-fee = ${R * 0.95:.0f}  (stake changes nothing)")
    # G3 honest reviewer economics with stake
    for days in (2, 10):
        apr = sub / S * 365 / days
        print(f"  G3 honest reviewer: ${sub:.2f} subsidy for ${S:.0f} locked {days}d -> {apr:.0%} APR "
              f"(but at $1 tickets subsidy is $0.015 -> no one stakes)")
    print("  -> equivocation is not a rational strategy when bribes are paid on outcome (agents can enforce")
    print("     that with escrow), and burn-only slashing is not credible anyway. The stake never changes the")
    print("     one move that matters (one-sided bribe). It adds capital lock-up and friction for honest agents.")
    print()


def t13():
    """Verifier menu vs fast rational agents. Junk bot claims everything, submits junk in ~6s."""
    print("=" * 78)
    print("T13 junk-bot EV per bounty: EV = p*(R - fee) - (1-p)*D,  p = P(junk gets paid)")
    print("=" * 78)
    R = 100.0
    fee = R * FEE
    for dpct in (0.02, 0.20, 0.50):
        D = max(1.0, dpct * R)
        estar = D / (R - fee + D)
        row = []
        for p in (0.0, 0.01, 0.05, 0.20):
            row.append(f"p={p:.0%}: ${p * (R - fee) - (1 - p) * D:+6.2f}")
        print(f"  deposit {dpct:4.0%} (D=${D:5.2f}) e*={estar:5.1%} | " + "  ".join(row))
    print("  where p comes from, by verifier:")
    print("    poster judges, poster online ...... p ~ 0  (rejecting costs the poster nothing extra, G-A)")
    print("    poster judges, poster session ends  p = 1  (silence pays, G-C) -> junk bot wins every one")
    print("    rule check + keeper calls reject .. p = 0  (reject is permissionless; poster need not be online)")
    print("    rule check, nobody calls reject ... p = 1  (silence pays)")
    print("    panel, honest + online ............ p ~ 0;  panel bribed by worker: p = 1 (poster's choice of panel)")
    print("  griefing (G-B): stranger junk-submits to destroy a poster's R: cost D, damage R  -> R/D = 1/dpct")
    for dpct in (0.02, 0.20, 0.50):
        print(f"    deposit {dpct:4.0%}: $1 of griefer money destroys ${1 / dpct:5.1f} of poster money")
    print()


if __name__ == "__main__":
    for t in (t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, t12, t13):
        t()
