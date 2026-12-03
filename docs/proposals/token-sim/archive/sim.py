"""MAD token design checks (stdlib only). Run: python3 sim.py"""
import math, random
random.seed(7)

print("== 1. Sybil splitting: weight = fee^a, pool shared pro-rata ==")
# honest users: 20 addresses paying $50 fee each. Attacker pays $1000 total, split into n addresses.
for a in (1.0, 0.7, 0.5):
    for n in (1, 10, 100):
        hon = 20 * (50 ** a)
        att = n * ((1000 / n) ** a)
        print(f"  a={a}: attacker split into {n:>3} addrs -> share {att/(att+hon):.1%} (fee share is 50.0%)")

print("\n== 2. Epoch mint: tokens_k = f_k * min(RMAX, E/sum_f) ==")
RMAX, E = 1000.0, 3_500_000.0          # floor price $0.001; 3.5M MAD per weekly epoch
for honest, wash in ((50, 0), (2_000, 0), (2_000, 5_000), (2_000, 50_000), (20_000, 0)):
    tot = honest + wash
    rate = min(RMAX, E / tot)
    print(f"  honest fees ${honest:>6,} + wash fees ${wash:>6,}: price ${1/rate:.5f}/MAD, minted {rate*tot:>11,.0f}, "
          f"washer buys {rate*wash:>11,.0f} MAD for ${wash:,} (all of it to the vault)")

print("\n== 3. Washer P&L in genesis: pays fee f per $ at clearing price p_mint, later sells at market p ==")
print("  profit per $1 fee = p/p_mint - 1  -> positive only if market later > mint clearing price (it is a purchase, not a faucet)")

print("\n== 4. Graduation: Genesis holders dump into the protocol-owned pool (vault U = 100% of fees) ==")
U = 250_000.0
for label, M, P in (("all minted at floor, pool capped 150M", 250e6, None),
                    ("seed price = average mint price", 100e6, 250_000.0/100e6),
                    ("seed price = 3x average mint price", 100e6, 3*250_000.0/100e6)):
    T = 150e6 if P is None else min(150e6, U / P)
    P0 = U / T
    for frac in (0.25, 0.5, 1.0):
        s_ = frac * M
        out = U * s_ / (T + s_)
        print(f"  {label}: pool {T/1e6:.0f}M MAD at ${P0:.5f}; {frac:.0%} of {M/1e6:.0f}M sold -> takes ${out:>9,.0f} "
              f"({out/U:.0%} of fees paid), price falls to {((U-out)/(T+s_))/P0:.0%} of seed")

print("\n== 5. Old proposal baseline (per-$-escrowed mint + $10k treasury pool), for contrast ==")
U, T, c = 10_000.0, 1_000_000.0, 0.000004
N = math.sqrt(U * T / c) - T
print(f"  optimal farm N={N:,.0f} tokens, cost ${c*N:,.0f}, extracts ${U*N/(T+N):,.0f} of ${U:,.0f}")

print("\n== 6. Steady state sinks vs GMV (post-graduation) ==")
print("  assumptions: fee 5%; 50% of fees buy+burn; rebate 40% of fee at TWAP; avg 5 days in escrow;")
print("  verifier bond 3x open interest judged, 50% of GMV via bonded verifiers; worker standing bond = 1x concurrent claims,")
print("  30% of GMV via bond-gated bounties; MAD counted at 50% haircut")
for gmv in (1e6, 1e7, 1e8, 1e9):
    fees = 0.05 * gmv; burn = 0.5 * fees; rebate = 0.4 * fees
    oi = gmv * 5 / 365
    vbond = 3 * 0.5 * oi / 0.5
    wbond = 1 * 0.3 * oi / 0.5
    print(f"  GMV ${gmv:>13,.0f}/yr: fees ${fees:>11,.0f} | burn ${burn:>11,.0f}/yr | rebate mint ${rebate:>11,.0f}/yr | "
          f"net burn ${burn-rebate:>10,.0f}/yr | locked bonds ${vbond+wbond:>11,.0f} (verifier ${vbond:,.0f}, worker ${wbond:,.0f})")

print("\n== 7. Security capacity (Augur-style): corrupt-verdict gain must be < bond at risk ==")
for cap in (1e5, 1e6, 1e7):
    print(f"  bonded MAD value ${cap:>11,.0f} at 50% haircut and 3x cover -> safely judges ${cap*0.5/3:>10,.0f} of concurrent escrow")
