# RT1 — economic red team: MAD Bounty v2 + token

Target: `docs/proposals/V2-TOKEN-UNIFIED-REDO.md` (2026-12-02). Adversarial brief: extract value or break an
invariant, with concrete numbers, from the token and fee mechanisms only.

Method: read the design, `research/R2-contract-surface.md`, `src/MADBountyCore.sol`, and both sims; then rebuilt
the arithmetic from scratch in `token-sim/rt1_econ.py`, `rt1_econ_b.py`, `rt1_econ_c.py`, `rt1_econ_d.py`.
Every number below is printed by one of those four scripts. I did not read `archive-2026-12-02/`.

Result up front: **the token's two load-bearing claims — "there is no primary sale to arbitrage" and
"manipulating the reference price can make a bond bigger, never smaller" — are both false, by construction,
in the formulas as written.** Three mechanisms are arithmetically insolvent, not merely gameable. The fee-credit
identity itself is clean: I could not find a path that mints credit above fee actually paid.

Severity is about value at risk, not effort: CRITICAL = breaks a stated invariant and is profitable; HIGH =
extracts material value or forces a permanent revenue loss; MEDIUM = bounded leak or a spec gap that decides
money; LOW = housekeeping.

---

## 0. The numbers in the proposal do not reproduce

The doc says, in the header of `sim_redo.py`: *"Every table printed here is quoted in the proposal. If a number
changes here, the doc is wrong."* It is wrong in four places.

| claim in the doc | what the committed script prints | consequence |
|---|---|---|
| §4.4 "β = 0.50"; §4.5 "P&L ≤ −0.5·f"; "break-even at 2× p_mint" | `sim_redo.py` line 16: `BETA = 0.90`; Table C prints "Loss floor = (1−beta)·f = 10%", "P must exceed 1.1111x p_mint" | the doc's central anti-farm table was computed by hand at a β the script does not use. Nothing in the repo verifies §4.5. |
| §4.4 "`p` can never fall" | `pool_redo.py` line 34: `p_mint = max(P0, price, 0.5 * p_mint)` — allows a 2× *fall* per epoch | the sim that produces the doc's "Table G" runs a mechanism the doc forbids |
| §5.2 "pairs fee USDC with MAD from the 10% POL bucket" | `pool_redo.py` line 37: `y = y + add_x / price` — the token leg is created from nothing | the LP growth that the anti-farm argument depends on has no funding source (§3 below) |
| §9 "lock: 90 days linear, all earned mints" | `sim_redo.py` lines 21-23 define `LOCK_DAYS_LARGE = 365` and `LARGE_CLAIM_SHARE = 0.01` — a 12-month lock for any claim >1% of an epoch's budget | the doc dropped the anti-whale tier that the sim was built around; the tier is the only thing in either artefact that limits a single large farm |

Also: §3 invariant 8 and §4.3 both cite "§5.4" for the manipulation-is-profit-neutral proof. §5 has three
subsections and neither is about manipulation. The proof does not exist in the document.

None of this is fatal on its own. It matters because the document's authority rests on "measured, not assumed",
and the two mechanisms that decide whether farmers profit (§4.4/§4.5) are the two that were not measured.

---

## 1. CRITICAL — the fee is an uncapped primary sale at `2·p_mint`, and §4.3 says no primary sale exists

**The claim.** §4.3: *"No sale. Supply enters only by earning. There is no mint price to arbitrage."* §4.4:
*"Tokens are always minted at `p ≥ market`. A recipient can never sell an epoch's emission for more than `B_e`
dollars at the time of minting. That is the whole anti-farm property."*

**Why it is false.** Paying a fee *is* the mint, and the price is fixed by formula:

```
pay f USDC of fees  ->  receive BETA·f / p_mint MAD
cost per MAD        =  f / (BETA·f/p_mint) = p_mint / BETA = 2 · p_mint
```

