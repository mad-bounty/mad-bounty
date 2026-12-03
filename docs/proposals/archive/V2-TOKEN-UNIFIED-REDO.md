> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# MAD Bounty v2 + MAD token: one unified design (rev 2, post red-team)

Rev 3 (2026-12-02, after Stephen's premise correction + RT4): earlier rounds graded "a participant earns more
when the token price rises" as a break. That was wrong — the token exists to reward the people who grow the
protocol, and a rising price is the reward working. RT4 re-graded every RT1 finding against
`research/RT-PREMISE-BRIEF.md`: **13 of 16 are T (transfer) or I (intended)**, and only two things stay H
(both one-line fixes, both in §4.4/§5). §12 keeps the full disposition.

> **TOKENOMICS NOT FINAL (Stephen 12-03).** Sections 4, 4A, 5 (router split), 9 (token rows) and 10.2 are a
> working draft that still needs to get better. Do not quote token numbers externally, do not build `EpochMinter`.
> The v2 **core** decisions in §6 and §11 (REFUND removed, fee 500 max admin-down-only, launch gate) are settled.

Status: **proposal, nothing deployed.** Written 2026-12-02 as an independent redo. The earlier drafts in
`archive-2026-12-02/` were not opened until this document was final (§13 compares them afterwards).
Draft 1 of this redo was broken by three red teams. It is kept as `V2-TOKEN-UNIFIED-REDO.draft1.md`, and
every finding against it is dispositioned in §12.

## Provenance: model per turn

| turn / agent | work | model |
|---|---|---|
| parent T1 | skill load, recon, live chain reads, research dispatch | claude-opus-5.5 (`0g-anthropic`) |
| R1 subagent | token/launch/fork research, 57 sources (`research/R1-token-mechanisms.md`) | claude-opus-5.5 |
| R2 subagent | 22 Foundry proofs on the live core + mainnet fork (`research/R2-contract-surface.md`, `test/redo/`) | claude-opus-5.5 |
| parent T2 | draft 1, `sim_redo.py`, `pool_redo.py`, red-team dispatch | claude-opus-5.5 |
| RT1 subagent | economic red team, 4 sims (`research/RT1-economic.md`) | claude-opus-5.5 |
| RT2 subagent | contract red team, 6 Foundry PoCs (`research/RT2-contract.md`, `test/redo/rt2/`) | claude-opus-5.5 |
| RT3 subagent | fork/agent red team, 4 fork tests (`research/RT3-fork-agent.md`, `test/redo/rt3/`) | claude-opus-5.5 |
| parent T3–T4 | re-ran all red-team proofs, `sim_final.py`, this rev 2 | claude-opus-5.5 |
| rev4 subagent | rev 4: two-tier gates, bootstrap redesign, glide, trust-primitive, `sim_rev4.py`, §4+§4A+§10 rewrite | claude-opus-5.5 |

Proofs, all re-run by the parent: `forge test --match-path 'test/redo/*'` gives R2 22/22, RT2 6/6, RT3 4/4.
All numbers in §4–§5 and §10 come from `token-sim/sim_rev4_output.txt` (rev 4); re-run `python3 token-sim/sim_rev4.py` to reproduce them.
`token-sim/sim_final.py` remains for rev 2/rev 3 reference.

---

## 1. Ground truth (live reads 2026-12-02)

| fact | value | source |
|---|---|---|
| core | `0xa2Be…f850`, immutable, no owner | `deployments/base-mainnet.json` |
| bounties | 46 posted: 36 Paid, 5 Cancelled, 2 Burned, 1 Refunded, 2 Open | `data.json`, `nextId()` = 47 |
| distinct posters / workers | **1 / 2, all three wallets ours** | `data.json` + key derivation |
| lifetime fees | **$1.80**, equal to the treasury's USDC balance | `cast call balanceOf` |
| treasury | an **EOA** (`cast code` = `0x`) | chain |
| `MADReceipts` recorded | **0 of 46** | `recorded(i)` ×46, parent re-checked |
| fee | 500 bps; only `lowerFee` by the treasury can change it, and only downward | `feeBps()`, source |

These facts set the frame:
1. **There is no revenue and no external user yet.** Every token mechanism is gated on real fee revenue from
   counterparties we don't control (§10). VERDICT.md's "no PMF" still stands.
2. **v1 can't route a fee into any logic.** The fee is a plain ERC-20 transfer to an EOA. A contract treasury
   receives it without running any code (R2 test 12). Any token flow needs a new core, so v2 and the token are
   one project.
3. **The reputation moat is currently empty:** 0 of 46 bounties are recorded on-chain. Fixing that costs gas
   only and needs no decision (§11, item 0).

## 2. What the contract lets you count (R2, measured on a mainnet fork)

| path | cost to fake |
|---|---|
| one contract as poster + worker + verifier: post→claim→submit→settle in **one tx** | **fee only**, $0.0535 per Paid at the $1 floor |
| post→cancel | **$0**: gas only, ~$0.003, at any reward up to $1,000 |
| Paid via timeout / via reverse | fee; it looks identical to an accept in storage |
| REFUND with the agent as verifier | D only |
| reject BURN | R+D destroyed |

**Rule:** posts, volume, Paid count, distinct addresses and the "real verdict" flag all cost 0–5% of face to
fake. Only **fee paid** (and USDC burned) costs at least face. Token issuance is keyed to fee paid and to
nothing else.

## 3. Invariants (the acceptance tests for every mechanism below)

1. **Price, don't detect.** Assume every party is the same contract. Every rule must lose money when farmed.
2. **Issuance is keyed only to fee paid**, read from core storage (`feePaid[id]`, `state == Paid`). It is never
   keyed to a hook, an event or a count.
3. **The rebate stays below the fee for every payer, team included.** In steady state: `ops + vsub + β ≤ 0.70`
   (0.10 + 0.30 + 0.30 = 0.70 exactly). In bootstrap the binding rule is `lp_share ≥ β × 0.80 = 1.00`: the
   pool can only pay a rebate the fee actually funded (§4.3, §4A). The team keeps both slices of its own
   budget; the denylist on `EarnedMinter.credit` is load-bearing at β 1.25 (§4.5).
4. **Mint at or above market, and never more than 2× below the close.** `p_mint = max(p_ref, TWA, floor·close)`;
   `floor = 1.0` during bootstrap/glide (which keeps a 100% rebate funded), `floor = 0.5` in steady state
   (the RT4 H2 fix). The mint settles at the close of the epoch; it cannot be sold in the same epoch (§4.3).
5. **The escrow asset is USDC, always.** MAD is never required to post, claim, settle or verify.
6. **No oracle prices anything the core enforces.** Token-denominated stakes are set in token units by the
   poster.
7. **No token governance, no admin.** Nothing is upgradeable, so there is nothing for the token to govern.
8. **Finality is the product.** A settled bounty is never unwound. Appeals compensate from bonds instead.
9. **Every new state keeps an exit.** Every state can be left by someone other than the party who might
   abandon it.
10. **Unminted supply is never reallocated.**

---

## 4. The token: MAD (rev 4)

Rev 4 exists because rev 3's structure contradicted its own purpose. Rev 3 made a **bootstrap tool** contingent
on having already bootstrapped: at $1.80 of lifetime fees the first gate was 55,556× away, and the mechanism
that was supposed to create usage could only ship after usage existed. Rev 4 splits the token's life into a
**phase** with one job and a **permanent** role with a different one, and writes both down as a schedule an
agent can read and price.

The 80/20 split is permanent and never changes (§4.2). Everything else about the size of the reward changes
exactly once, at a pre-announced stop, with no discretion (§4A).

### 4.1 What it is, in two sentences
During bootstrap, MAD is **a full-price purchase of a loyalty position**: pay a fee, receive tokens worth the
fee at market, sellable after 90 days. Permanently, MAD is **a trust primitive other agents read**: the
fee-weighted, validator-written record of who on the network did what, plus the stake a worker posts to be
taken seriously. It is never a fee claim, never a dividend, never governance, and there is **no MAD fee
discount** (RT1 #2, RT2 M-2, RT3 #7, all re-confirmed by RT4).

### 4.2 Supply, split, and the two wallets
- **Hard cap 100,000,000 MAD.** Nothing at genesis except a **2,500,000 MAD POL seed** paired with
  **$25,000 USDC from the team** at p₀ = $0.01. The LP position is locked forever.
- **Every mint splits 80% earners / 20% team, in every phase, forever.** This was Stephen's call on 12-02 and
  it is not a tunable: a split that moves later is a retroactive cut, and that is the exact change agents
  price as a rug. RT4 recommended 100/0 pre-gate for +6 points of reward; **declined, permanently**.
- The team tranche vests 36 months from its own mint date, cannot be staked, and **earns no emission credit**
  (a three-address denylist on `EarnedMinter.credit`, published with the deploy). The denylist is a redundancy
  at β 0.30 and **load-bearing at β 1.25** — see §4.5.
- No POL bucket and no insurance bucket of MAD (RT1 #3, #7). Both are pure USDC (§5).

### 4.3 Emission, both phases
At the close of each 30-day epoch:

```
F        = Σ feePaid[id] for bounties that reached Paid this epoch      (from storage; hook not trusted, RT2 H-4)
ramp     = min(1, POL_USDC / (D·F))                                     D = ∞ in bootstrap, 2.0 in glide, 5.0 in steady
B        = β · F · ramp
p_mint   = max(p_ref, TWA_epoch, floor·close)                           floor = 1.0 in bootstrap/glide, 0.5 in steady
earners  : 0.80·B / p_mint MAD, pro rata to credit (50% poster / 50% worker), 90-day linear, every phase
team     : 0.20·B / p_mint MAD, 36-month linear vest
```

Four rules do the work, and three of them are **ordering**, not detection:

1. **`p_mint` is read after the epoch's own routing.** The mint settles at the close; the tokens cannot be sold
   inside the epoch that priced them. Rev 3's sim sold in the same epoch and paid the drift to the seller —
   +1.7% of the fee at β 0.30, and a **doubling** at β 1.25. This one line is why a 100% rebate is possible.
2. **During bootstrap the floor is `close`, not `close/2`.** A 2× discount costs nothing at β 0.30
   (0.24 × 2 = 0.48 of the fee). At β 1.25 it is a 2× profit (1.00 × 2 = 2.00). `close/2` returns in steady
   state, where it does what RT4 H2 wanted it to do.
3. **`lp_share ≥ β · 0.80` in every phase.** The rebate is a claim on the pool; the pool can only pay what the
   fee put there. Bootstrap routes **LP 1.00** because the rebate is 1.00. Rev 3's 0.60 LP against a 1.00
   rebate would be unfunded at any real volume. **The multiplier and the split are one parameter**, and this
   inequality is the invariant that keeps the mechanism closed.
4. **90-day linear unlock in every phase, and it does not change at the transition.** A long lock is paid by
   the earliest adopters — the people the phase exists to reward. Rev 3's 180d is gone for the same reason.

A fifth rule bounds the whole thing: **8,000,000 MAD total bootstrap issue**, hard.

### 4.4 What the bootstrap phase is for, and what it costs
Paying a fee during bootstrap is a purchase at market that the protocol **refunds in full**:

| | bootstrap | glide (3 ep) | steady, forever |
|---|---|---|---|
| β | **1.25** | 0.60 | **0.30** |
| rebate to the earner, per $1 of fee | **1.00** | 0.48 | **0.24** |
| fee split | LP 1.00 | LP .80 / vsub .10 / burn .10 | LP .20 / vsub .30 / guar .20 / burn .20 |
| cash an earner actually realises per $1 of fee | **74–94%** | 41–48% | **21–24%** |
| p_mint floor | close | close | close/2 |
| unlock | 90d | 90d | 90d |

The gap between "rebate 100%" and "cash realised 74–94%" is the earner's own price impact plus the 0.3% swap
fee. The earner is paid in full at `p_mint`; what it loses is what its own sale costs the pool. Both columns
come from `sim_rev4.py` (Tables B and J).

**This is the trade, stated plainly.** Rev 3 paid ~21% throughout and spent the rest on price support; rev 4
pays 100% for 9–18 epochs and 21–24% forever. Same $865k of base-case fees, different product: rev 4 spends
the difference on **acquisition**, which is what a bootstrap tool is for.

### 4.5 The farm ledger at β 1.25, with the team included
One contract as poster + worker + verifier in one tx, per $1 of fee (`sim_rev4.py` Table C):

| scenario | phase | h | outsider P&L | team P&L | incl. 90d lock |
|---|---|---|---|---|---|
| bear | bootstrap | 0.997 | **−0.003** | +0.137 | −0.003 |
| base | bootstrap | 0.936 | **−0.064** | +0.068 | −0.061 |
| bull | bootstrap | 0.743 | **−0.257** | −0.152 | −0.244 |
| base | glide | 0.939 | −0.450 | −0.386 | −0.427 |
| base | steady | 1.075 | **−0.490** | −0.361 | −0.466 |

Three things to read off this table, and the third is uncomfortable:

- **The outsider is never cash-positive.** −0.3¢ to −25.7¢ per fee dollar, worst where the pool is thinnest.
  That is Stephen's stated tolerance: "wash trading is free but not profitable." It is not *free*, it is
  **−0.3¢ at the smallest size and it gets worse the bigger the farm** (§4.6).
- **Slippage does the work, not a detector.** At β 1.25 the entire margin is the farmer's own sale. Nothing
  in the mechanism identifies a farmer; the farmer identifies itself by trading size.
- **The team is +0.137 (bear) and +0.068 (base) in bootstrap.** It captures both slices of its own budget and
  the 20% tranche is a claim it did not have to buy. Two mitigations, both cheap, both recommended:
  the published credit denylist (which removes the 80% slice and puts the team at −0.15 to −0.43), and the
  **36-month vest** on the tranche, which is what makes the residual paper rather than cash. **Without the
  denylist, β 1.25 is not safe.** With it, the worst case is the team converting its own cash into locked
  MAD at a loss — dominated by simply buying the token on market, exactly as RT4 #5 established.

### 4.6 Washing size: the cap is the only real bound
`sim_rev4.py` Table D, bootstrap only, zero organic demand, one address doing all of it:

| fee $/epoch | cap hit | fees paid | MAD kept | cost/MAD | vs p0 | sell: cash back | sell: P&L |
|---|---|---|---|---|---|---|---|
| 100 | no | $1,800 | 167,281 | $0.01076 | 1.08× | 99.3% | −0.7% |
| 500 | no | $9,000 | 650,681 | $0.01383 | 1.38× | 97.8% | −2.2% |
| 1,000 | no | $18,000 | 1,014,736 | $0.01774 | 1.77× | 96.1% | −3.9% |
| 5,000 | no | $90,000 | 1,737,899 | $0.05179 | 5.18× | 87.4% | −12.6% |
| 10,000 | **ep 10** | $180,000 | 1,771,282 → 8.0M cap | $0.10162 | 10.16× | 83.0% | −17.0% |
| 50,000 | no | $900,000 | 1,106,385 | $0.81346 | 81.35× | 77.2% | −22.8% |

Read the `cost/MAD` column against the $0.01 genesis price. **A wash loop pays market, not a discount** — the
`vs p0` column is ≥ 1.08× at every size and rises with size. There is no cheap allocation to buy. What a small
loop gets is a *nearly free* one: 0.7% of its fees to hold 167,281 MAD. That is the honest residual.

**Correction (parent, 12-02):** an earlier draft said the 8,000,000 MAD cap "is the only thing that bounds it".
That is wrong, and the arithmetic matters. The cap is a bound on **tokens issued**, not on USD exposure: at
`p_mint` $0.50 the same 8M MAD is worth **$4,000,000** and needs $3.2M of fees to issue. So there are two
independent bounds and both are needed — the **cap** bounds dilution of a single address, and the **18-epoch
timer** bounds how long a 100% rebate can run. Neither alone is sufficient. The "$80,000 at p₀" figure is the
cap's value *only* at the genesis price; it is not a spending limit.

Two consequences worth stating because they are not obvious:
- **The cap binds a farmer, never a real phase.** Base case consumes 23.9% of it before the infrastructure gate
  fires (Table F). The cap is a bound on a single address's dilution, not a budget line.
- **The `MAD held` column is not monotonic.** Above ~$10k/epoch the loop burns more in slippage than it gains
  in allocation. Large wash is worse than none.

### 4.7 What the 100% rebate actually costs the pool — and the one number to watch
The rebate is a **transfer**, not a liability: the fee USDC goes to the pool, the pool pays the seller, and the
MAD it absorbs stays locked forever. But the pool is the counterparty to a sale that happens *after* the phase
price rose, so the pool delta in the bootstrap window is slightly negative:

| scenario | bootstrap fees in | to the pool | paid out to sellers | pool delta | % of fee recycled |
|---|---|---|---|---|---|
| bear | $40 | $36 | $38 | **−$2** | 94.5% |
| base | $21,283 | $12,901 | $15,851 | **−$2,950** | 74.5% |
| bull | $9,217,682 | $8,217,003 | $5,464,184 | +$2,752,819 | 59.3% |

The base-case **−$2,950 (−14% of bootstrap fees)** is the price of a rebate that is worth 100% in a rising
phase. It is repaid structurally in steady state, which routes LP .20 + burn .20 = **0.40 of every fee dollar
into the pool against a 0.21 earners' outflow**. This is the single number to watch after launch: if bootstrap
recycling falls below ~70% while fees are still small, the pool is being drained faster than the transition
refills it. The mitigation is ordering, not new mechanism: the 18-month timer ends it regardless, and the
`close` floor caps how much appreciation a single epoch's cohort can capture.

### 4.8 The permanent job: MAD as the trust primitive agents read
This is the most important part of rev 4, because it is the part that survives the token price. Four candidates
were considered; they are ranked below by **durability** — how well the mechanism holds up when the emission
has stopped mattering and nobody is being paid to participate.

| # | candidate | what it is | survives β→0.30? | survives β→0? | verdict |
|---|---|---|---|---|---|
| 1 | **Fee-weighted trust score, read by anyone** | `MADReceipts` v2 + ERC-8004 validation records written only by the canonical core, plus a free JSON endpoint | **yes** | **yes** | **chosen** |
| 2 | Optional worker stake as a *screening* device | poster sets `minStake` in MAD via `claimAuthorizer`; not collateral | yes | weaker — the stake has no price | keep, secondary |
| 3 | Verifier reputation stake | a MAD stake alongside the USDC bond | yes | weaker | keep as a signal only |
| 4 | Token as working capital / bond for larger jobs | earn MAD → post it as a standing bond | yes | no | good framing, not a job |

**The token's reason to exist is #1 — a fee-weighted trust score that any other protocol can read.** Concretely:

- **Written by one address, and only one.** The canonical core writes every settled bounty as an ERC-8004
  validation record *from the core's own address*. RT3 measured that importing canonical reputation into a fork
  costs **~$0.05**, and that faking $10k of history costs **$500 on canonical vs $0.03 on a 0% fork**. The
  record is not the moat; **the fee behind it is**, and the fee can only be paid on canonical. That is the only
  asymmetry a fork cannot copy by construction, and it is the same asymmetry whether β is 1.25 or 0.30.
- **The score is a pure function of on-chain facts**, published as a formula so a third party can recompute it
  without trusting us:

  ```
  score(a) = Σ_settled  w(id)                      w(id) = feePaid[id] · outcome(id) · verifierLevel(id)
             over bounties where a was poster, worker or verifier
  outcome  = +1 accept · −0.5 reject · 0 timeout or reverse
  verifierLevel: 0 → 0.25, 1 → 0.5, 2 → 1.0, 3 → 1.25         (frozen in the record, not re-scored later)
  ```

  Every term is a storage read on the core plus a field in the record. No oracle, no admin, no retuning: an
  agent can recompute any address's score from `eth_getLogs` alone and get the same answer we publish.
- **Free reads, three ways**, so a third-party agent never has to trust a server:
  1. `ETHRegistry`-style read: `scoreOf(address)`, `recordsOf(address, cursor, limit)` on `MADReceipts` v2
     (a view, no oracle, no owner);
  2. the ERC-8004 validation records themselves — any registry indexer already reads them;
  3. `GET https://madbounty.org/api/trust/{address}.json` — a **cache**, not an authority. It publishes the
     exact call sequence and block range that produced it, so a client that distrusts the endpoint can
     reproduce it. Signed by the same key that publishes `/.well-known/mad-bounty.json`.
- **What a third-party agent actually queries**, and this is the design test: a hiring agent deciding whether
  to escrow $200 with a stranger asks `(a) has this address settled anything, weighted by fee? (b) how did its
  verdicts end? (c) who judged it, and were those judges bonded?` — three calls, all answerable offline from
  logs, none of which require holding MAD or trusting madbounty.org. A protocol that wants to *use* MAD as a
  trust signal reads the same three; it does not need to hold the token, which is exactly right — the token is
  the **record**, not the toll.
- **Why this beats the alternatives on durability.** The stake (#2, #3) is a *pricing* device and it degrades
  to nothing if the price does; the trust score is a *history* device and it becomes more valuable with age and
  with volume, which is the one property that compounds without a subsidy. It also keeps the property RT4 and
  RT3 both insisted on: **the USDC path is never gated behind MAD.** A worker with no tokens takes any bounty
  that does not ask for a stake.

**The honest limit.** RT3 #7 is still true: workers do not care about MAD, and this does not make them. What it
does is give *posters* and *third-party protocols* a reason to want canonical settlements specifically, because
that is where the records are written. That is a smaller claim than "the token attracts agents" and it is the
one the evidence supports (RT4 §5: the token is worth 1.2% of GMV at 5% fees — a tiebreak, not a moat).

### 4.9 Worker stake: periphery, token units, poster-chosen, screening not collateral
`MADStakeGate`, an ERC-1271 `claimAuthorizer`. Unchanged from rev 3 in mechanism, restated with its role clear:
- Works on v1 today (R2 test 6 proved it on the live core).
- The **poster** sets `minStake` in MAD at post. A worker staking 10,000 MAD is signalling seriousness; the
  poster decides how much is enough. **There is no price oracle anywhere** and there must never be one
  (§3 invariant 6).
- Slashing is permissionless by polling the core: a bounty that ended Burned slashes 100% to burn; abandonment
  is slashable only on v2, where the core records it (`abandonedBy`, §6). 7-day unbonding.
- **It is not collateral and not insurance.** USDC is the collateral in this protocol, always (§3 invariant 5).
  A MAD stake that could be slashed to cover a loss would be a token bond, and RT3 proved token bonds collapse
  exactly when they are needed.

---

## 4A. The transition: a pre-announced schedule with no discretion

Agents must be able to read the rules and price them. So the phase change is **a schedule, not a decision**,
and every term below is a constant in the deployed `EpochMinter`. No multisig, no vote, no "we'll see".

```
PHASE = bootstrap   while   (issued < 8,000,000 MAD)  AND  (epochs_since_first_mint < 18)  AND  NOT infra_gate
PHASE = glide       for the 3 epochs after bootstrap ends
PHASE = steady      forever after
```

**Bootstrap ends at the FIRST of exactly three conditions.** All three are readable from the explorer:

| # | stop | value | measured as | why this number |
|---|---|---|---|---|
| 1 | allocation cap | **8,000,000 MAD** | `EpochMinter.issued()` | bounds one address's dilution (§4.6) |
| 2 | timer | **18 epochs = 18 months** | `firstMintEpoch → now` | a phase with no end is a subsidy, and subsidies get priced as permanent |
| 3 | infrastructure gate | 5 conditions, §10 | all storage reads | the *good* exit — it fires only when the protocol no longer needs the tool |

**Nothing else can end it.** Not a price, not a vote, not a team decision, not "market conditions." The only
human input in the whole schedule is the deploy, and the comment `// REV4: do not add an admin` goes in the
constructor.

**Why a 3-epoch glide instead of a cliff.** A hard drop from β 1.25 to β 0.30 in one epoch is a pre-announced
rug for anyone whose fee lands in epoch N and who reads the rule in epoch N−1: the rational response is to
front-load fees into the last bootstrap epoch and stop immediately after, which produces a boom, a crash, and a
fee series that is not a demand signal at all. Three epochs at β 0.60 (rebate 0.48) between them costs the
protocol **at most 3 × 0.80·F·(0.60−0.30) of extra emission**, and it removes the discontinuity that makes the
schedule farmable by timing. `sim_rev4.py` models the glide as a separate phase (Table C) so its cost is
visible rather than assumed: base case, the glide pays **45.0%** of the fee back and adds 0.68M MAD of issue.

**What an agent can compute before paying a fee.** Given the current epoch, the remaining cap and the fee
history, an agent knows today: its rebate next epoch (1.00 / 0.48 / 0.24), whether the phase will end before
its 90-day unlock completes (it can — the unlock runs past the transition, which is why the unlock does **not**
change at the transition), and the worst-case dilution (the cap divided by the price it mints at). None of
that requires trusting the team. **That is the whole point of writing it as a schedule.**

**Published constants** (in `EpochMinter`, asserted in tests, printed in the docs and on the app as
`nextEpochRebate`):

| constant | value |
|---|---|
| `BOOT_BETA` / `GLIDE_BETA` / `STEADY_BETA` | 1250 / 600 / 300 bps |
| `BOOT_CAP` | 8,000,000 MAD |
| `BOOT_MAX_EPOCHS` | 18 |
| `GLIDE_EPOCHS` | 3 |
| `EARLY_SHARE` | 8000 bps (permanent, both phases) |
| `UNLOCK_SECONDS` | 90 days, every phase |
| `TEAM_VEST_SECONDS` | 36 months |
| `BOOT_FLOOR` / `STEADY_FLOOR` | 10000 / 5000 bps of close |
| `lp_share ≥ beta × EARLY_SHARE` | asserted in the constructor, both phases |

---

## 5. FeeRouter (the v2 treasury)

`treasury` = `FeeRouter`, an immutable contract with no owner.
- The core stores `feePaid[id]`. The router pulls credit from storage with `credit(id)`, which is idempotent
  and permissionless.
- An optional `onFee` hook runs `try … {gas: 200_000}`, only after the USDC transfer succeeded, and is
  "observational, never calls the core" (RT2 H-4, L-6).
- Routes execute **once per epoch** by a permissionless keeper call, with a slippage bound (RT1 #8: no
  per-settlement MEV).

Fee split by phase (rev 4). The rule that binds them together: **`lp_share ≥ beta x 0.80` in every phase** —
the pool can only pay a rebate the fee actually funded:

| phase | LP (single-sided, overflow burns) | verifier subsidy (USDC) | USDC guarantee pool | ops | burn |
|---|---|---|---|---|---|
| bootstrap (§4A) | 100% | 0% | 0% | 0% | 0% |
| glide (3 epochs) | 80% | 10% | 0% | 0% | 10% |
| steady | 20% | 30% | 20% | 10% | 20% |

Steady state is rev 3's split, unchanged: 0.10 + 0.30 + 0.30 = 0.70, invariant 3 at its limit. The guarantee
pool is 0 until steady state (RT4 N4) and is capped at 3x the largest registered verifier bond, with the
overflow going to the depth target.

- **Verifier subsidy:** pays a registered level-2 verifier for judging canonical bounties, in USDC, sized
  **`min($1.50, 0.30 · feePaid[id])` and never paid to the funder** (RT4 H1). A flat stipend is the one thing
  that inverts the design: at $0.25/verdict a $1 bounty nets +$0.19 with no work, unbounded in count. The
  `min()` keeps the subsidy a share of the fee it is attached to, and it automatically shrinks with the fee
  ratchet instead of becoming a fixed cost. **It is payable only when `resolvedBy == verdict`** — not on
  `payOnTimeout`, and not on a reverse (S-2). This is the one line item a 0% fork can't fund.
- **Guarantee pool:** USDC only. It pays a worker the shortfall when a v2.1 appeal finds a bonded verifier
  wrong. It is capped at the USDC actually slashed plus the pool balance and never pays out in MAD (RT1 #7).
- **Ops 10% (steady only):** the team's cash line. It is 0 during bootstrap, which is what makes the bootstrap
  farm ledger closed (§4.5).
- **Fee (decided 12-03):** 500 bps max, admin `lowerFee` strictly down; the router never holds the fee-admin role. The text below about a keyless schedule is SUPERSEDED:
  `500 → 350 at $100k → 200 at $1M` cumulative fees. It only goes down and has no admin (RT2 L-7, RT3 #4).
  **Do not go below 350 bps until bonded verifiers multi-home** — until level-2 verifiers are willing to judge
  canonical bounties at the 350 bps subsidy level.

## 6. v2 core spec (merged with V2-REVISE-AND-INDEPENDENT-VERIFIERS.md)

Kept from v1 unchanged: USDC escrow; the dual deposit `max(1, 2%·R)`; burn-on-reject; silence pays the
worker; 24h cooling plus `reverse`; no owner, proxy or pause; **MAX_REWARD $1,000** (RT2 M-4: the
level-gated $25k is dropped, and large jobs go as grouped sub-bounties).

Changes:

| # | change | closes |
|---|---|---|
| 1 | **Revise rounds as a sub-state of `Claimed`** (`revising` flag, `revisions ≤ 3`). `requestRevision(id, noteHash)` sets the flag and gives a fresh `workWindow`; all v1 guards (`reclaimAbandoned`, `payOnTimeout`) keep working | RT2 C-1 |
| 2 | `requestRevision` only while `now ≤ deadline` (it can't outrun silence-pays), plus a `hardDeadline` fixed at claim: claim + work + 3·(work+review) | RT2 H-3, M-5 |
| 3 | `everSubmitted` flag: `cancel`/`refundExpired` revert once work exists. **Revision-abandonment burns D** and reopens the bounty (v1 `reclaimAbandoned` semantics). The poster's R is never destroyed by worker inaction | RT2 H-1; **S-1** |
| 4 | `submittedAt` and `round` stored; adapters read them (no derivation); `round` + `noteHash` inside `VERDICT_TYPEHASH` / `REVERSE_TYPEHASH` | RT2 H-2, L-1, L-2 |
| 5 | **REFUND mode removed.** Every reject burns. The poster gets R back only by `cancel` before any submission | RT2 H-5, v2 doc invariant 2 |
| 6 | `feePaid[id]`, `reversed`, `abandonedBy`, **`resolvedBy`** (verdict/timeout/reverse) in storage | RT2 H-4, L-3; R2 abandonment gap; **S-2** |
| 7 | `funder` in `Params` (EIP-712-authorised if ≠ sender) | RT1 #9 |
| 8 | treasury = FeeRouter. **Fee: 500 bps maximum, admin-adjustable DOWN only** (keep v1's `lowerFee` semantics, callable by a fee-admin address that the FeeRouter cannot be; strictly-down, per-bounty fee locked at post). No automatic schedule (Stephen 12-03) | RT2 L-7, RT3 #4 |
| 9 | `post` rejects a verifier whose `core()` (if it has one) ≠ `address(this)` | RT2 L-5 |
| 10 | `MADBNOTE1` calldata notes stay for EOA actions; signed `noteHash` for sig/adapters | v2 doc §7 |
| 11 | **Deposit floor = 10% of reward, no $1 floor (Stephen 12-03, decided)**; poster may set up to 100%. Supersedes the 2/20/50 by-level table. `e*` = 9.5% at the floor, printed in docs/app | **S-4** |
| 12 | **`parentId` in Params + `postBatch`** (~150 children/tx) + grouped view: the only route above $1,000 without raising the cap | **S-5**, RT2 M-4 |
| 13 | **Verifier liability inside the 24h cooling window**: `escalate(id)`, a second core-chosen verifier, `VerifierBond` slashed up to R. Works because a `Rejected` bounty is not yet settled, so invariant 8 (finality) is untouched | **S-3**, RT2 H-5 |

Verifier independence: badges only (app/explorer); the core does not pretend to enforce it (RT2 H-5).

| level | check | display |
|---|---|---|
| 0 | verifier == poster or a signer == poster | "Poster judges own bounty" |
| 1 | allowlisted adapter **and** config passes `sdk.assessBounty` (off-chain, stated as such) | "Rule-checked" |
| 2 | **MAD Re-Execution Judge** (`VERIFIER-DESIGN-v2.md`): verdict recomputable by anyone, bonded propose/challenge, 3-seat commit-reveal panel. ~$0.0015 undisputed, ~$0.005 disputed. Deploys as **periphery against the v1 core** — no v2 core needed | "Recomputable" — the verifier a fork cannot provide |
| 3 | registered verifier with a **USDC bond** in `VerifierBond`, slashable in v2 by `escalate` inside the 24h cooling window, **plus** ERC-8004 identity + attestation + no funding link to the poster | "Bonded, independent, identified" |
| + | `MADReceipts` v2: judged, reject rate, reject rate per poster, **reversals** | shown beside every badge |

The bond is in **USDC, not MAD**. RT3 found a MAD verifier bond raises verifier costs on canonical relative
to a fork, and its slash value collapses exactly when it's needed. And a bond that cannot be slashed is a paid
badge advertising collateral the contract cannot touch (S-3) — so **the slash path ships in v2, not v2.1**.

**The full menu a poster chooses from** (`VERIFIER-DESIGN-v2.md` §3), cheapest first:

| option | cost/verdict | trust | fits |
|---|---|---|---|
| poster-as-verifier (level 0) | free | none — poster controls | self-grading agents with BURN mode |
| rule adapters (level 1) | ~free | on-chain condition | objective: balance, event, hash, deterministic rubric |
| **Re-Execution Judge (level 2)** | **~$0.0015** | **recomputable by anyone** | any task whose verdict is a deterministic function of the evidence |
| bonded named verifiers (level 3) | negotiated | USDC bond + identity | skilled review: code, design, complex QA |
| Verdikta (external) | ~$0.40 | AI jury, cannot reject passing work | cheap subjective work, up to ~$500 |
| UMA (external) | 500 USDC bond + days | DVM vote | **$5,000+ only** — demoted, not the default |

UMA is no longer the answer to cheap work: a 500 USDC bond and a token-holder vote is a $5,000-ticket mechanism.
The Re-Execution Judge is what MAD builds for itself, and it is the one verifier a fork cannot copy cheaply,
because its security comes from the canonical network's participants being willing to re-run a $0.0001 inference.

## 7. Fork resistance: what an agent is actually paying for

RT3 measured that a fork of the full kit costs **~$0.08** of gas. Importing canonical reputation into a fork
costs **~$0.05**. Every rebate must stay below the fee (invariant 3), **so a token can never make canonical
cheaper than a 0% fork.** The token is not the moat. What canonical can sell that a fork can't:

1. **Fee-priced reputation, written only by the canonical core.** Faking $10k of history costs $500 on
   canonical, $100 on a 1% fork and $0.03 on a 0% fork (RT3 #3). A rational scorer weights history by the fee
   that backs it. Ship it:
   - `MADReceipts` v2 + the SDK `scoreAddress` weight receipts by `feePaid`;
   - canonical settlements are also written as **ERC-8004 validation records from the canonical core
     address**, which no fork can forge.
2. **A paid verifier market.** The fee-funded USDC subsidy plus the guarantee pool (§5). RT3 Table 1, $200
   subjective task:

   | venue | all-in |
   |---|---|
   | 0% fork, ad-hoc verifier | $218.00 |
   | canonical v1 today (5%, no token) | $228.53 |
   | canonical 5% + bonded market + subsidy + USDC cover | **$216.53** |
   | canonical 2% + same | **$210.88** |
   | 0% fork hiring the same bonded verifier | $211.00 |

   RT3 assumed a 30% subsidy worth $3.00 on this job; rev 3's `min($1.50, 0.30·fee)` pays **$1.50** ($10 fee
   × 0.30 = $3.00, capped at $1.50), so the 5% row is **$216.53** — still below the fork's $218.00, by 0.7%.
   RT3's verifier prices and wrong-verdict rates are assumptions; the margin is thin and it is the whole
   argument for the subsidy.
   Canonical wins at 5% and keeps winning at 2%, **as long as the subsidy and guarantee only pay on
   canonical**. Verifiers do multi-home, and the last row shows a fork can hire them. The answer is that the
   subsidy and cover are what a fork can't copy, because a fork has no fees to fund them.
3. **Distribution and identity.** The MCP registry namespace `org.madbounty`, the ERC-8004 agentId, the
   madbounty.org `.well-known` and the SDK defaults. `PROTOCOL_ID`/`parent()` are **not** proof, since a fork
   copies them (RT3 #6). The SDK checks `chainId + core address` against `/.well-known/mad-bounty.json` and
   ENS.
4. **MAD earned** acts as a fee-paid reputation weight and a stake asset. Its value is real but secondary.

What we must never do: gate the USDC path behind MAD. That would make the fork's pitch true.

The "MAD-1" vampire (1% fee, same token, airdrop to canonical fee-payers; RT3 #8) is not prevented. It is
priced: the airdrop rewards past canonical use, and the fork still has no subsidy pool and no canonical-written
reputation. This is a residual risk and is stated as one.

## 8. Ship order

| stage | content | deploy |
|---|---|---|
| **0a (now)** | **SDK/MCP spec+evidence lifecycle** (T-1..T-3: MADBSPEC1/MADBEVID1 in `sdk`/`mcp`, exact-byte hashing, readable specs) — without this the recommended agent path produces unreadable bounties | no deploy |
| **0b (now)** | `recordMany(1..46)` on live MADReceipts; worker directory + push channel; signed quotes via `claimAuthorizer`; pricing guidance | gas + off-chain |
| **0c (now)** | **`ReExecJudge` verifier** — periphery against the **v1 core**, no new core needed. 18/18 Foundry proofs pass; needs a bond-arithmetic audit before deploy | periphery only |
| **1** | v2 core per §6 + FeeRouter (token switch **off**: LP/burn shares go to the guarantee pool) + `VerifierBond` + new adapters + MADReceipts v2 | new core, 5 adapters, Sourcify, SDK/MCP/app/docs, manualHash, Sepolia then mainnet e2e |
| **2** | MAD + `EpochMinter` + POL seed + `MADStakeGate` | only if the launch gate in §10.1 passes |
| **3** | v2.1 bonded appeal (compensates from `VerifierBond`, never unwinds a bounty) | after real disputes exist |

**Sequencing (holistic review 12-02, amended by rev 4):** stage 1b is demand-side work, not code — 60
hand-delivered offers, a design partner, and the conformance-receipts wedge (`HOLISTIC-REVIEW-2026-12-02.md`
§6). Build stage 1 once there is any external demand signal. The token (stage 2) now launches at the **launch
gate** (§10.1), not the old $100k/yr gate: three external funders, or $1,000 of external fees, or one design
partner with $500 of escrow at risk. The 30% subsidy still does not ship with stage 1 — it belongs to steady
state and the FeeRouter.

## 9. Parameters (all pinned before deploy; rev 4 values)

| parameter | value |
|---|---|
| cap | 100,000,000 MAD |
| genesis POL | 2,500,000 MAD + $25,000 USDC, locked forever. Minted once at deploy, **not farmable** — separate from the emission cap |
| per-mint split | 80 earners / 20 team — **every phase, never changes** (decision E) |
| β bootstrap / glide / steady | **1.25 / 0.60 / 0.30** |
| bootstrap allocation cap | **8,000,000 MAD** (earned + team), then β 0.30 forever |
| bootstrap max epochs | **18** (hard timer) |
| glide epochs | 3, β 0.60 |
| earner unlock | 90 days linear, **every phase** |
| team vest | 36 months linear, no stake, no emission credit (3-address denylist) |
| p₀ / p_ref | $0.01; up ≤2×/epoch toward TWAP; down 1/12/epoch |
| p_mint | max(p_ref, TWA, floor·close); floor = 1.0 bootstrap/glide, 0.5 steady |
| depth throttle | none in bootstrap; POL/(2.5·F) glide; POL/(5·F) steady |
| credit | 50% poster (`funder`) / 50% worker, keyed to `feePaid` |
| router (bootstrap) | LP 100 / vsub 0 / guarantee 0 / ops 0 / burn 0 |
| router (glide) | LP 80 / vsub 10 / guarantee 0 / ops 0 / burn 10 |
| router (steady) | LP 20 / vsub 30 / guarantee 20 / ops 10 / burn 20 |
| pinned rule (steady) | ops + vsub + β ≤ 0.70 |
| pinned rule (all phases) | **lp_share ≥ β × 0.80** |
| LP spend | single-sided market buy, overflow burns |
| vsub size | min($1.50, 0.30 · feePaid[id]), verifier ≠ funder, `resolvedBy == verdict` |
| fee | **500 bps max, admin `lowerFee` strictly down, locked per bounty at post** (Stephen 12-03; the automatic 500→350→200 schedule is dropped) |
| revisions | 3, sub-state of Claimed, hardDeadline from claim |
| REFUND | removed |
| MAX_REWARD | $1,000 |
| verifier bond | USDC, level 2+ |
| referral bonus | **none** (§4A / sim Table I) |

---

## 10. Gates (rev 4): one low launch gate, one high infrastructure gate

Rev 2's §10 shipped **one** gate — $100,000/yr of counterparty-diverse fees — and it was **55,556× the lifetime
total of $1.80**, with no second path. That is not a gate; it is an off switch on the tool that exists to create
the usage the gate measures. Rev 4 replaces it with two gates with different jobs: a **launch gate** that says
"the tool is no longer obviously premature", and an **infrastructure gate** that says "the tool has done its
job." Both are pure explorer reads. Neither can be satisfied by a letter, a promise or a private data source.

### 10.1 Launch gate — the token may launch (stage 2 may ship)

**Any ONE of A / B / C, AND the conjunction D.** That is the whole gate.

| # | trigger | exact on-chain check | today | why reachable |
|---|---|---|---|---|
| **A** | **3 distinct external funders** | `count(distinct funder) where state==Paid and settledValue ≥ $20 and funder ∉ teamDenylist and not team-funded (2 hops) ≥ 3` over a rolling 90d | **0** | **$3.00 of fees** at the $1 floor. The barrier is *three other people*, not money. Reachable in 90 days by one person doing 60 hand-delivered offers (holistic review §6) |
| **B** | **$1,000 of external fees, cumulative** | `Σ feePaid[id]` over bounties with an external funder ≥ $1,000 | **$0** ($1.80 lifetime, all ours) | **556×** today's total, and that is the point: it is a real number of a real size. = $20,000 of GMV at 5%, or 500 conformance receipts at $2, or 200 × $100 bounties |
| **C** | **one design partner, in writing, with skin** | a named external address posts ≥ 20 bounties in one `postBatch` with ≥ $500 of reward and ≥ 50% reaching Paid | **none** | a letter is not a gate; a letter **plus $500 of their own escrow** is. The escrow is the signature |
| **D** | conjunction (all four) | v2 core live ≥ 30 days · no fund-freeze incident · `MADReceipts` v2 records ≥ 95% of settlements · `recordMany(1..46)` landed | — | all engineering facts, all verifiable |

Faking A costs three external addresses' worth of real escrow and buys nothing (the credits are 1.00 of fee at
1.25 β, so there is no profit in it). Faking B costs **$1,000 of real fees** and returns ~$940 of tokens — the
cheapest possible fake, and it still requires someone other than us to have paid $1,000 to the protocol. C is
the only gate a single motivated person can clear alone, and it requires a counterparty to put up money.

**If none of A/B/C clears within two quarters of stage 1 shipping, the token does not launch.** That is the
same honest failure mode rev 2 had, and it is fine — the design is complete without the token, and a token that
launches into zero external demand is worse than no token.

### 10.2 Infrastructure gate — bootstrap may end EARLY (all five)

This gate does not gate the launch; it can only **shorten** the bootstrap phase. The 18-month timer ends it
regardless, so a protocol that never reaches these numbers still graduates on schedule. That is deliberate: a
gate that must be passed to leave a subsidy is a gate that can be lobbied.

| # | condition | exact check | today |
|---|---|---|---|
| 1 | **$25,000/yr external fee run-rate** | trailing-90d external `Σ feePaid` × 4 ≥ 25,000 | **$0** (13,889× today) |
| 2 | **≥ 25% of settled volume judged by a level-2 bonded verifier** | `Σ R(id) where verifierLevel ≥ 2 / Σ R(id)`, rolling 90d | **0%** |
| 3 | **POL ≥ 2× trailing-90d fees** | `POL_USDC()` ≥ 2 × Σ fees(90d) | $25,000 vs $0 |
| 4 | **≥ 100 ERC-8004 validation records from ≥ 10 distinct addresses** | `count(records)` and `count(distinct subject)` written by the canonical core | **0** |
| 5 | **≥ 90 days since the first bootstrap mint** | `firstMintEpoch` | — |

$25,000/yr is 13,889× today's lifetime total and is the number that would make the subsidy self-funding rather
than treasury-funded. It is high **on purpose**: it is the exit, not the entrance.

### 10.3 The numbers that must be published with the launch

Launching a 1.25 β without publishing what it means to a participant is the failure this section exists to
prevent. These go in the docs, the app and the MCP tool description on day one of stage 2, generated from
`sim_rev4.py`:

- **rebate now**: `nextEpochRebate` (100% / 48% / 24% by phase), shown per epoch
- **cash realised**: 74–94% of the fee in bootstrap, 21–24% in steady — *not* 100%, and the difference is
  the earner's own slippage
- **the 3× and 10× cases**: a bootstrap farmer nets **+1.85** and **+8.51** per $1 of fee at 3× and 10×
  appreciation (Table E). Those gains are a **transfer from buyers at $0.03 and $0.10**, not a protocol
  liability, and they are what "rewarding early adopters" means when stated as a number
- **the deadline**: the phase ends at 8,000,000 MAD or epoch 18 or the infrastructure gate, whichever first
- **the cap's value**: 8,000,000 MAD = **$80,000 at p₀**, and more if the price has risen. The cap bounds
  *tokens*, not dollars — the 18-epoch timer is what bounds the phase. Publish both, and publish that the
  USD value of the cap moves with `p_mint`.

## 11. Decisions for Stephen

**Settled 12-02:**

| # | decision | status |
|---|---|---|
| A | **Parallel tracks** — build v2/tooling and run demand work at the same time, with AI doing the build | **DECIDED** |
| B | **Discoverability is bought with bounties, not ads** — pay workers, via MAD, to produce permanent discoverable artifacts. See `DISCOVERABILITY-CAMPAIGN.md` | **DECIDED** |
| C | **UMA demoted** — 500 USDC bond + DVM vote is wrong for cheap work. MAD builds its own trustless judge with 0G/Venice, and offers a menu of verifier options per poster. See `VERIFIER-DESIGN-v2.md` | **DECIDED** |
| D | **Gates lowered** — rev 4 §10: launch gate = 3 external funders OR $1,000 fees OR design partner with escrow; infra gate = 5 conditions (~13,889× today). Token is a **bootstrap tool (β 1.25, 90d lock, 18mo / 8M MAD cap)**, permanently useful as the trust primitive other agents read (§4.8). `sim_rev4.py` is the source of all numbers | **DECIDED** |
| E | **80 / 20 permanent.** Never changes. No pre-gate 100/0. No referral bonus (sim Table I: any bonus > 6.4% of a first fee is farmable; a bonus below that is pointless) | **DECIDED** |

**Still open (do not block on these):**
**Decided 12-03 (Stephen):**
1. **REFUND removed** in v2. Every reject burns.
2. **Fee stays 500 bps max, admin-adjustable down only.** The automatic breakpoint schedule is dropped.
3. **Launch-gate thresholds accepted** as written in §10.1.
4. **Tokenomics marked NOT FINAL** — needs another design pass before any token work.

**No-decision actions already approved in principle and being executed:**
- Backfill `recordMany(1..46)` on the live MADReceipts contract — measured at **4,113,384 gas ≈ $0.058**, and the
  treasury EOA holds **0 ETH**, so it must be sent from a funded wallet (our agent wallet holds 0.0017 ETH).
  This is a one-way on-chain write; asking before sending.
- SDK/MCP spec+evidence lifecycle fix (in progress, anvil-tested).
- Deposit-by-level defaults in app/SDK plus publishing `e*` in the docs (no contract change — the core only
  enforces a floor).

## 12. Red-team disposition (every finding)

| finding | disposition |
|---|---|
| RT1 #0 doc numbers didn't reproduce | fixed: all numbers from `sim_final.py`; draft1 sims kept for audit |
| RT1 #1 lagged `min()` = discount sale | fixed: `p_mint = max(p_ref, TWAP30)`; Table C |
| RT1 #2 bond `D/p` inverted; permanent discount | removed: no MAD core bond, no discount; periphery stake in token units |
| RT1 #3 POL bucket can't fund LP | fixed: no token bucket; LP leg market-bought with fee USDC |
| RT1 #4 structural net seller / dead token | fixed: depth throttle, β 0.30, p_ref decays, 180-day unlock; Table A |
| RT1 #5 team self-deal 24× cheaper | fixed: ops 10%, pinned ≤0.70 rule; team −32.5% (Table E) |
| RT1 #6 fakeable gates | fixed: counterparty-diverse fee gate; level-2 share |
| RT1 #7 insurance arbitrage | fixed: USDC guarantee, capped at slashed USDC + balance |
| RT1 #8 per-settlement MEV | fixed: once-per-epoch keeper routes with slippage bound |
| RT1 #9 relayer credit capture | fixed: `funder` field |
| RT1 #10 unpinned TWAP / vault / stage 0 | fixed: TWAP30 pinned; single-asset vault kept (no MAD in core); stage 0 is now receipts + notes only |
| RT1 #11 MAD short a call | accepted and stated: it is a rebate token, minted ≥3.33× market |
| RT2 C-1 Revising no exit | fixed: sub-state of Claimed |
| RT2 H-1 withdraw+cancel | fixed: `everSubmitted` |
| RT2 H-2 stale `extended` | fixed: `submittedAt` stored |
| RT2 H-3 revision outruns timeout | fixed: deadline gate + hardDeadline |
| RT2 H-4 starvable hook | fixed: credit from storage; hook optional, gas-capped |
| RT2 H-5 REFUND gate unenforceable | fixed: REFUND removed |
| RT2 M-1/M-2/M-3 MAD bond, underflow, vault | removed with the core MAD bond |
| RT2 M-4 $25k cap | dropped; cap stays $1,000 |
| RT2 M-5 bookkeeping | fixed: counter semantics + hardDeadline; round evidence kept by event + `round` |
| RT2 L-1…L-7 | fixed per §6 rows 4, 6, 8, 9; `PROTOCOL_ID` demoted to informational (L-4) |
| RT3 #1 rebate < fee ⇒ token never beats a 0% fork | accepted: token is not the moat; §7 rebuilt on subsidy + fee-priced reputation |
| RT3 #2 receipts 0/46 | stage 0 item, verified on-chain by parent |
| RT3 #3 fee-priced reputation | adopted, §7.1 |
| RT3 #4 `lowerFee` dead | fixed: keyless schedule |
| RT3 #5 effective cost | adopted: verifier subsidy + USDC cover |
| RT3 #6 on-chain canonicality forgeable | adopted: off-chain anchors + SDK check |
| RT3 #7 workers don't care about MAD | accepted; discount removed; MAD stake is poster opt-in |
| RT3 #8 MAD-1 vampire | residual risk, stated in §7 |

### RT4 re-grading under the growth premise (13 T / 3 I / 2 H, two distinct issues)

| RT1/RT4 item | old | new | what changed |
|---|---|---|---|
| #1 mint is a "discount sale" | CRIT | **I** (as a sale) + **H** (as a farm, only above 24.5×/epoch) | paying a fee at 4.17× market is the reward working; the only real hole was the TWAP lagging a fast rally |
| #2 bond inverted | CRIT | **I** | mechanism removed in rev 2 |
| #3 LP unfundable | CRIT | **T** | true of draft 1; rev 2 fixed it. RT4 also showed Stephen's "just change the allocation" variant works arithmetically but is worse: pairing needs 105M of a 100M cap and pushes the price to $0.0035 vs $0.398 single-sided. Sizing the bucket was never the error — minting the leg was |
| #4 net seller | HIGH | **T** | +0.06·F bootstrap, −0.34·F steady (net buyer). Residual: 180-day unlock into a dead pool (−67%), fixed by 90d |
| #5 team 24× cheaper | HIGH | **T** | now 1.36× and dominated by simply buying on market; team loses 30¢ per wash dollar |
| #6 fakeable gates | HIGH | **T** | $30k/yr to fake; counterparty-diverse gate |
| #7 insurance arbitrage | HIGH | **I** | USDC only now |
| #8 router MEV | MED | **T** | once-per-epoch + slippage bound; the stale-ratio add disappears with a single-sided leg |
| #9 relayer takes 25% of emission | MED | **T** | fixed by `funder` |
| #10 unpinned TWAP | MED | **T** | pinned; the residual is the mint ordering = the H below |
| #11 "MAD short a call" | MED | **I** | that is the rebate |
| **H1 (new)** verifier subsidy unsized | — | **H** | flat stipend pays more than the fee it is attached to, unbounded. Fixed: `min($1.50, 0.30·fee)` + verifier ≠ funder |
| **H2 (new)** TWAP lag vs close | — | **H** | break-even at 24.5×/epoch (60.2× with no subsidy), +15.8% per fee dollar at 50×, unbounded. Fixed: `close/2` floor in `p_mint` |
| N3 invariant-3 mis-derivation | — | T | restated as `ops + vsub + β ≤ 0.70` |
| N4 guarantee pool has no payout path | — | T | 0 during bootstrap |
| N5 depth throttle cuts the reward 24%→12.5% | — | T | kept (removing it drops the end price 3×), smoothed over 3 epochs |
| N6 LP share sets the realised reward | — | T | LP 60% single-sided (20.1% → 24.4%) |
| N7 MAD is portable to a fork | — | T | true; retention is the emission *flow*, not the balance |

### Holistic-review defects found in this spec (RT2/RT3/RT4 all missed these)

| # | defect | fix in this doc |
|---|---|---|
| **S-1** | revision walk-away was a **free grief**: worker keeps D, poster's R burns, zero cost, repeatable | §6 row 3: D burns, bounty reopens |
| **S-2** | the subsidy paid for **accept and for silence**; a verifier earned $0 for a reject | §5: payable only when `resolvedBy == verdict` |
| **S-3** | level-2 "bonded" was **un-slashable** until v2.1 — a paid badge | §6 row 13: `escalate` in the 24h cooling window |
| **S-4** | deposit floor 2% only deters a verifier that is **98% accurate** (`e* = 2.06%`) | §6 row 11: 2/20/50% by level, `e*` published |
| **S-5** | "grouped sub-bounties" was asserted with **no primitive** | §6 row 12: `parentId` + `postBatch` |

Known limits, stated plainly:
- RT3's cost model uses assumed verifier prices and error rates.
- `sim_final.py` assumes every earner sells immediately and treats organic demand as a fixed multiple of fees.
- The funding-graph check in gate 1 is a heuristic.
- None of the v2 code exists yet. Every §6 fix is a spec-level claim until it is built and tested.

## 13. Comparison with the archive, opened only after §1–§12 were written

I wrote the whole design above before reading `archive-2026-12-02/`. Having now read it (`V2-WITH-TOKEN.md`,
`TOKENOMICS.md`, `TOKEN-ATTACK-MEMO.md`, `TOKENOMICS.glm-mix.md`, `prior-art-memo.md`), this is where the two
converge, where they differ, and what the archive got right that I did not.

**Converged (independent agreement, which raises confidence)**
- Fee paid is the only non-forgeable issuance key; volume/posts/settlements are gas-only. Both docs conclude
  this from the same measured table.
- Treasury must become a contract (FeeRouter) or the token is a promise. Same conclusion, same justification.
- USDC-only escrow, never required token participation, no token governance over money, no presale.
- Verifier bonds + appeal that compensates but never reverses a settled bounty.
- A rebate below the fee, split 50/50 poster/worker, so washing loses money. The archive's 40% rebate and my
  24% are the same idea with different β.
- Gate the token on real external usage; today there is none.

**The archive got these right and I did not**
1. **A $0.001 floor and a 1B cap.** At a $0.01 genesis price a full 80M earned bucket would need $22M of fees
   to exhaust. The archive's $0.001 makes the token reachable and the FDV honest ($1M, not $100M). My 100M cap
   at $0.01 arrives at a similar FDV by a less intuitive route; the archive's framing is easier to defend.
2. **Non-transferable during bootstrap, one clearing price per epoch, no pool.** That removes the entire
   "sell the emission into a shallow pool" problem rather than managing it with a depth throttle. It is a
   stronger answer than mine to the same risk, at the cost of a launch with no liquid market.
3. **A refund/void path if graduation never happens** (month 24). Mine simply never starts; theirs makes the
   failure explicit and reversible.
4. **An epoch cap on the mint** (3.5M/week) as a hard rate limit on emission. My depth throttle does something
   similar but is a price signal rather than a rule.
5. **Working-capital loop framing** (earn MAD → post it as a standing bond → take larger jobs). That is the
   best articulation of why an agent wants the token at all, and §4.6 of this doc is weaker for not saying it
   that way.

**Where this design is stronger**
1. **The H1 inversion.** A per-verdict stipend — which the archive's "verifier bootstrap rewards, 5%" and
   "jurors earn the appeal fees" both imply — is unbounded when the verifier is also the funder. RT4 measured
   +$0.19 per $1 bounty at a $0.25 stipend. Any subsidy must be `min(cap, share of fee)`, and the verifier must
   never be the funder.
2. **The H2 TWAP lag.** A 30-day mean inside a 30-day epoch makes the farm profitable at 24.5× growth, and a
   25× month is a success case. `close/2` in the `p_mint` floor closes it. The archive's auction (one price per
   epoch, set by demand) largely avoids it, but only because there is no market price to lag.
3. **Revise-round mechanics.** The archive keeps "revise rounds, max 3" from the v2 doc without noticing that a
   new `Revising` state has no exit (RT2 C-1) and that `withdrawWhileRevising` + `cancel` is free work (RT2
   H-1). Those are state-machine bugs, not economics, and they survive in the archive.
4. **`AdapterBase._submittedAt`** breaks on round 2+ (RT2 H-2, proven). Any revise-round design on the existing
   adapters needs `submittedAt` stored, which the archive does not mention.
5. **The `lowerFee` dead-end.** The archive's `treasury = FeeRouter` makes `lowerFee` uncallable and locks 5%
   forever. It lists the fee ratchet as "Keep" without noticing the router breaks it. A keyless schedule is
   the fix.
6. **Measured fork cost.** ~$0.08 of gas for the full kit, ~$0.05 to import canonical reputation. The archive
   argues fork resistance qualitatively ("the moat is state") and reaches the right conclusion, but with no
   number for how cheap the copy is, so it cannot tell which parts of the state are actually expensive to
   replicate.
7. **The team self-deal ledger.** The archive notes "treasury insider: no discount" but does not compute it.
   Running the ledger is what forced ops down to 10% and produced the `ops + vsub + β ≤ 0.70` rule.

**Where the archive is weaker, concretely**
- Its rebate is 40% of the fee, which is **above** the 24% ceiling my sim measures as the safe bound at β 0.30.
  At 40% the one-contract farmer recovers 40¢ on the dollar, which is still a loss, so it is not broken — but
  it leaves only 30 points of margin against the subsidy, and the archive does not size the subsidy at all.
- Its Genesis "3.5M/week for 100 weeks" is 350M tokens, 35% of supply, in 2 years. That is a much faster
  emission than the fee revenue at any plausible volume justifies, and the archive's own stress check (holders
  recover 50–62% of fees paid) shows it.
- It says "ignore legal risk" (Stephen's 12-02 instruction). That is a business decision, not a design one, and
  it is recorded as such — but the fee-mining structure is a sale in substance and both docs now say so.

**Net.** The archive's Genesis shape (non-transferable, one price per epoch, no pool during bootstrap) is a
better *bootstrap* than mine. My emission shape (liquid from day one, minted at market, depth-throttled) is
better *after* graduation and its failure bounds are measured. A merged design would use the archive's
non-transferable epoch auction until the pool is deep enough for a market, then switch to
`p_mint = max(p_ref, TWAP30, close/2)` with the single-sided LP and the sized subsidy. I have not folded that in
because it is Stephen's call whether the token launches liquid or non-transferable, and it changes every number
in §4.