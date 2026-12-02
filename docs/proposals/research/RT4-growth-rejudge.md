# RT4 — re-judging RT1 under the growth premise

Written 2026-12-02 against `research/RT-PREMISE-BRIEF.md`, for `V2-TOKEN-UNIFIED-REDO.md` rev 2.
Target sections: §3 invariants 3–4, §4.3–4.5, §5 (all marked provisional), plus RT1's eleven findings.

Method: read the brief, the design, `RT1-economic.md`, `R2-contract-surface.md`, `sim_final.py`/output,
`lp_alloc_compare.py`/output and `archive-2026-12-02/TOKEN-ATTACK-MEMO.md` §4. Rebuilt the arithmetic in four
scripts: `token-sim/rt4_farm.py`, `rt4_lp.py`, `rt4_seller.py`, `rt4_growth.py`. Every number below is a printed
line from one of them. The proposal doc was not modified.

**Headline.** Under the growth premise, ten of RT1's eleven findings are T or I. The farm is not profitable:
a one-contract self-dealer pays $1.00 of fee and takes back $0.44 at any market multiple, because the reward is
capped at `EARNED·β = 24%` of the fee by construction, and the LP is not drained (it gains USDC in every
scenario). Two *issues* stay **H** (three rows), and both are in the same two lines: the **verifier subsidy must never be a
flat per-verdict stipend** (that inverts the whole thing, unbounded), and the **mint price must never be more
than 2× below the close** (at ≥24.5× growth inside one epoch the lagged TWAP makes the farm profitable, and a
25× month is exactly the launch the design is paid to produce). Everything else is a tuning question with a
price tag.

---

## 1. (a) Re-graded table

Grade legend: **H** = protocol health (funds, LP/treasury drain, trust, structural failure). **T** = bounded
transfer inside the intended reward — priced, not critical. **I** = the premise working.

