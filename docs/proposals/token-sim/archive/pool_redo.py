#!/usr/bin/env python3
"""Pool sustainability: do emission recipients drain the fee-funded POL?

Model per 30d epoch, CPMM full-range pool (x=USDC, y=MAD), 30bps:
 1. FeeRouter adds lp_share*F USDC + matching MAD (from POL bucket) at pool price  -> depth grows
 2. burn_share*F USDC buys MAD and burns it                                         -> buy pressure
 3. bond demand: workers buy MAD to bond = bond_share of fees' notional reward worth -> buy pressure
 4. recipients receive beta*F/p_mint tokens; sell_frac of them is sold this epoch    -> sell pressure
p_mint = max(P0, TWAP, 0.5*p_mint_prev)   (TWAP approximated by the epoch-start price)
"""
P0 = 0.01


def swap_y_for_x(x, y, dy, fee=0.003):
    dy_eff = dy * (1 - fee)
    dx = x * dy_eff / (y + dy_eff)
    return x - dx, y + dy, dx


def swap_x_for_y(x, y, dx, fee=0.003):
    dx_eff = dx * (1 - fee)
    dy = y * dx_eff / (x + dx_eff)
    return x + dx, y - dy, dy


def run(F, beta, lp, burn, seed_usdc, sell_frac=1.0, bond_buy_frac=0.0, epochs=36, verbose=False):
    x = seed_usdc
    y = seed_usdc / P0
    p_mint = P0
    realised_rebate = 0.0
    fees_total = 0.0
    for e in range(epochs):
        price = x / y
        p_mint = max(P0, price, 0.5 * p_mint)
        # 1. LP add at pool price
        add_x = lp * F
        x, y = x + add_x, y + add_x / price
        # 2. buy+burn
        if burn:
            x, y, _ = swap_x_for_y(x, y, burn * F)
        # 3. bond demand (USDC buying MAD, held as bonds = removed from float)
        if bond_buy_frac:
            x, y, _ = swap_x_for_y(x, y, bond_buy_frac * F)
        # 4. recipients sell
        tokens = beta * F / p_mint
        x, y, got = swap_y_for_x(x, y, tokens * sell_frac)
        realised_rebate += got
        fees_total += F
        if verbose and (e % 6 == 0 or e == epochs - 1):
            print(f"    ep {e:>2} price {x / y:>9.5f}  p_mint {p_mint:>8.5f}  pool USDC {x:>12,.0f}  "
                  f"rebate realised/fee this epoch {got / F:6.1%}")
    return x / y, x, realised_rebate / fees_total


print("=" * 100)
print("TABLE G: steady fees, all recipients sell immediately (worst case). 36 epochs.")
print("=" * 100)
print(f"  {'F/epoch':>9} {'beta':>5} {'LP':>5} {'burn':>5} {'seed$':>8} {'bond':>5} | {'end price':>10} "
      f"{'end pool$':>11} {'eff. rebate':>11}")
cases = [
    (5_000, 0.90, 0.60, 0.00, 25_000, 0.0),
    (5_000, 0.50, 0.60, 0.00, 25_000, 0.0),
    (5_000, 0.50, 0.60, 0.00, 25_000, 0.10),
    (5_000, 0.30, 0.60, 0.00, 25_000, 0.10),
    (5_000, 0.50, 0.30, 0.20, 25_000, 0.10),
    (50_000, 0.50, 0.60, 0.00, 25_000, 0.10),
    (50_000, 0.50, 0.30, 0.20, 25_000, 0.10),
    (500, 0.50, 0.60, 0.00, 25_000, 0.10),
    (500, 0.50, 0.60, 0.00, 0, 0.10),
]
for F, b, lp, bn, seed, bond in cases:
    try:
        pe, pool, rr = run(F, b, lp, bn, max(seed, 1.0), bond_buy_frac=bond)
        print(f"  {F:>9,} {b:>5.2f} {lp:>5.2f} {bn:>5.2f} {seed:>8,} {bond:>5.2f} | {pe:>10.5f} {pool:>11,.0f} {rr:>11.1%}")
    except ZeroDivisionError:
        print(f"  {F:>9,} {b:>5.2f} {lp:>5.2f} {bn:>5.2f} {seed:>8,} {bond:>5.2f} | collapsed")

print("\n  trace (F=$5k, beta .5, LP .6, seed $25k, bond .10):")
run(5_000, 0.5, 0.6, 0.0, 25_000, bond_buy_frac=0.10, verbose=True)
print("\n  trace (F=$5k, beta .9, LP .6, seed $25k, no bond demand) -- the original draft:")
run(5_000, 0.9, 0.6, 0.0, 25_000, verbose=True)

print("\nReading: 'eff. rebate' = USDC the recipients actually extracted per $1 of fee paid. It must stay < 1")
print("for the anti-farm property to hold at the realised (not reference) price, and the pool must not")
print("trend to zero. Farming P&L at realised value = eff.rebate - 1 (always negative if eff.rebate < 1).")
