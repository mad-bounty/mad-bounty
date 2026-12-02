#!/usr/bin/env python3
"""RT1 addendum C: the 60% fee->LP route cannot be funded from the 10% POL token bucket.

The doc says the router "pairs fee USDC with MAD from the 10% POL bucket at the reference
price" (S5.2). Check the two legs against each other.
"""
BETA = 0.5
POL_SHARE_OF_MINT = 10 / 65      # POL bucket per 1 earned token
TEAM, INS = 20 / 65, 5 / 65


def hdr(t):
    print("\n" + "=" * 92)
    print(t)
    print("=" * 92)


hdr("T19. Token leg of the LP add, per $1 of fee, at price p")
pol_tokens = BETA * POL_SHARE_OF_MINT        # MAD minted to the POL bucket per $1 of fee, per unit p
print(f"  POL bucket mints   {pol_tokens:.4f}/p MAD per $1 of fee  = ${pol_tokens:.4f} of value at p")
print(f"  LP route needs     0.6000/p MAD per $1 of fee  = $0.6000 of value at p  (60% of the fee, paired 1:1)")
print(f"  SHORTFALL          {0.60 - pol_tokens:.4f}/p MAD per $1 of fee  ->  "
      f"the route is {(0.60/pol_tokens):.1f}x oversubscribed against the bucket that funds it")
print()
print("  what the router can actually do, per $1 of fee:")
print(f"    USDC available for LP        $0.6000")
print(f"    MAD available for pairing    ${pol_tokens:.4f}  -> matched USDC only ${pol_tokens:.4f}")
print(f"    USDC with no counterparty    ${0.60 - pol_tokens:.4f}  ({0.6-pol_tokens:.0%} of every fee)")
print(f"    real pool deepening per $1   ${pol_tokens:.4f}   (the doc claims $0.60: {0.60/pol_tokens:.1f}x overstatement)")
print()
print("  per-epoch cash view, at the doc's own $5k/epoch and p=$0.01:")
F, p = 5_000.0, 0.01
print(f"    fee USDC routed to LP        ${0.60*F:>10,.0f}   needs {0.60*F/p:>12,.0f} MAD")
print(f"    POL bucket mints             {'':>10}   {pol_tokens*F/p:>12,.0f} MAD")
print(f"    shortfall                    {'':>10}   {(0.60-pol_tokens)*F/p:>12,.0f} MAD/epoch")
print(f"    genesis seed 2,500,000 MAD pairs with ${2_500_000*p:,.0f}, and it is already the genesis LP,")
print(f"    so it is not available to pair future fees. Shortfall begins at epoch 1.")
print()
print("  over 36 epochs at F=$5k (the doc's Table G base case):")
print(f"    USDC the router wants to add   ${0.60*F*36:>12,.0f}")
print(f"    MAD the POL bucket produced    {pol_tokens*F*36/p:>12,.0f} MAD  (${pol_tokens*F*36:,.0f} at p)")
print(f"    so at most ${pol_tokens*F*36:,.0f} of the ${0.60*F*36:,.0f} can be paired: "
      f"{pol_tokens/0.60:.1%} of the route works")
print()
print("  pool_redo.py hides this: line 37 does `x, y = x + add_x, y + add_x/price`, minting the MAD leg")
print(f"  from nothing. It creates {0.60*F*36/p:,.0f} MAD over 36 epochs against a POL bucket of "
      f"{pol_tokens*F*36/p:,.0f} ({0.60/pol_tokens:.0f}x too few).")
print("  so 'POL grows to $100k' (S5.3) has no funding path under the stated buckets.")

hdr("T19b. What LP share IS funded?  lp_share_max = 10/65 * BETA / 1 = 7.7% of fees")
for fee in (500, 350):
    pass
print(f"  POL bucket value per $1 fee = {pol_tokens:.4f}  ->  max fundable LP share = {pol_tokens:.1%} of fees")
print("  options that actually balance:")
opts = [
    ("cut LP share to the bucket (7.7%), route the rest to burn/insurance", pol_tokens),
    ("raise POL bucket to 78% of every mint (kills the earned bucket)", 0.60 / BETA),
    ("single-sided USDC add (V3 range below spot); no token leg needed", 0.60),
    ("buy the MAD leg on the market with fee USDC (a market buy, not an add)", 0.60),
]
for label, v in opts:
    print(f"    - {label}")
print("  note the 3rd and 4th change what the route DOES: no longer 'pairing at p_ref', so the")
print("  anti-farm argument '60% of his fee deepens the pool he exits through' becomes 7.7% or a buy.")

hdr("T19c. Knock-on: the anti-farm argument's pool-depth number")
print("  S4.5 claims 60% of each farmed fee deepens the pool. Funded reality: 7.7%.")
print("  S5.3 claims POL reaches ~$100k after 36 epochs at $5k/epoch. Funded reality at 7.7%:")
print(f"    ${0.077*5_000*36:,.0f} of USDC (plus whatever the seed holds), not $100k.")
print("  and T15's dilution conclusion only gets worse: less LP inflow, same emission.")