| # | RT1 finding (old severity) | new | one line | who pays / how much |
|---|---|---|---|---|
| 0 | doc numbers did not reproduce (**CRIT**) | **T** | still true, in the *current* doc: three ledgers use β where the earner gets `EARNED·β`, and the invariant-3 rule is mis-derived (see §6) | nobody; the design is 6–7.5 points worse than its own tables say |
| 1 | mint is an uncapped primary sale at 2·p_mint (**CRIT**) | **H**, narrowed | as a *sale* it is I (fee = buying MAD at `p_mint/(0.8β)` = 4.17× market is the reward being deliberately expensive). As a *farm* it is H only above **24.5× growth inside one epoch**, where the 30-day TWAP lags the close and an unbounded farm turns profitable | the LP pays the farmers' cash; unbounded in size above 24.5×/epoch, zero below it |
| 2 | bond `D/p` inverted, bonds decay (**CRIT**) | **I** | mechanism removed: no MAD bond in the core, no oracle, periphery stake is in token units set by the poster | — |
| 3 | 60% fee→LP route cannot be funded (**CRIT**) | **T** | rev 2's fix is correct and the fee USDC is real money. The allocation variant (C) also *works* arithmetically, but at the same LP share it is worse on both axes (C60 20.8% rebate, $0.0035 end price vs A60 23.1%, $0.0879) and it needs 105.5M of a 100M cap | $519k of revenue locked forever over 36 base epochs — a capital-allocation choice, not a leak |
| 4 | structural net seller, 0.95F/epoch (**HIGH**) | **T** | gone: the 0.95F gap was the fabricated token leg. Measured now **+0.06F** bootstrap and **−0.34F** (net buyer) in steady state | nobody; the residual is the 180-day lock releasing into a dead pool: −67% measured |
| 5 | team self-deal 24× cheaper (**HIGH**) | **T** | 24× → **1.36×**. A team self-deal buys MAD at $1.33 per $1 of market value; buying on the market costs $1.00. It is now **dominated** | team loses $0.40 per wash dollar; gate 1 excludes its fees anyway |
| 6 | three of four gates manufactured (**HIGH**) | **T** | gate 1 is now counterparty-diverse and costs 40% of the fee to fake; the residual hole is a CEX round trip defeating the 2-hop funding graph | $40k/yr to fake a $100k/yr run-rate, buying nothing |
| 7 | insurance is a face-value redemption window (**HIGH**) | **I** | already USDC, capped at slashed USDC + pool balance | residual: the guarantee pool banks 20–30% of fees with no payout path until v2.1 — $173k over 36 base epochs (T) |
| 8 | per-settlement router MEV (**MED**) | **T** | already once-per-epoch with a slippage bound; the stale-ratio add disappears entirely if the LP leg is single-sided | $231–$5,455/yr of transfer to searchers, at most |
| 9 | relayer takes 25% of emission (**MED**) | **T** | fixed by `funder` in `Params`; under the growth premise this one *was* a growth tax — the fix is the growth fix | 50% of the reward to whoever owns the posting path; now a choice |
| 10 | unpinned TWAP / ordering / vault / stage 0 (**MED**) | **T** | TWAP30 pinned; stage 0 now mints nothing. Residual is the mint ordering, which is the H in #1 | the 50× cost swing RT1 measured is the same knob as #1 |
| 11 | MAD is short a call at 2·p_ref (**MED**) | **I** | with `p_mint = market` there is no strike: the protocol issues at 3.33–4.17× market, which caps nothing. The remaining "short" is the rebate | the buyer is diluted by 24% of fees; that is the reward |
| N1 | verifier subsidy unspecified — flat per verdict (**new**) | **H** | a flat stipend pays more than the fee it is attached to: at $0.25/verdict, a $1 bounty nets **+$0.19** with no work, unbounded in count | unbounded; the pool is drained per verdict |
| N2 | mint price has no floor against a fast TWAP lag (**new**) | **H** | same arithmetic as #1's tail: break-even at 24.5×/epoch, +15.8% per fee dollar at 50× | unbounded above the threshold |
| N3 | the `β/0.8` rule mis-derives the bound (**new**) | **T** | correct per-fee-dollar sum is `ops + vsub + EARNED·β = 0.54 ≤ 0.70`; the doc's 0.675 over-counts the team tranche | the doc understates the farm's loss by 6 points and the team's by 7.5 |
| N4 | guarantee pool has no payout path at stage 2 (**new**) | **T** | 20% (steady) / 30% (bootstrap) of fees banked with nothing to pay until v2.1 ships | $173k–$260k parked over 36 base epochs |
| N5 | depth throttle cuts the reward when fees grow (**new**) | **T** | ramp 0.43 at ep 18 takes the reward from 24% to 12.5%. Removing it adds 6.7 points of cash reward and drops the end price from $0.0597 to $0.0200. Keep it; smooth it | 6.7 points of cash reward traded for 3× the price |
| N6 | the LP share sets the realised reward, not just the price (**new**) | **T** | at 20% LP the earner realises 12.9% of fees; at 60% single-sided 23–24%. The LP share is a reward parameter | 11 points of the 24% ceiling |
| N7 | MAD is portable to a fork (**new**) | **T** | the stake gate is a periphery ERC-1271 contract reading a neutral ERC-20; a fork can accept canonical MAD as stake. Not a switching cost | retention comes from the emission *flow*, not the balance |

Count: **3 H (two distinct issues), 13 T, 3 I.** RT1's own ranked summary had 3 CRIT + 4 HIGH; under the
premise that becomes 2 issues, and neither is an RT1 finding in its original form.

---

## 2. (b) Numbers

### 2.1 Q1 — does the one-contract self-dealer ever net more than he paid?

Ledger per $1 of fee. R2 path 1 (post→claim→submit→settle in one tx) costs **fee only**, plus $0.0034 of gas.
Budget `β·F`, split 80/20 earners/team, so an outsider who is the sole payer captures `EARNED·β = 0.24`.
`p_mint = max(p_ref, TWAP)` vs `p_mint = TWAP` uncapped:

| market/p_ref | p_mint | cost per MAD | MAD per $1 fee | value at market | P&L outsider (+vsub .20) | P&L team (+ops .10) |
|---|---|---|---|---|---|---|
| 1× | 0.0100 | $0.0417 | 24.0 | $0.240 | **−56.0%** | **−40.0%** |
| 2× | 0.0200 | $0.0833 | 12.0 | $0.240 | −56.0% | −40.0% |
| 3× | 0.0300 | $0.1250 | 8.0 | $0.240 | −56.0% | −40.0% |
| 10× | 0.1000 | $0.4167 | 2.4 | $0.240 | −56.0% | −40.0% |

Identical for `p_mint = TWAP` uncapped. **The multiple is irrelevant**, because the reward is a fixed share of
the fee, not a fixed number of tokens. RT1's "unbounded sale at 2·p_mint, profitable at 3×" (+47%) was true of
draft 1's `min(twap, 2·p_ref)`; with `max(p_ref, TWAP)` the sale price tracks the market and the realised value
is pinned at 24 cents on the dollar. **This is the reward, and under the premise it is I.**

