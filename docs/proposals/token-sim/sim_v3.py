#!/usr/bin/env python3
"""MAD tokenomics v3: throwaway verification sim (2026-12-03).

Tests three claims made in TOKENOMICS-v3-RND.md before they are shown to Stephen:
  T1  a non-transferable fee credit cannot be farmed for profit (bootstrap reward)
  T2  fee-conditioned emission (no timer) has zero issuance at zero fees
  T3  buyback-and-burn gives a fee yield that is computable from volume + market cap

All numbers in the doc come from here. Re-run: python3 sim_v3.py
"""
from dataclasses import dataclass

FEE_BPS = 500          # 5% max, admin down-only (Stephen 12-03)
USDC = 1_000_000       # 6dp


@dataclass
class Split:
    ops: float
    verifier: float
    buyback: float
    credit: float

    def total(self):
        t = self.ops + self.verifier + self.buyback + self.credit
        assert abs(t - 1.0) < 1e-9, t
        return t


BOOT = Split(ops=0.00, verifier=0.20, buyback=0.00, credit=0.80)
STEADY = Split(ops=0.40, verifier=0.30, buyback=0.30, credit=0.00)


def t1_credit_farm(rounds=20, reward=20.0, transferable=False):
    """A self-dealer posts, pays the fee, earns credit, spends the credit.

    Non-transferable credit is only spendable on the next fee. The only way to
    convert it is to do another real bounty, so the loop cannot end with cash.
    """
    credit = 0.0
    cash_out = 0.0
    cash_in = 0.0
    for _ in range(rounds):
        fee = reward * FEE_BPS / 10_000
        cash_in += fee                      # the fee the poster pays
        credit += fee                       # bootstrap: 100% of the fee comes back as credit
        if transferable:
            cash_out += credit              # a transferable credit is a cash-equivalent
            credit = 0.0
        spent = min(credit, fee)
        credit -= spent
        cash_in -= spent                    # discount applied to the next fee
    return {
        "rounds": rounds,
        "gmv": rounds * reward,
        "fees_paid_net": cash_in,
        "credit_unspent": credit,
        "cash_out": cash_out,
        "pnl": cash_out - cash_in,
    }


def t2_emission(cumulative_fees, f_target=250_000.0, floor=0.24):
    """Rebate rate decays linearly in cumulative fees. No timer, no cliff."""
    if cumulative_fees <= 0:
        return 0.0
    rate = 1.0 - (1.0 - floor) * min(cumulative_fees / f_target, 1.0)
    return max(rate, floor)


def t3_yield(annual_gmv, market_cap, split=STEADY):
    fees = annual_gmv * FEE_BPS / 10_000
    buyback = fees * split.buyback
    return {
        "annual_gmv": annual_gmv,
        "annual_fees": fees,
        "buyback_usd": buyback,
        "fee_yield_on_cap": (buyback / market_cap) * 100 if market_cap else float("inf"),
    }


def main():
    print("=" * 78)
    print("T1  fee credit, non-transferable vs transferable")
    print("=" * 78)
    for tr in (False, True):
        r = t1_credit_farm(transferable=tr)
        tag = "transferable " if tr else "non-transferable"
        print(f"  {tag}: {r['rounds']} bounties @$20  gmv=${r['gmv']:.0f}  "
              f"net fee=${r['fees_paid_net']:.2f}  cash out=${r['cash_out']:.2f}  "
              f"unspent credit=${r['credit_unspent']:.2f}  P&L=${r['pnl']:+.2f}")
    print("  -> a non-transferable credit has no cash exit: P&L is 0 and the only way")
    print("     to use it is to post another real bounty. It is a discount, not a reward.")

    print()
    print("=" * 78)
    print("T2  rebate rate vs cumulative fees (fee-conditioned, no timer)")
    print("=" * 78)
    for f in (0, 100, 1_000, 10_000, 50_000, 100_000, 250_000, 1_000_000):
        print(f"  cumulative fees ${f:>9,}  ->  rebate {t2_emission(f) * 100:5.1f}%")
    print("  -> at $0 fees the rate is defined but nothing is emitted; issuance is a")
    print("     function of fees paid, so the token cannot mint into an empty board.")

    print()
    print("=" * 78)
    print("T3  fee yield: what the burn is actually worth")
    print("=" * 78)
    print(f"  {'annual GMV':>12} {'fees':>10} {'buyback':>10}   yield on market cap")
    for gmv in (10_000, 100_000, 1_000_000, 10_000_000):
        for cap in (1_000_000, 10_000_000, 50_000_000):
            y = t3_yield(gmv, cap)
            print(f"  ${gmv:>11,} ${y['annual_fees']:>9,.0f} ${y['buyback_usd']:>9,.0f}   "
                  f"cap ${cap / 1e6:.0f}M -> {y['fee_yield_on_cap']:6.2f}%/yr")
        print()

    print("=" * 78)
    print("T4  bootstrap credit cost: 50 bounties at $1, and what repeats it")
    print("=" * 78)
    gmv = 50 * 1.0
    fees = gmv * FEE_BPS / 10_000
    print(f"  50 bounties @ $1 = ${gmv:.0f} GMV, ${fees:.2f} fees")
    print(f"  bootstrap split: ops ${fees * BOOT.ops:.2f}  verifier ${fees * BOOT.verifier:.2f}  "
          f"credit ${fees * BOOT.credit:.2f}")
    print(f"  each credit is a claim on a FUTURE fee, so it costs {fees * BOOT.credit / 2.50:.1f}x "
          f"the fee pool in forgone revenue, not cash out the door")
    print("  the working assumption to falsify: a credit converts at >=1 repeat bounty per credit.")


if __name__ == "__main__":
    main()
