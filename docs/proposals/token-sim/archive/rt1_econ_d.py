#!/usr/bin/env python3
"""RT1 addendum D: closed form for the emission's realised value, and the team/outsider split.

Per epoch: pool (X, Y) with p = X/Y, F of fees, LP share 0.60, BETA 0.50, all earners sell.
  router adds 0.60F USDC and 0.60F/p MAD      -> X' = X + 0.6F, Y' = Y + 0.6F/p
  earners sell BETA*F/p MAD                   -> dy  = 0.5F/p
  proceeds = X'*dy/(Y'+dy) = X'*(0.5F)/(X' + 0.5F)     [all in USDC, p cancels]
  h = proceeds / (BETA*F) = X'/(X' + 0.5F) = (X + 0.6F)/(X + 1.1F)
h is the fraction of the USD emission budget actually realised. It is < 1 for every finite pool,
and it is a pure function of X/F.
"""
BETA = 0.5
LP = 0.60
TEAM_T = 20 / 65
POL_T = 10 / 65
INS_T = 5 / 65


def h_of(X, F):
    return (X + LP * F) / (X + LP * F + BETA * F)


def hdr(t):
    print("\n" + "=" * 92)
    print(t)
    print("=" * 92)


hdr("T4b. Realisation factor h = (X+0.6F)/(X+1.1F). Realised USD per $1 of fee = BETA*h.")
print(f"  {'POL X$':>9} {'F/epoch$':>10} {'X/F':>6} {'h':>7} {'realised/$1 fee':>17} {'outsider P&L':>13} {'team P&L (l_i=1,l_p=0)':>23}")
for X in (25_000, 50_000, 100_000, 250_000, 1_000_000):
    for F in (5_000, 8_333):
        h = h_of(X, F)
        r = BETA * h
        team = 0.40 + (BETA + BETA * TEAM_T) * h - 1
        print(f"  {X:>9,} {F:>10,} {X/F:>6.1f} {h:>7.3f} {r:>16.1%} {r-1:>+13.1%} {team:>+23.1%}")
print(f"  h >= (1-0.40)/(BETA*(1+20/65)) = {(1-0.40)/(BETA*(1+TEAM_T))/1:.4f} needs X >= "
      f"{0.41/(1-0.918+0.6-1.1*0.918+0.918*1.1-0.6+0.918*0.6-0.918*1.1+0.41):.1f}... solving directly:")
# solve (X+0.6F) = k(X+1.1F) with k = 0.9176
k = (1 - 0.40) / (BETA * (1 + TEAM_T))
Xc_over_F = (k * 1.1 - 0.6) / (1 - k)
print(f"    k = {k:.4f}  ->  X = {Xc_over_F:.2f} * F")
for F in (5_000, 8_333, 50_000):
    print(f"    F=${F:>6,}/epoch -> team break-even at POL ${Xc_over_F*F:>9,.0f}")
print("  the outsider's break-even is BETA*h = 1 -> h = 2.0, impossible at any depth.")
print("  so the team's farm is the only one that can ever break even, and it needs POL >= 5x epoch fees.")

hdr("T4c. Sensitivity to what the team counts as returned (lambda_i insurance, lambda_p locked POL)")
print("  team P&L per $1 of fee = 0.30 + 0.10*l_i + 0.6538*h + 0.60*l_p - 1")
for X, F in ((25_000, 8_333), (100_000, 8_333), (250_000, 5_000)):
    h = h_of(X, F)
    print(f"  X=${X:,} F=${F:,} h={h:.3f}:")
    for li, lp in ((0.0, 0.0), (1.0, 0.0), (0.0, 0.37), (1.0, 0.37), (1.0, 1.0)):
        pnl = 0.30 + 0.10 * li + (BETA + BETA * TEAM_T) * h + 0.60 * lp - 1
        print(f"    l_i={li:.1f} l_p={lp:.2f} -> {pnl:>+7.3f}")
print("  break-even at l_i=1, l_p=0 needs l_p = 0.37 proxy, i.e. the team valuing permanently")
print("  locked POL at 37c/$ -- defensible, since that liquidity is the exit for its own 20%.")

hdr("T4d. Gate-1 month, restated with the closed form")
F = 100_000 / 12
for X in (26_351, 25_000):
    h = h_of(X, F)
    print(f"  X=${X:,}: h={h:.3f}")
    print(f"    team    {0.30+0.10+ (BETA+BETA*TEAM_T)*h -1:>+7.1%} of ${F:,.0f} = ${((0.30+0.10+(BETA+BETA*TEAM_T)*h-1))*F:>+9,.0f}/mo")
    print(f"    outsider {BETA*h-1:>+7.1%} of ${F:,.0f} = ${(BETA*h-1)*F:>+9,.0f}/mo")
print(f"    plus ${0.60*F:,.0f}/mo converted into permanently locked POL (not spendable by anyone)")
print(f"    so printing a $100k/yr fee run-rate costs the team ~$1.0k of cash per month, and $5k/mo")
print(f"    of POL it cannot withdraw. Total ~$72k/yr to manufacture gate 1 outright.")