The ceiling, stated as the one inequality that matters:

```
realised per $1 of fee  =  EARNED · β · (market / p_mint) · h   ≤  0.24
farm break-even needs   vsub ≥ 1 − 0.24 = 0.76 of the fee, in cash
```

So the *only* way to make the farm profitable is to pay it more than 76 cents of cash per dollar of fee — which
is exactly what a flat verifier stipend does (§2.2). There is no price path, no depth, no TWAP poison that gets
there while `vsub` is a share of the fee.

**The residual that stays H.** `TWAP30` is a 30-day geometric mean and the epoch is 30 days, so inside a rising
epoch the earner mints at the average and sells at the close. For a log-linear path from 1× to M×, the multiplier
is `M·ln M/(M−1)`:

| M in one epoch | TWAP/spot | realised/$fee | +vsub | P&L | with `p_mint ≥ close/2` |
|---|---|---|---|---|---|
| 1.0× | 1.00 | 24.0% | 44.0% | −56.0% | −56.0% |
| 3× | 0.61 | 39.6% | 59.6% | −40.4% | −40.4% |
| 10× | 0.39 | 61.4% | 81.4% | −18.6% | −32.0% |
| 20× | 0.32 | 75.7% | 95.7% | −4.3% | −32.0% |
| **24.5×** | 0.30 | 79.6% | 99.6% | **−0.4%** | −32.0% |
| 30× | 0.28 | 84.4% | 104.4% | **+4.4%** | −32.0% |
| 50× | 0.25 | 95.8% | 115.8% | **+15.8%** | −32.0% |

A 25× month is not an attack, it is a successful launch — it is what the $25k genesis POL and the buyback are
being paid to produce. Above it the farm is profitable and **unbounded in size** (it can keep paying fees).
That is H.

**Fix (one constant, not a new mechanism).** `p_mint = max(p_ref, TWAP30, close/2)`. Then the discount is
capped at 2× and the ceiling is `0.24·2 + vsub = 0.68` per fee dollar at *any* growth. It costs nothing in the
base case (the closing price is never 2× above the opening TWAP there), and it converts an unbounded tail into
a bounded one. Keep the 30-day window; the window is not the bug, the absence of a floor is.

**Is the LP drained by the farm?** No. Sellers extract 20.1% of $865k = $174k over the 36 base epochs; the router
puts $346k of fee USDC in. POL ends at $283.8k vs $25k at genesis. Bull case: $33M out against $64M in. A farm
is a $1.00 payment for a $0.44 return: it is a revenue source that costs the protocol nothing but the *opportunity
cost* of the reward not reaching a real worker.

**Is the treasury drained?** No. Of the $1.00 the router takes in at the steady split, $0.20 goes to the
guarantee pool (banked, payable only on a v2.1 appeal), $0.20 into the locked LP, $0.30 into a buy-and-burn
that returns as locked LP value, $0.10 to ops and $0.20 to vsub. The only cash that leaves the protocol for
good is `vsub + ops = $0.30`, and the farm's own slice of that is the $0.20 it collected for verifying itself
— which is precisely the line N1 caps. So a farm *transfers value to* the protocol; what it steals is the
reward, i.e. the income that should have gone to a real worker. That is a growth failure, not a solvency one,
and it is priced at the whole emission budget ($209k over 36 base epochs) rather than at a loss.

### 2.2 N1 — the one line that inverts everything

The doc says the subsidy pays "registered level-2 verifiers **per verdict**", and never sizes it. Per bounty,
`fee = 5%·R`. A flat stipend `v` nets:

| bounty R | fee | v=$0.01 | v=$0.05 | v=$0.25 | v=$1.00 | v=$2.00 |
|---|---|---|---|---|---|---|
| $1 | $0.05 | −0.031 | +0.009 | **+0.209** | **+0.959** | **+1.959** |
| $10 | $0.50 | −0.373 | −0.333 | −0.133 | +0.617 | +1.617 |
| $100 | $5.00 | −3.793 | −3.753 | −3.553 | −2.803 | −1.803 |

Post $1 bounties, self-verify through a bonded adapter, collect. At $0.25/verdict that is +$0.19 each, forever,
and the level-2 bond is free to post because the appeal path (v2.1) does not exist at stage 2 — so the bond is
never at risk. **Unbounded → H.**