So the protocol runs a continuous, size-unbounded sale of MAD at a fixed price of `2·p_mint`, with a 90-day
lock. That is a mint price. `sim_redo.py` Table C states the break-even correctly for β=0.9 ("P must exceed
1.1111x p_mint") and the doc then asserts 2× for β=0.5 — either way, **it is a strike price, and the whole
question is whether the market can exceed it.**

**And `p_mint` is a lagged, capped price.** From §4.4, `p_mint` for epoch *e* is the reference set at the close
of *e−1*: `p_e = max(p_{e−1}, min(TWAP30_{e−1}, 2·p_{e−1}))`. Two lags stack: one epoch, plus the TWAP's own
averaging, plus a hard 2×/epoch cap on how fast the reference may chase. So the sale price is `2·p_mint`, and
`p_mint` is a *floor on the market*, not the market. The instant the market runs faster than 2× per epoch, the
sale is at a discount and the discount is the farm's profit.

`rt1_econ.py` T1 and T2:

| market / p_mint | cost per MAD | sale price | return per $1 of fee | P&L after 2% slippage |
|---|---|---|---|---|
| 0.25× | 0.0200 | 0.0025 | 0.125 | −87.8% |
| 1.00× | 0.0200 | 0.0100 | 0.500 | −51.0% |
| 2.00× | 0.0200 | 0.0200 | 1.000 | −2.0% |
| 3.00× | 0.0200 | 0.0300 | 1.500 | **+47.0%** |
| 10.0× | 0.0200 | 0.1000 | 5.000 | **+390%** |

A token ramping +200%/epoch (a normal first month for a new token, and exactly what the launch is being paid
$25k to produce) makes the reference lag permanently:

| epoch | market | p_ref (=p_mint) | mint/market | farm realised per $1 fee |
|---|---|---|---|---|
| 0 | 0.0100 | 0.0100 | 1.00× | 49% |
| 1 | 0.0300 | 0.0100 | 3.00× | **147%** |
| 2 | 0.0900 | 0.0200 | 4.50× | **220%** |
| 4 | 0.8100 | 0.0800 | 10.12× | **496%** |

**Exploit sketch.** Announce nothing, buy nothing. Watch `EpochMinter.refPrice()` — it is a public view and it
is fixed for the whole epoch, so the entire 30-day sale price is known in advance. In an epoch where the market
is 3× the reference, post self-dealing bounties at the $25k level-2 cap: each pays $1,250 of fee, mints
$625/p_mint of MAD worth $1,875, and the round trip costs $1,250 + $0.004 of gas. Repeat until the 650M earned
bucket is gone. Capital is one flash loan per tx (R2 §3 confirms nothing in the core prevents it). The 90-day
lock is the only cost, and a +200%/month token is not a market where holding for 90 days is a risk — it is the
reason to hold.

Note this is not a manipulation; it is the mechanism working. The *better* the token performs, the more the
protocol pays farmers instead of users. That is a permanent overhang that sells into every rally and caps the
rally at ~2× the reference (§11).

**Fix.** One-character class of change: the 2× cap belongs to the ratchet, not to the mint price.

```solidity
// mint at the market at close. the cap applies to p_ref's growth, never to what you sell for.
uint256 pMint = max(pRef, twapAtClose);            // was: max(pRef, min(twap, 2*pRef))
pRef = max(pRef, min(twapAtClose, 2 * pRef));      // ratchet unchanged
```

With that, cost per MAD = `2 × market at close` always, the discount never exists, and §4.3's "no primary sale
to arbitrage" becomes true instead of asserted. Secondary: a per-epoch cap on *realised* value per address, and
a linear (not cliff) 90-day unlock so a farm cannot sell an epoch's output at one price.

---

## 2. CRITICAL — the bond inequality is inverted: `bond = D/p`, `p` only rises, so bonds only shrink

**The claim.** §4.7: *"The required amount is `minDeposit(R)/p` tokens … So a MAD bond is worth **at most** the
USDC bond at market. … Here the price used only ever overstates the token, so manipulation can make a bond
*bigger*, never smaller."* §3 invariant 8 repeats it: manipulation is *"profit-neutral"*.

**Why it is false.** The bond is `D/p` **tokens**. Its market value is `(D/p)·market = D·(market/p)`. Since
`p ≥ market` and `p` is up-only, `market/p ≤ 1` and **falls monotonically**. Overstating `p` can only ever make
the bond *smaller*. The sentence confuses "the token price is overstated" with "the bond is worth more", and it
is the entire justification for accepting oracle risk that the doc elsewhere (correctly) calls fatal for Inverse
Finance and Mango.

`rt1_econ_b.py` T14, for the `minDeposit` of a $1,000 bounty (D = $20):

| p_ref / market | bond cost to the worker | deters an escrow of | leverage against poster |
|---|---|---|---|
| 1× | $20.00 | $1,000 | 50 : 1 |
| 2× | $10.00 | $1,000 | 100 : 1 |
| 4× | $5.00 | $1,000 | 200 : 1 |
| 8× | $2.50 | $1,000 | 400 : 1 |
| 16× | $1.25 | $1,000 | 800 : 1 |

**Exploit sketch (worker griefing, plus the discount).** Note the direction, because it is the opposite of the
obvious hypothesis: pumping `p` does **not** grief workers — it *subsidises* them, and the victim is the poster.
That is worse, not better, because the party with the strongest incentive to pump is exactly the party the token
is designed to attract (bonded workers and holders). Two payloads, both permanent, neither in the emission:

1. **Bond deflation.** Claim `allowMadBond` bounties with a MAD bond and junk-submit. On BURN the poster loses
   `R` and the worker loses `D·market/p`. At 8× that is $2.50 of real cost to burn a $1,000 escrow: a 400:1
   griefing ratio. The poster's only real defence is `rejectMode = Refund`, which needs a level ≥ 1 verifier —
   i.e. the design forces every serious poster onto third-party verifiers to survive its own bond asset.
2. **Permanent fee discount.** The 350bps rate is keyed to the same ratcheted `p_ref` and is unconditional. Once
   `p_ref` is 8× the market, *every* MAD-bonded bounty pays 350bps forever, at a bond cost of 12.5% of face.
   §4.7 claims the discount "has no free mint in it" because credit tracks the fee actually paid. That is true of
   the emission and irrelevant to the revenue: the protocol gives up 30% of gross fee, permanently, and the
   beneficiary is the worker (`_accept`: `toWorker = reward − fee + deposit`, so a smaller fee pays the worker
   more out of the poster's escrow).

**What the pump costs, and what it buys.** `rt1_econ_b.py` T14 on a $25k full-range pool:

| route to `p_ref` 8× (3 ratchet steps) | cost | payback vs a 30% cut of $100k/yr revenue |
|---|---|---|
| unwind at the top (swap fees only) | **$186** | 0.1 months |
| hold to full reversion (Table D's IL) | $9,099 | 3.6 months |

The doc's own Table D number ($3,000 per 2× step) is the IL of a passive LP who holds through a full reversion.
An attacker who unwinds at the top pays two swap fees — a CPMM round trip is path-independent (T13 proves this
algebraically and numerically: pump 2× then sell nets $2,228 against $2,267 unpumped, a $38 *loss*). So Table D
is the right formula for the wrong actor, and the true cost of the pump is between $62 and $3,033 per step,
often $0 (if the higher price simply sticks, the attacker keeps the tokens he bought).

**What it buys, forever:** revenue −30%, all bonds at 1/8, the insurance arbitrage of §7 at 8× face. The
attacker's downside is bounded by the IL of one position; the protocol's is unbounded in time. Payback is under
four months at gate-1 volume. This is not griefing with no payoff — the payoff is the ratchet itself.

**Fix.** The bond asset must be priced by an observation that can only be *raised* at the attacker's expense:

```solidity
// min over 30 days, per observation, so a spike CANNOT move it and sustained buying is the only way up
uint256 pBond = min(pRef, twapMin30());          // NOT spot, NOT max
uint256 bondTokens = minDeposit(R) * 1e18 / pBond;
// and the discount must expire:
if (block.timestamp > discountEpochEnds) revert;
```

A min-observation TWAP is the correct asymmetry: cheap for honest users, and any manipulation that raises it
costs the manipulator real money for the whole window. Additionally: (i) cap `allowMadBond` bounties to a MAD
bond covering at most 50% of `D`, with the remainder in USDC, so the bond can never fall below half face;
(ii) make the discount a *bounded* programme (fixed number of epochs, or a fixed total USDC budget) rather than
a permanent switch; (iii) if the discount must be permanent, require the worker to **burn** the 150bps in MAD
rather than post it as a round-tripping bond — that creates real demand instead of a one-day loan.

---

## 3. CRITICAL — the 60% fee→LP route cannot be funded: the POL bucket produces 7.7¢ per fee dollar and the route spends 60¢

**The claim.** §5.2: *"The bootstrap LP route pairs fee USDC with MAD from the 10% POL bucket at the reference
price and adds liquidity."* §4.5: *"60% of it deepens the pool he would have to exit through."* §5.3: *"after 36
epochs the POL holds about $100k of USDC."*

**Why it is false.** The token leg and the USDC leg are sized by different things. Per $1 of fee, at price `p`:

| leg | amount | source |
|---|---|---|
| USDC the route wants to add | $0.600 | 60% of the fee |
| MAD needed to pair it 1:1 at `p` | 0.600/p MAD | — |
| MAD the POL bucket actually mints | 0.0769/p MAD (= 10/65 × β) | 10% of every mint |
| **shortfall** | **0.523/p MAD** | the route is **7.8× oversubscribed** |

`rt1_econ_c.py` T19. In cash, at the doc's own $5k/epoch and p = $0.01:

```
fee USDC routed to LP        $ 3,000   needs     300,000 MAD
POL bucket mints                                 38,462 MAD
shortfall                                       261,538 MAD/epoch
```

The genesis 2.5M MAD is already the locked genesis LP, so it is not available to pair future fees: **the
shortfall starts at epoch one.** Over 36 epochs the route wants to add $108,000 and the bucket produces
$13,846 of MAD — 12.8% of the route is fundable. So of every fee, 7.7% becomes liquidity and **52% is USDC
with no counterparty**, sitting in a `FeeRouter` that (per §5.2) has no withdraw path and no accounting for it.

Both sims hide this. `pool_redo.py` line 37 adds `add_x/price` of MAD **from nothing** — 10.8M MAD over the
36 epochs against a POL bucket of 1.38M, 8× too few. The `$100k POL` in §5.3 is that fabricated supply.

**Consequences.**
- The anti-farm argument's "60% of his fee deepens the pool he must exit through" is **7.7%**, and by T4b the
  pool-depth term barely matters anyway (§4).
- 52% of all revenue becomes stranded USDC in an immutable contract with no sink. This is the largest single
  loss in the design and it is invisible in every table.
- The emission never gets the depth it is priced against, so h stays low and the price falls faster (§4).

**Fix.** Pick one and pin it in the spec:

| option | LP share of fees | note |
|---|---|---|
| route only what the bucket funds | **7.7%** | honest, small; the rest to burn/insurance |
| grow the POL bucket to match | POL = 78% of every mint | kills the earned bucket; not viable |
| single-sided USDC add (V3 range below spot) | 60% | no token leg needed; changes the position's shape |
| buy the MAD leg on the market with fee USDC | 60% | turns the route into a market buy; see §4 |

The last one is the one I would build: buying half the LP USDC's worth of MAD and then adding it back leaves the
pool's MAD reserve unchanged, so the emission sell is offset, and the external-buy requirement of §4 drops from
0.95F to 0.35F per epoch. Whatever is chosen, `onFee` must also track "USDC received, not routed" and expose it,
because today a `try/catch` swallow is indistinguishable from success.

---

## 4. HIGH — the emission is a structural net seller: the pool needs external buying of 0.95× revenue per epoch, ~190% of the float per year, to hold flat

The doc reads its own Table G (price $0.01 → $0.0022 over 36 epochs, "eff. rebate 18.2%") as evidence that
farmers lose. It is evidence that the token falls, and the mechanism is arithmetic.

Closed form (`rt1_econ_d.py` T4b). With pool `X`, fee `F`, LP 0.60, β 0.50, all earners selling:

```
router adds  0.60F USDC and 0.60F/p MAD
earners sell 0.50F/p MAD
proceeds     = (X+0.6F)·(0.5F) / ((X+0.6F) + 0.5F)
h            = proceeds / (0.5F) = (X + 0.6F) / (X + 1.1F)      <- realisation factor
realised $ per $1 of fee = β·h = 0.5·h
```

| POL X | F/epoch | X/F | h | realised per $1 fee | outsider P&L |
|---|---|---|---|---|---|
| $25,000 | $5,000 | 5 | 0.918 | 45.9% | −54.1% |
| $25,000 | $8,333 | 3 | 0.878 | 43.9% | −56.1% |
| $100,000 | $5,000 | 20 | 0.976 | 48.8% | −51.2% |
| $1,000,000 | $5,000 | 200 | 0.998 | 49.9% | −50.1% |

Two corrections to the doc follow:
- The outsider's realised loss is **51–56% of the fee at every plausible depth**, not the "−53% to −89%" claimed.
  The 82–89% tail is the price-decline artefact, i.e. minting at a `p_ref` the market already left.
- The realised value is *dominated by pool depth*, which the fee route cannot build (§3). So the doc's own
  numbers contain the mechanism's failure and read it as the defence.

Price drift, per epoch: `dX = +0.15F`, `dY = +1.10F/p`. Flat requires `dX = p·dY = 1.10F`, so the **deficit is
0.95F of net external USDC per epoch**, forever:

| F/epoch | external net buy to hold flat | per year |
|---|---|---|
| $5,000 | $4,750 | $57,000 |
| $8,333 (gate 1) | $7,917 | $95,000 |

At gate-1 volume the annual float is 5.0M MAD = $50,000 at `p_ref`. So **the protocol must attract net external
buying of 190% of its entire market cap every year simply to hold the price.** That is not a stress test; it is
the base case, and it is why §4.5's anti-farm property evaporates the moment the price does anything other than
fall (§1 makes it invert when the price rises).

### 4.1 The dead-token state is the doc's own base case, and it breaks every token mechanism at once

`p_ref` is up-only, so once the price has fallen it stays at the old peak forever. Take the doc's own Table G
endpoint — $0.01 reference, $0.00223 market after 36 epochs — and every mechanism that reads `p_ref` is
simultaneously at 22% of face:

| mechanism | reads | value in that state |
|---|---|---|
| emission per $1 of fee | `p_mint = p_ref` | `0.5 × 0.00223/0.01` = **11% of the fee** (§4.5's "11–47%" is this number, not pool depth) |
| worker bond | `D/p_ref` | **22% of face** → griefing at 4.5:1 cost advantage (§2) |
| fee rate | bond asset | **350bps forever** → −30% revenue permanently (§2) |
| insurance claim | face vs market | **4.5× face** redemption for anyone holding cheap MAD (§7) |
| verifier bond (level 3) | `D/p_ref` | **22% of face** → level 3 is a badge, not a bond |

So "emission value collapse" is not a tail: it is the state the design converges to under its own assumptions,
and in that state the emission is worthless to users, the bonds are worthless to posters, the discount is
permanent, and the insurance is an arbitrage. The one thing that does *not* collapse is the protocol's fee
revenue — which is why the ratchet is a net transfer from the protocol's future to whoever pumped it.

**Fix.** β ≤ 0.25 while `POL < 5·F` (emissions are throttled by depth, not by revenue), a 6–12 month linear lock
so an epoch's output cannot be sold into the epoch that made it, and the market-bought LP leg from §3 which
removes the 0.60F of free token supply from `dY`. Plus: **`p_ref` must be allowed to decay**, slowly and
asymmetrically (e.g. `p_ref -= p_ref/24` per epoch when the TWAP is below it). The doc's stated reason for
up-only — "a crash-then-recover cycle would mint p_old/p_new times as many tokens per fee dollar" — is answered
by the mint price being `max(p_ref, TWAP)` (§1), not by refusing to let the reference fall.

---

## 5. HIGH — the team's self-deal is 24× cheaper than an outsider's, and the pro-rata team tranche is what does it

**The claim.** §4.5: *"Farming is a guaranteed loss of at least half the fee."* True for an outsider. Not for
the team, because 30% of every fee returns to ops (the team) and 10% to an insurance reserve the team controls,
and because the team tranche is minted pro rata to *all* fees, including its own.

Per $1 of fee paid by the team (sole participant, so it takes the whole earned bucket):

```
paid                                   -1.000
ops 30%  -> team-controlled            +0.300
insurance 10% -> team-controlled       +0.100 * l_i
earned 0.5/p + team tranche 0.1538/p   +0.6538 * h
POL 60% -> permanently locked          +0.600 * l_p
                                     = -0.221 + 0.10*l_i + 0.60*l_p
```

`rt1_econ_d.py` T4c, at X = $25,000, F = $8,333 (gate-1 volume, the pool the fee route can actually build):

| what the team counts as returned | team P&L per $1 of fee |
|---|---|
| nothing (strict cash) | −12.6% |
| insurance reserve at face | −2.6% |
| insurance + locked POL at 37¢/$ | **+19.6%** |
| insurance + locked POL at face | +57.4% |

And the outsider, same epoch: **−56.1%**. The team's break-even needs `h ≥ (1−0.40)/(β·(1+20/65)) = 0.9176`,
i.e. `POL ≥ 4.97 × epoch fees` — reachable once the pool is deep, and *unreachable for an outsider at any depth*
because the outsider's break-even is `h = 2.0` and `h ≤ 1` by construction.

**Exploit / decision sketch.** The team (or any operator of the ops and insurance keys) has a standing,
riskless, contract-legal way to manufacture the very metrics §10 gates on. One month at gate-1 volume, one
self-dealing contract, $8,333 of fees:

```
paid                                    -8,333
ops 30% back                            +2,500
insurance 10% into a reserve it controls  +833
0.6538 * h * F of realisable MAD (h=.878) +4,783
---------------------------------------------
net cash                                -  217   (~-2.3%, T4d)
plus $5,000 of permanently locked POL
```

`rt1_econ_d.py` T4d, same month, outsider: **−$4,655**.

**So printing a $100k/yr fee run-rate costs the team ~$190/month of cash and $5,000/month of POL it cannot
withdraw — about $62k/yr of sunk liquidity — while costing an outsider $56k/yr of real money.** Twenty-four
times cheaper, and the resulting tokens are the team's own 20% + 30.8% tranche. §4.2's "the team only gets paid
if the protocol earns fees" is true and does not bite, because the team can be the payer.

**Fix.** The 30.8% tranche on fees the team itself paid is the leak, and it is closable without a general
anti-sybil system (which invariant 1 correctly forbids):

- Publish the ops, insurance and vesting addresses in the `EpochMinter` constructor and **zero their credit**.
  Their fees route to POL/insurance only. This is a 3-address denylist, not a detector, so it does not break
  "price, don't detect".
- Or pay ops in MAD bought from the pool at market (a stream, not USDC), so a fee paid returns nothing spendable.
- Or mint the team tranche only against fees paid by addresses that have never received USDC from a published
  team address — an off-chain recompute with a slashable bond on the published root (the same construction
  stage 0 already needs).
- Whichever: **state the team's effective fee in the docs as 0.7·f, not f**, because that is the number that
  prices the gate.

---

## 6. HIGH — three of the four decision gates are manufactured, and one of them is manufactured *profitably*

§10 claims each gate is "measurable from the explorer, not from vibes". Measurability is not the problem.

| gate | test | cost to pass it dishonestly |
|---|---|---|
| 1. fee run-rate ≥ $100k/yr | Σ fees over a window | **a run-rate is a rate.** One month of $8,333 prints $100k/yr. 7 bounties at the $25k level-2 cap, 1 tx each, flash-loan funded. Cash cost to the team: −$190 (§5). Locked POL: $5,000. Gas: $0.02. |
| 2. ≥10 posters, ≥20 workers, half not us | distinct addresses with a settled bounty | **$1.60.** R2 measured one complete fake Paid at $0.0535 in one tx; 30 addresses × $0.0535. "Not operated by us" is an attestation, not a measurement. |
| 3. level ≥1 verifiers ≥ 50% of settled volume | verifier level per bounty | **$0.** Level 1 is "an allowlisted rule adapter". Route your own self-deals through `Fallback` and the share is 100%. |
| 4. ≥$25k disclosed stablecoin commitment | a cheque | **real** — and it is a spend, not evidence of demand |

So the gates reduce to one: *will the team write a $25k cheque?* That is a commitment device, not a PMF test,
and it is precisely the metric the team controls. The doc's own instruction — "if gate 2 does not move in two
quarters, ship stage 1 only" — is therefore unenforceable by the gate itself; it can only be honoured by
self-restraint, which is the thing gates exist to replace.

**Fix.**
- Gate 1 must be *counterparty-diverse fee revenue*: at least N distinct funders, each with fees paid from a
  wallet that has never received USDC from a team address, over a trailing 180 days, with no address contributing
  >10%. This cannot be manufactured by the team without breaking the "never received from a team address" test.
- Gate 2 must count addresses whose escrow was funded from *distinct external sources* (exchange/bridge
  withdrawals with independent on-chain history), not addresses with a receipt.
- Gate 3 should require level ≥ 2 (a bond the poster does not control), because level 1 is free.
- Publish the query, the block range and the raw data alongside the claim, and put a slashable bond behind it.

---

## 7. HIGH — the insurance bucket is a face-value redemption window for cheap MAD

**The claim.** §4.2/§4.7: insurance "released only to top up a worker when a slashed verifier bond is short".

**The exploit.** Verifier and worker are the same owner. The verifier bonds `V` face of MAD bought at market
`m` (i.e. `V·m/p_ref` real USDC after any ratchet or crash), a verdict is given that is overturned on appeal,
the bond is slashed, and the insurance tops the worker up **to face**. `rt1_econ.py` T9:

| V face | market/p_ref | bond cost | insurance pays | profit |
|---|---|---|---|---|
| $8,000 | 1.00 | $8,000 | $0 | $0 |
| $8,000 | 0.25 | $2,000 | $6,000 | **$6,000** |
| $8,000 | 0.10 | $800 | $7,200 | **$7,200** |

The profit is exactly `(1 − market/p_ref)` of face, which is the same quantity that makes every bond worthless
(§2). The reserve's inflow is 10% of fees in USDC plus `β·5/65` of fees in tokens — at $5,000/epoch that is
$500 + $192 per epoch, so **one $8k event drains ~12 epochs of the reserve**, and it is largest exactly when the
token has crashed, i.e. exactly when the reserve is denominated in a collapsed asset.

This is the Mango/Inverse shape that §4.7 correctly warns about, reintroduced through the insurance leg rather
than the bond leg: a USDC-denominated liability written against a token-denominated asset.

**Fix.** The insurance pool may only ever pay out USDC that was *actually slashed in USDC*. Concretely: (i) pay
top-ups in MAD at `p_ref` (the worker gets the same nominal, and the attacker is selling into his own pool);
(ii) or cap the top-up at `min(shortfall, USDC slashed into the pool in the trailing 12 months)`; (iii) or
require level-3 verifier bonds to be USDC and let MAD only buy the worker-side discount of §2.

---

## 8. MEDIUM — MEV: every settlement is a predictable router trade, and the LP leg is at a stale ratio

`_accept` calls `IFeeSink(treasury).onFee(...)` on **every** accepted bounty (R2 §1 path 8). So the router
trades per settlement, not per epoch, and the size is fully determined by data the attacker already has: `post`
publishes `reward` and `feeBpsOf[id]` is public, so `fee = reward × feeBps / 1e4` is known before the claim.

**(a) Buy-and-burn front-running (post-bootstrap, 20% of fees).** A known size and direction, once per epoch or
once per settlement. It buys MAD from a pool the protocol owns, so the price impact is paid by the protocol to
whoever sold into the buy:

| F/epoch | POL | burn buy | impact | front-run capture/epoch | /yr |
|---|---|---|---|---|---|
| $5,000 | $25,000 | $1,000 | 3.8% | $19 | $231 |
| $50,000 | $100,000 | $10,000 | 9.1% | $455 | $5,455 |

Small in absolute terms, but it is a *pure transfer* to searchers, and it scales linearly with adoption — the
exact thing the token is supposed to reward.

**(b) The LP leg at `p_ref` instead of the pool's reserves.** After any divergence, adding `x, y` at ratio
`p_ref` to a pool at `market` mis-prices the deposit by `1 − market/p_ref` — 50% at 2×, 75% at 4×. A V2/V3
router will refund the excess (so nothing leaks, but only 1/ratio of the intended USDC is deployed and the rest
sits in the router); a "max-slippage bound" (the doc's stated mitigation) will *revert* instead, and the
`try/catch` in §5.1 will swallow it — leaving the USDC in the router with no accounting, no retry and no
withdraw path. §5.2's "time-sliced add-liquidity (≤1/7 per day)" makes this a *scheduled daily* event rather
than a one-off, which helps arbitrageurs rather than the protocol.

**Fix.** Accumulate in the router and execute routes once per epoch from a keeper; add liquidity at the pair's
own reserves (`addLiquidity` with amounts derived from `getReserves()`), never at `p_ref`; submit the burn
through a private channel or a CoW batch; and make `onFee` record `received` and `routed` separately so a
swallowed revert is visible.

---

## 9. MEDIUM — credit follows `msg.sender` of `post`, so the posting path is a permanent 25%-of-emission toll

§4.4 credits "50% of each bounty's fee to its poster", and the poster is `msg.sender` of `post` (core line 192:
`b.agent = msg.sender`). Any relayer, paymaster, SDK wrapper, app or MCP server that posts on a user's behalf
**is** the agent, and therefore takes half of that fee's emission — 50% of the epoch's whole earned bucket if it
is the only posting path — at zero cost and zero risk:

| F/epoch | relayer capture (= 0.25·F, the poster half of a β=0.5 emission) | /yr at p_ref |
|---|---|---|
| $5,000 | $1,250 | $15,000 |
| $50,000 | $12,500 | $150,000 |

This is not a sybil problem (the address did a real thing), it is a toll on the interface, and the team's own app
and MCP server sit on it. §4.6 says contract posters must implement a claim path or "their credit is stranded"
— true, and beside the point: the entity that *controls the posting path* is the one that collects.

**Fix.** Add `address funder` to `Params`, required to equal `msg.sender` unless accompanied by an EIP-712
signature from `funder`; key credit to `funder`. Cheap, and it makes the toll a choice rather than a default.

---

## 10. MEDIUM — four unpinned parameters each decide money, and stage 0 drops the only defence that matters

| gap | why it decides money | pin |
|---|---|---|
| **"TWAP30" is never defined.** 30 days? 30 minutes? | the cost of a 2× `p_ref` step spans **50×**: $3,095 for a real 30-day average that must be held, **$4 for a 60-minute window**, ~$0 for a spot read at close (`rt1_econ.py` T8). §4.6 quotes only the expensive case. | 30-day time-weighted, min-observation for bond sizing, all readings from the pool's own cumulative price with a documented cardinality. |
| **Mint price vs `p_ref` update ordering is unspecified.** `p_e` is "the reference price" and also the pre-update value. | mint-before-update makes the lag 1 epoch (§1); mint-after-update makes a pump around close set the price of the whole epoch. Opposite exploits, both live. | pin the ordering in the code and in the manual hash; I recommend `p_mint = max(p_ref, twapAtClose)` and update the ratchet after. |
| **The multi-asset vault does not exist.** `_accept` (core 388) computes `toWorker = reward − fee + deposit` and pays it in USDC. | with `Asset.MAD`, `claim` pulls MAD into the vault while `deposit` is a USDC number: the MAD is stranded (no path out) and the USDC payout is short by D or falls into `owed[]`. §4.7's "the bond round-trips on Paid" is asserted, not specified, in the one function that has to implement it. | spec both assets explicitly: `depositAsset`, per-asset vault balances, per-asset `_pay`, and a test that a MAD claim→accept returns the exact MAD amount. |
| **Stage 0 mints without a lock, without side buckets, with an unspecified bond.** | stage 0 is what would run first. No 90-day lock removes the only defence that matters in the case where farming is profitable (§1); no side buckets breaks §4.2's "20% of whatever exists" in the shipped phase; and if the merkle bond is smaller than the epoch's whole emission, lying about the root is profitable by construction. | bond ≥ 100% of the claimed emission value; route minted tokens through a vesting contract with the same lock and schedule as stage 2; mint the side buckets in the same call or state in writing that stage 0 is unallocated supply. |

One more, and it is a straight contradiction inside the doc: §4.6 says *"the per-address cap only reduces"*, but
§4.4 line 173 says *"No time schedule, no cap per epoch"* and no per-address cap appears in §9's parameter table.
`sim_redo.py` defines `CIRC_RATE_CAP = 0.02` and never applies it (the binding constraint prints `revenue` in all
108 epochs). A per-address (or per-epoch delivery) cap is also the single cheapest thing that blunts §1 without
touching the pricing formula — it does not stop a farm, it stops one farm from taking the whole bucket, so
define it and wire it.

---

## 11. MEDIUM — the standing sale makes MAD structurally short a call at `2·p_ref`, struck monthly

A consequence of §1 worth stating on its own because it is a *product* decision, not a bug: with the sale price
fixed at `2·p_mint` for 30 days and `p_ref` capped at 2×/epoch, no holder can be up more than 2× relative to the
reference without the protocol selling into it, and the premium is captured by whoever pays the most fees.

| MAD trades at | vs p_mint | arbitrage profit per $1 of fee |
|---|---|---|
| 1× | 1× | −50% |
| 2× | 2× | 0% |
| 3× | 3× | +50% |
| 10× | 10× | +400% |

So MAD's price ceiling is `2·p_ref` and `p_ref` moves at most 2× per month. That is a legitimate design (it is
how the protocol funds itself), but it must be stated, because "the token appreciates" and "the token is short a
monthly call at 2× struck against a lagged average" are not compatible claims, and every honest buyer will
eventually work out which one they own. Either accept the ceiling and market the token as a *rebate* with a
capped upside, or remove it by pricing the sale at the market (§1's fix) — after which the only thing standing
between the protocol and a discount is β, and β < 1 is exactly what makes the sale break even at market.

---

## 12. What survived

Credited because the doc is mostly well-built and these should not be "fixed" by a later revision:

- **The fee-credit identity is clean.** I could not construct a path where credit exceeds fee actually paid:
  500bps, 350bps, `payOnTimeout`, `reverse` (charged once, credited once), sole participant, and one contract
  as poster+worker+verifier all mint `β·f` and no more (T18, `rt1_econ_b.py`).
- **Epoch-splitting is neutral.** `B_e = β·F_e` and credit is pro rata within the epoch, so splitting fees
  across epochs across addresses never increases the total — and forcing or delaying the close moves no value,
  because the mint price is fixed per epoch and the total is proportional. §4.6 is right.
- **Pump-then-sell is provably neutral.** A CPMM round trip is path-independent: pump 2× then sell your whole
  emission nets $2,228 vs $2,267 unpumped, a $38 *loss* (T13, `rt1_econ_b.py`). §4.6's conclusion is right; only
  its stated reason ("costs real slippage") is wrong, and the reason matters because the *permanent* effects in
  §2 survive even where the emission effect does not.
- **Refusing a presale and a bonding curve is correct**, for the reasons given. The error is claiming the fee
  route is not a sale (§1).
- **`try/catch` on `onFee` is right** (a broken sink must not stall settlement); it just needs the accounting in
  §3/§8 behind it.
- **Pro-rata buckets beat a genesis premine**, and "unminted is never reallocated" is the right invariant. §5
  shows the *payer* can be the team, which is a gate problem, not a bucket problem.

---

## Ranked summary

| # | finding | sev | one-line | primary fix |
|---|---|---|---|---|
| 1 | `min` in the mint-price formula | **CRIT** | fee = a size-unbounded sale at `2·p_mint`; profitable at +47%/$ when the market is 3× the reference | `p_mint = max(p_ref, twapAtClose)`; 2× cap on the ratchet only |
| 2 | bond `= D/p`, `p` up-only | **CRIT** | doc's inequality inverted; bonds monotonically decay; 400:1 griefing; 30% of revenue forgone forever for $186–$9.1k | min-observation TWAP for bond sizing; expiring discount; burn instead of round-trip |
| 3 | 60% LP route vs 10% POL bucket | **CRIT** | 7.8× oversubscribed; 52% of every fee strands as USDC with no sink; both sims mint the token leg from nothing | LP share 7.7%, or market-buy the leg; track routed vs received |
| 4 | structural net seller | HIGH | needs external net buying of 0.95F/epoch — 190% of float/yr at gate 1 — just to hold flat; the "11–47%" is the decline, not depth | β ≤ 0.25 while POL < 5F; longer lock; market-bought LP leg |
| 5 | team self-deal | HIGH | 30% ops + 10% insurance + 30.8% tranche ⇒ break-even at POL ≥ 5F, −2.3% where an outsider is −55.9%; 24× cheaper | zero the published ops/insurance/vesting credit; document the team's effective fee as 0.7f |
| 6 | the four gates | HIGH | 1 = one month of fees, 2 = $1.60, 3 = $0; only the $25k cheque is real | counterparty-diverse fee revenue + external funding sources + level ≥ 2 |
| 7 | insurance at face value | HIGH | self-arranged slash of a cheap bond extracts `(1−mkt/p_ref)·V`; one $8k event = 12 epochs of reserve | pay in MAD at `p_ref`, or cap at USDC actually slashed |
| 8 | per-settlement router trades | MED | every accept is a known-size trade; burn front-run $231–$5,455/yr; stale-ratio LP add leaks or strands | batch at epoch close, add at pair reserves, private submission |
| 9 | relayer credit capture | MED | 50% of all emission to whoever owns the posting path; the team's app is that path | add a signed `funder` to `Params` |
| 10 | unpinned `TWAP30`, ordering, multi-asset vault, stage 0 | MED | 50× cost swing on the pump; MAD deposit is stranded; stage 0 ships without the 90-day lock or side buckets | pin every one before deploy |
| 11 | MAD is short a call at `2·p_ref` | MED | standing sale caps the price at 2× a monthly-lagged reference | accept and market it as a rebate, or delist the sale |

If only three things change: **#1, #2 and #3.** They are one-line-to-one-page fixes, each closes a CRITICAL, and
all three are arithmetic rather than judgement. #4 and #5 decide whether the token should exist at all.

---

## Reproduce

```
cd docs/proposals/token-sim
python3 rt1_econ.py      # T1-T12: sale price, mint vs market, realised rebate, team ledger, gates, bonds, manipulation, insurance, MEV, ceiling
python3 rt1_econ_b.py    # T13-T18: pump neutrality proof, ratchet payload, price drift, relayer toll, vault gap, credit identity
python3 rt1_econ_c.py    # T19: the LP route's 7.8x shortfall
python3 rt1_econ_d.py    # T4b-T4d: closed form h=(X+0.6F)/(X+1.1F), team/outsider break-evens, gate-1 month
```

Every figure in this document is one of those printed lines. Where a figure disagrees with `sim_redo.py` or
`pool_redo.py`, the disagreement is stated in §0 and traced to a specific line of those scripts.