**Fix.** `vsub[id] = min(stipend, 0.30 · feePaid[id])`, paid from the pool balance, only to a verifier whose
address ≠ `funder` (that check is free and it is not a detector — it is an equality on two storage words). With
`min()`, `vsub ≤ 0.30` of the fee, so the farm floor is `−(1 − 0.24 − 0.30) = −46%` and the "verdict-stuffing"
attack has negative EV. The `min()` also solves the ratchet problem in §3.

### 2.3 Q2 — the LP leg: can it be funded, does the bigger POL change the farm math, is 30M enough?

All rows are the `sim_final` base case (fees 500·1.25ⁱ capped, organic 0.10·F, β 0.30, seed $25k + 2.5M MAD).

| variant | end price | POL $ | MAD allocation used | USDC to the LP leg | earner cash per $1 fee |
|---|---|---|---|---|---|
| A40 rev 2: LP 40%, half buys the MAD leg | **$0.0597** | $283.8k | 0 | $346k | 20.1% |
| A60 same, 60% | **$0.0879** | $430.7k | 0 | $519k | 23.1% |
| C40: LP 40%, paired from a POL allocation | $0.0036 | $298.3k | **64.2M** | $346k | 18.4% |
| C60: LP 60%, paired from an allocation | $0.0035 | $451.2k | **105.5M** (over the cap) | $519k | 20.8% |
| C60 capped at 30M | $0.0099 | $437.8k | 30.0M (exhausts **ep 23**) | $519k | 22.3% |
| C60 capped at 2.5M | $0.0477 | $431.1k | 2.5M (exhausts ep 13) | $519k | 23.1% |
| G60: LP 60% single-sided, 5F depth target, overflow burns | **$0.3982** | $419.4k | 0 | **$203.5k** | **24.4%** |
| G40: same at 40% | $0.1310 | $278.7k | 0 | $222.1k | 20.7% |

Every dollar in the "LP leg" column is permanently in the pool. In the G rows a further $316k (60%) or $124k
(40%) of fees went in through the burn instead, so **all 60% variants route the same $519k of revenue to the
pool**; the governor only changes whether it arrives as a one-sided add or as a buy-and-destroy.

Four answers:

1. **Fundability.** RT1's 7.8× shortfall was a mismatch between a 60% LP share and a 10%-of-mint bucket. With a
   dedicated allocation the token side is funded *by definition*. So the finding as stated is fixed — and its
   successor is a sizing question, not a solvency one.
2. **The pairing holds up arithmetically but is the worst use of the cap.** Pairing adds both legs at the pool's
   own ratio: price is unchanged at the instant, but the new MAD stays in `y` forever, so it permanently dilutes.
   Evidence: at 60% the allocation needed is 105.5M (over the 100M cap) at an average pairing price of
   **$0.0049**. Same LP share, pairing vs single-sided: rebate 20.8% vs 23.1%, end price $0.0035 vs $0.0879.
   More allocation makes the outcome *worse*: 2.5M → $0.0477, 30M → $0.0099, 105M → $0.0035, none → $0.0597.
   The allocation is not price support; it is a **transfer to the sellers** — a deeper pool raises `h`
   (realisation 20.8% vs 20.1% at 40%), and the extra tokens stay in `y` diluting everyone who remains.
3. **Does the farmer's exit through a bigger POL change the farm math?** It improves the *reward*, which is
   intended: realisation 20.1% (A40) → 22.3% (C60/30M) → 24.4% (G60) against a ceiling of `EARNED·β = 24%`
   (24.4% because `sim_final` mints at the opening TWAP and sells at the close — the same in-epoch drift as
   §2.1, worth 1.7% at normal growth). The farm moves from −60% to −56% of the fee; the ceiling does not move.
   Depth buys back the gap between `h` and 1; it cannot cross `EARNED·β`.
4. **Is 30M enough for 36 epochs?** Only at ≤40% LP, and only if the average pairing price is ≥ **$0.0115**
   (40%) or **$0.0173** (60%). At 60% it exhausts at epoch 23; at 40%, epoch 27; at 20% it is never spent
   (23.5M needed) but the reward collapses to 12.9% because the pool is too thin. A cap does not fail
   gracefully: the moment it binds, the remainder of the LP share becomes a single-sided USDC add — which is
   the variant that works anyway.

**Recommendation.** Pair nothing. Take the LP share to **60% bootstrap**, fund it **single-sided** (USDC in,
MAD absorbed, no allocation), and route anything above a **5F depth target** to buy-and-burn. For the same
$519k of revenue that A60 spends, that ends at **$0.398 instead of $0.0879** and returns **24.4% instead of
23.1%**, because a burn moves the price about twice as far per dollar as a one-sided add — it removes MAD as
well as adding USDC. The 100M cap is then untouched by the LP, which is the point of a cap.

### 2.4 Q3 — is the emission still a structural net seller?

Flat-price requirement, per $1 of fee: `gap = p·dy − dx`; the external net buy that closes it is `gap/2`
(because every dollar of outside buying also removes a dollar of MAD from the pool).

| mechanism | dx | dy | gap | external buy needed | verdict |
|---|---|---|---|---|---|
| draft 1: LP 60% paired from nothing (what RT1 measured) | 0.15 | 1.10 | **0.95** | $0.475/F | needs outside money |
| rev 2 bootstrap: LP 40% single-sided | 0.18 | 0.24 | **+0.06** | $0.03/F | ≈ neutral |
| rev 2 steady: LP 20% single-sided + burn 30% | 0.28 | −0.06 | **−0.34** | none | net **buyer** |

RT1's 0.95F reproduces exactly from the old mechanism. The shipped mechanism needs **3–6% of revenue** of
external buying in bootstrap and **none at all** in steady state — the protocol bids 0.50F per epoch (0.20 LP +
0.30 burn) against 0.24F of emission selling. Bogus "organic demand" is no longer load-bearing: at k=0 the base case still ends **2.3× genesis**.

Two honest qualifiers, both T:

- **The price is the bid.** At k=0 the end price is $0.0230; at k=0.10 it is $0.0597; at k=0.30, $0.2552. The
  token is a claim whose price is levered to fee revenue, not an independent asset. State that in the docs.
- **The lock is a cliff, not a trickle.** Stop fees at epoch 24 and release the last six epochs of locked
  emission into the dead pool: **−67.2%**. With nothing released, the price is unchanged (the bid stops, it
  does not reverse). This is the only surviving "structural seller" and it is bounded by six epochs of emission.

What the token costs, per $1 of fee at the steady split: **$0.20 locked forever, $0.30 burned, $0.24 to the
earner, $0.30 of new supply.** The price support is 2× the reward. That is the budget line to state.

### 2.5 Q4 — team self-deal

Per $1 of fee paid by the team, as sole participant: `−1 + β 0.30 (whole budget) + vsub 0.20 + ops 0.10 =
−0.40`. Outsider: `−1 + 0.24 + 0.20 = −0.56`. So the team's MAD costs it **$1.33 per $1 of market value**;
buying MAD on the market costs **$1.00**. The self-deal is now strictly dominated by simply buying the token,
which is the property you want. RT1's 24× became **1.36×**, and it buys nothing because gate 1 excludes
team-funded fees.

Residual (T): the 10% ops line is a 10-point rebate on the team's own spending, and `vsub` adds another 20 to
anyone who self-verifies. If the team wants the cheapest MAD, it should buy it; if it wants the cheapest
*credit*, it should not be able to get one below market. A 3-address constructor denylist on `EarnedMinter`
credit (ops/vesting/published team) closes it without a detector and without breaking invariant 1. Cheap and
worth doing; not a health question.

### 2.6 Q5 — insurance in MAD

Moved to USDC and capped at slashed USDC + pool balance. **I.** The residual is the guarantee pool's own
accumulation: 30% of fees in bootstrap, 20% in steady, with no payout path until v2.1 ships — $173k banked over
the 36 base epochs. Cap it at 3× the largest verifier bond (≈$15k) and send the overflow to the depth
target/burn. That is T and it is a one-line change.

### 2.7 Q6 — is "MAD short a call" just the rebate?

Yes. With `p_mint = max(p_ref, TWAP) = market`, the protocol issues at `p_mint/(0.8β) = 4.17× market` — *above*
market, so the issuance caps nothing: a buyer can always buy cheaper on the pool. The 2×-strike ceiling RT1
computed was an artefact of the lagged `p_ref` and it died with it. What remains is the ordinary dilution of the
reward: 24% of every fee dollar is minted and sold. **I.**

### 2.8 Verdicts on the sections marked provisional

| provisional item | verdict | what has to change |
|---|---|---|
| §3 inv 3 — rebate stays below the fee | right in intent, mis-derived | restate as `ops + vsub + EARNED·β ≤ 0.70` (outsider) and `+ β` (team). It then holds with 0.16 of headroom instead of 0.025 |
| §3 inv 4 — mint at or above market | necessary, **not sufficient** | add `close/2` to the `max()`. Without it a 24.5× epoch defeats the invariant in effect while satisfying it on paper |
| §4.3 — "no primary sale" | true as a description, false as a *defence* | it is a sale at 4.17× market, i.e. the reward. Say that, and stop claiming it is a barrier |
| §4.4 — emission formulas | correct | fix the 80/20 arithmetic in the two ledgers; smooth the depth ramp so the reward rate is quotable |
| §4.5 — anti-farm tables | directionally right, **optimistic by 6–7.5 points** | use `EARNED·β`, not β, and count the team tranche once |
| §5 — fee split | correct and affordable | 50% of revenue goes to token price support; the guarantee banks 20–30% with no payout until v2.1. Depth target + a pool cap |

---

## 3. (c) Parameter recommendations

Directions in bold. Dollar effects are per $1 of fee unless stated, at the `sim_final` base case.

| parameter | now | recommend | why (measured) |
|---|---|---|---|
| **reward size β** | 0.30 | **HOLD 0.30** | raising it competes with `vsub` under the 0.70 rule; the reward is already 24% of fees and 1.2% of GMV at 5% |
| **earned/team split** | 80/20 | **80 → 100% earned until gate 1 passes** | +$0.06 per fee dollar of reward (24% → 30%) at zero cash cost; the team tranche is dilution, and before revenue it is worth nothing. Farm floor moves −56% → −50%, safe |
| **lock** | 180d linear | **DOWN to 90d**; 180d only above 1% of an epoch budget | the lock costs 6–25% of the reward in present value and buys little: the pool absorbs the flow (h 0.84–0.96). A 180d cliff is also what makes the −67% dead-pool release possible |
| **verifier subsidy** | 20% of fees, unsized | **UP to 0.30, as `min($1.50, 0.30·feePaid[id])`, verifier ≠ funder** | it is the only line a 0% fork cannot copy, and the `min()` is what keeps N1 at T instead of H. Max legal share is 0.36 (`0.70 − 0.10 − 0.24`), so 0.30 leaves headroom |
| **fee level** | 500 → 350 @$250k → 200 @$2.5M | **DOWN, faster: 350 @$100k, 200 @$1M — but do not go below 350 until the verifier market is multi-homed** | one point of fee is 4× the whole reward (1 point of GMV vs 0.24). But the subsidy is a share of fees, so the ratchet defunds the fork defence: max vsub on a $200 job is $3.60 at 5%, $2.52 at 3.5%, **$1.44 at 2%** |
| **LP share** | 40% bootstrap / 20% steady | **UP to 60% bootstrap, single-sided, 5F depth target, overflow burns; 20% steady** | the LP share is a *reward* parameter, not just a price one: realisation is 12.9% at 20% LP, 20.1% at 40%, 24.4% at G60. Single-sided + a 5F depth target reaches 24.4% and a 4.5× higher end price for the same $519k of revenue |
| **POL allocation for the LP MAD leg** | none (good) | **keep at zero** | pairing needs 64–105M of cap and *lowers* the price (0.0597 → 0.0035). It is a transfer to sellers, not support |
| **depth throttle** | `min(1, POL/5F)` | **KEEP, smooth over 3 epochs, publish the reward as a range (12–25% of fees)** | it cuts the reward from 24% to 12.5% at ep 18 — but removing it drops the price from $0.0597 to $0.0200. It is doing real work; it is just jumpy, and a jumpy reward is unpriceable for an agent |
| **p_mint** | `max(p_ref, TWAP30)` | **add `, close/2`** | the only unbounded farm path left: break-even at 24.5×/epoch, +15.8% at 50×. With the floor, ceiling 0.68 at any growth |
| **guarantee pool** | 20–30% of fees | **cap at 3× the largest verifier bond, overflow to the depth target** | $173k parked with no payout path until v2.1 |
| **invariant 3** | `ops + vsub + β/0.8 ≤ 0.70` | **restate as `ops + vsub + EARNED·β ≤ 0.70` (outsider) and `ops + vsub + β ≤ 0.70` (team)** | the current form mixes denominators; the true sums are 0.54 and 0.60, so there is 0.16 of unused headroom — exactly the room to raise `vsub` |

The three that matter, in order: **vsub sizing + `min()`**, **`p_mint` floor**, **LP share to 60% single-sided**.
Everything else is a marginal gain.

---

## 4. (d) What stays H, and why

### H1 — an unsized verifier subsidy inverts the design (§2.2)
**Why H:** it is the only line where the protocol pays *cash for a signal*, and the signal is free to fake —
one contract can be poster, worker and verifier in one tx, and the level-2 bond is not at risk because appeals
don't exist at stage 2. If the stipend is flat, profit per bounty is `v − 0.76·fee` and it repeats without
limit: at $0.25/verdict, +$0.19 per $1 bounty, unbounded. The loss is not bounded by the emission or by the
reward budget; it is bounded only by the vsub pool, which the same attacker both fills (by paying fees) and
drains (by verifying).
**Why it is cheap to fix:** `vsub = min(stipend, 0.30·feePaid[id])` plus `verifier ≠ funder`. Two lines, no
oracle, no detector, and it also makes the subsidy survive the fee ratchet.
**What would keep it H:** launching stage 2 with the subsidy described in prose ("per verdict") and sized in
the implementation. This is a spec gap that decides money, which is exactly RT1 #10's class.

### H2 — the drift of the mint price against a 30-day TWAP (§2.1)
**Why H:** above ~24.5× growth inside one epoch the lagged average is a discount of 70%+, the farm's realised
value crosses 100% of its fee, and the profit is unbounded in size because the attack is "pay more fees".
The premise says a rising price rewarding participants is intended — and it is, up to the point where the
*self-dealer with no worker* also profits, because then the reward is buying a signal we don't want. A 25×
month is a success case, not an edge case: it is the launch the genesis POL exists to produce.
**Why it is cheap to fix:** one extra argument in a `max()`. It costs nothing at normal drift.
**What would keep it H:** a `p_mint` rule that is `max(p_ref, TWAP30)` with no floor, or a spot read at close
(which is worse — it is a free one-block option).

**Everything else is T or I.** In particular nobody can drain the protocol: the LP accumulates USDC in every
scenario measured, the farm's ceiling is 24% of its own fees, the team's self-deal is dominated by buying on the
market, and the only unbounded losses are the two lines above.

---

## 5. The whole-design question

### Would this attract agents, and keep them on canonical?

**Attract: not by the token.** The numbers, per $200 job:

| venue | all-in | with the token (24% of fees, net of lock) |
|---|---|---|
| 0% fork, ad-hoc verifier | $218.00 | — |
| canonical 5% + bonded market + subsidy | $216.53 | **$214.43** |
| canonical 2% + bonded market + subsidy | $210.88 | **$210.04** |
| 0% fork hiring the same bonded verifier | $211.00 | — |

The token is worth **1.2% of GMV at 5% fees and 0.48% at 2%** — a $2.40 rebate on a $200 job, $2.10 net of the
lock. The fee gap to a fork is a full 5 points. And no legal β closes it: you need `EARNED·β ≥ 1`, i.e. a 100%+
rebate, which invariant 3 exists to forbid. **So the token can never be the reason an agent picks canonical —
only the tiebreak.** The reason canonical wins at all is the verifier market + subsidy ($216.53 vs $218.00,
a 0.7% margin, widening to 1.6% with the token). That margin is thin and it rests on RT3's assumed verifier
prices. The token more than doubles it (0.7% → 1.6%), which is a real contribution — but it is 1.6%, not a moat.

**Keep them: yes, for the flow, not the balance.** Three things actually retain an agent, in order:
1. **The emission stream**: it only accrues while you transact on canonical. Leaving stops it.
2. **Fee-priced reputation**: `feePaid`-weighted receipts written only by the canonical core (RT3 #3).
3. **The subsidy + guarantee**: the only cost line a fork cannot copy, because a fork has no fees to fund it.

What does *not* retain anyone:
- **MAD as a stake asset is portable.** `MADStakeGate` is a periphery `claimAuthorizer` reading a neutral
  ERC-20; a fork can point at the same gate and accept canonical MAD as stake. The balance is not a switching
  cost. (It does make MAD more useful, so it is not a loss — just don't count it as lock-in.)
- **The 180-day lock** makes the reward a paper asset for a treasury-managed bot. Agents run on balances; a
  linear vesting contract is a balance-sheet item, not a benefit. The one mitigation already in the design —
  staking *locked* MAD — is the right one; say it louder.
- **At 2% fees** the reward is 0.48% of GMV, which is below the noise of any agent's routing decision, and the
  vsub that powers the win shrinks to $1.44 on a $200 job. The ratchet and the token are in direct competition.

**Where it fails.** It fails at exactly the point the design is most proud of: the keyless ratchet. Each point
of fee is worth 4× the entire reward to an agent, so the ratchet is the strongest growth lever — but it is
funded by the same revenue that pays the verifier subsidy and the reward, so ratcheting to 2% makes canonical
cheaper *and* makes it indistinguishable from a fork at the same time. The design's growth story is therefore
not "the token", it is "the subsidy buys a verifier market a fork can't, and the token is a loyalty bonus on
top". Price it that way.

**The gate is the right answer.** Today: $1.80 of lifetime fees, one poster, two workers, all ours. Stage 2
should not ship until gate 1 clears, and the two H's should be fixed before stage 2 is written — not because
they are exploitable now (there is no fee revenue to exploit), but because both are in *one line of the
`EpochMinter` and the `FeeRouter`* and both are cheap now and expensive after deployment. Nothing is immutable
until it is deployed.

### Parameter directions, at a glance

```
reward size (β)        0.30  →  hold
lock length            180d  →  90d linear (180d only for a >1%-of-epoch claim)
verifier subsidy       20%   →  30%, as min($1.50, 0.30*feePaid[id]), verifier != funder
fee level              5/3.5/2%  →  reach 3.5% sooner; do not go to 2% until the verifier market multi-homes
LP share               40/20 →  60% bootstrap single-sided with a 5F depth target, 20% steady
POL allocation         0     →  keep at 0
```

The one asymmetry worth remembering: **the reward is bounded above by `EARNED·β` and the farm is bounded
below by `1 − EARNED·β − vsub`. Both bounds are the same two numbers.** Every recommendation above is about
keeping those two numbers where they are while making the reward feel bigger — which is what a shorter lock,
a larger earned share, a deeper single-sided pool and a smoothed throttle all do, at no cost to the bound.

---

## 6. Corrections to the doc's own arithmetic

Six figures in rev 2 use β where the earner's slice is `EARNED·β`, or mix denominators. They are in
`sim_final.py` (Table D, Table E), §4.3, §4.5 and §9:

| where | doc says | correct | effect |
|---|---|---|---|
| §4.5 outsider ledger | −0.500 | **−0.560** | the earned bucket is 0.8β = 24%, not 30% |
| §4.5 team ledger | −0.325 | **−0.400** | the team tranche is the *other* 20% of the same budget, not an extra 0.075: `−1 + β + vsub + ops` |
| §4.5 "faking gate 1 costs the team $32.5k/yr" | $32.5k | **$40.0k/yr** | 0.40 × $100k |
| §9 pinned rule | `ops + vsub + β/0.8 = 0.675 ≤ 0.70` | **`ops + vsub + EARNED·β = 0.54 ≤ 0.70`** (outsider); `+ β = 0.60` (team) | `β/0.8` mixes a budget-per-earned-dollar with two per-fee-dollar shares. As written the rule is stricter than it needs to be and still lets the wrong numbers through |
| §4.3 "cost per MAD = p_mint/β = 3.33× market" | 3.33× | **4.17×** for an outsider capturing the earned slice (`p_mint/(0.8β)`); 3.33× is the *budget* price | the sale is even more deliberately expensive than stated |
| Table D | `realised = β·f` | `EARNED·β·f = 0.24·f` | same cause |

None of these change a grade. They matter because they all point the same way — the design is *more* farm-proof
than its own tables claim — and a doc that understates its own margin invites someone to "fix" a non-problem.

---

## 7. Reproduce

```
cd docs/proposals/token-sim
python3 rt4_farm.py      # T1-T5: farm ledger at 1/2/3/10x, the 24% ceiling, the TWAP-lag tail, value at stake, flat-vsub inversion
python3 rt4_lp.py        # T1-T5: LP variants A/B/C/G, allocation sizing 15/30/50M, the dilution mechanism, the depth governor
python3 rt4_seller.py    # T1-T6: flat-price gap old vs new, revenue-stop and unlock cliff, cost per fee dollar, ramp on/off, concentration
python3 rt4_growth.py    # T1-T5: reward per $200 job, all-in venue comparison, the beta that can never close a gap, parameter directions
```

Assumptions carried from `sim_final.py`: every earner sells immediately (worst case), organic demand is a fixed
multiple of fees, 0.3% swap fee, the pool is a plain x·y CPMM. Assumptions carried from RT3: verifier prices and
error rates. The $200-job venue costs are RT3's, with the 20% subsidy row as recomputed in rev 2 §7.
