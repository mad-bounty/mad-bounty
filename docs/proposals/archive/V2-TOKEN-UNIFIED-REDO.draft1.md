> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# MAD Bounty v2 + token: one unified design

Status: proposal. Nothing deployed. Written 2026-12-02 as an independent redo — the prior drafts in
`docs/proposals/archive-2026-12-02/` were deliberately NOT read before this document was written.

Provenance (every turn of this work):

| turn | work | model |
|---|---|---|
| parent, turn 1 | skill load, repo recon, live on-chain verification | claude-opus-5.5 (0G router, `0g-anthropic`) |
| subagent R1 | token/launch/fork research brief, 57 sources | claude-opus-5.5 |
| subagent R2 | 22 Foundry proofs against the live core, live gas + USD pricing | claude-opus-5.5 |
| parent, turns 2+ | design, red-team dispatch, revision | claude-opus-5.5 |

Sources of truth used, in order of authority: `src/MADBountyCore.sol`; live chain reads at
`0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850`; `test/redo/R2*` (new, this work); `site/explorer/data.json`;
`periphery/src/*`; `deployments/base-mainnet.json`; `market/VERDICT.md`. Research claims carry their
citations in `research/R1-token-mechanisms.md`.

---

## 1. Ground truth first

Everything below is measured, not assumed. Live reads 2026-12-02, Base block 65,106,697.

| fact | value | how |
|---|---|---|
| core | `0xa2Be…f850`, deployBlock 62,801,963 | `deployments/base-mainnet.json` |
| `nextId` | 47 (46 posted) | `cast call` |
| `feeBps` | 500, ceiling 500, rachet down only | `cast call` |
| `MAX_REWARD` | 1,000 USDC; `MIN_REWARD` 1; deposit ≥ max(1, 2%·R) | `cast call` |
| treasury | `0x4a14…5aF7` | `cast call` |
| treasury is a **contract?** | **no — `cast code` returns `0x`** | `cast code` |
| treasury USDC balance | **1.80 USDC** = exactly `stats.feesCollected` | `cast call balanceOf` |
| bounties by state | 36 Paid, 5 Cancelled, 2 Burned, 1 Refunded, 2 Open | `data.json` |
| distinct posters | **1** (our own agent wallet) | `data.json` |
| distinct workers | 2 (one of them is our own e2e wallet, `cast code` = `0x`) | `data.json` + `cast code` |
| distinct verifiers | 5 (1 team EOA + 4 adapters) | `data.json` |
| lifetime fees | **$1.80** | `data.json` + balance |
| lifetime paid to workers | $70.20 | `data.json` |

Two consequences that shape the whole design:

1. **There is no revenue.** The protocol has earned $1.80 in its life. Every token mechanism must therefore
   be *revenue-anchored and self-limiting*: any fixed emission schedule, any presale, any treasury-funded
   subsidy is a promise the current cash flow cannot keep. This is the single most important constraint and
   the reason VERDICT.md says "no PMF today" — that finding stands, and this document does not overturn it.
2. **The treasury is an EOA, and `_accept` pays the fee with a plain `usdc.transfer` from the bounty vault.**
   An ERC-20 transfer runs no recipient code. R2 proved it: a contract treasury (`FeeSink`) received 5 USDC
   with `pokes() == 0`. So **v1 cannot route a fee into any contract logic, ever.** Any design where fees
   fund an LP, a minter, or an insurance pool requires a **new core** whose `treasury` is a `FeeRouter`
   contract. That is the one unavoidable structural change, and it is why v2 and the token are one project,
   not two.

## 2. What the contract actually lets you count (and what it costs to fake)

R2 wrote 18 tests against a fresh core and 4 against a fork of Base mainnet pointed at the **live** core,
then priced real receipts at 0.006 gwei and ETH $1,681. The table is the empirical foundation of the token
design, so it is reproduced here in compressed form. R = reward, D = deposit, fee = 5%·R.

| path | what the chain shows | farmer's cost |
|---|---|---|
| one contract = poster + worker + verifier, post→claim→submit→settle(accept) **in one tx** | a complete `Posted/Claimed/Submitted/Paid(byTimeout=false)` | **fee only** — D round-trips inside the tx. 320,460 fork gas → **$0.0535 per Paid at the $1 floor**, $5.0031 at $100 |
| post → cancel | `Posted, Cancelled` | **$0** fee. $0.0028–0.0034 gas at any R up to $1,000 |
| timeout (`payOnTimeout`) | `Paid(byTimeout=true)` | fee + ≥12h; the flag is the only difference |
| reject BURN | `Rejected → Burned(R+D)` | R+D destroyed (100% of face) |
| reject REFUND with agent-as-verifier | `Rejected → Refunded`, agent gets R back | **D only** = $1 for any R ≤ $50 |
| reject → reverse | `Rejected → Reversed → Paid(byTimeout=false)` | fee, charged once |
| ERC-1271 `claimAuthorizer` bond gate | works on the **unmodified** live core | ~$0.0002/claim; but it is a `staticcall`, it cannot lock at claim time, cannot see abandonment (worker zeroed, state back to Open), and cannot see `Rejected` as final |
| verifier adapter as outcome hook | adapter is `msg.sender` of `settle` and can move value in-tx | **`payOnTimeout` gives the adapter zero calls** |
| treasury as a contract | receives USDC, **runs no code** | — |

**Rule extracted.** On v1, a token keyed to *anything except fee paid or USDC burned* is mintable for
between 0% and 5% of face value:

- Posted count, escrowed volume, open TVL, Cancelled/Expired → **gas only** ($0.003 per $1,000 of "escrow").
- Paid count, Claimed/Submitted → **$0.0535 each**.
- Σ reward on Paid → **5% of face** (20× leverage).
- agent ≠ worker, distinct-worker counts → a second free EOA, same cost.
- "real verdict" (`byTimeout=false`) → the self-verifier and `reverse` both produce it.
- verifier activity / Rejected counts → REFUND costs D only.
- anything read from **storage** that distinguishes timeout, reversal, or settle-caller → not in storage.
  Those are event-only. An on-chain minter cannot filter on them.

Only three keys are priced at or above face: `Paid.fee` (≈$1.00006–1.07 per $1 of fee), `Burned.amount`
(100% of face, destroyed), and REFUND `depositBurned` (1:1, tiny). **The token design uses exactly one of
them: fee paid.**

---

## 3. Design invariants

These are the rules every mechanism below must satisfy. They are the acceptance criteria, not decoration.

1. **Price, don't detect.** One contract can be poster, worker and verifier in one tx. Any defence that
   depends on recognising self-dealing fails. Every issuance rule must make farming cost ≥ what it yields.
2. **Issuance is keyed to fee paid, only.** Not volume, not count, not time, not role, not a verifier hook.
3. **The deposit never goes to the poster.** (v1 already true; keep in v2, including the token-bond path.)
4. **A poster-controlled verdict never returns R to the poster.** v2 enforces REFUND ⇒ verifier level ≥ 1
   **in the core**, not in the app.
5. **No mutual release.** A worker facing a bad reject would always agree to save D, which would hand the
   poster free work.
6. **The escrow asset is USDC. Always.** The token is never the reward currency.
7. **No token governance over fees, treasury, verifier allowlist or upgrade.** No upgrade exists to govern;
   the token must not become the thing that could.
8. **No oracle prices the collateral.** Token-denominated bonds are set in token units by protocol constant;
   a DEX TWAP is only ever used for *emission accounting*, where manipulation is profit-neutral (§5.4).
9. **Finality is the product.** A settled bounty is never reversed. Appeals compensate, they don't unwind.
10. **Unminted supply is never reallocated.** If emissions under-run, those tokens never exist. No "leftover
    goes to the team" clause — that is the classic slow rug and agents will price it.

---

## 4. The token: MAD

### 4.1 What it is not

Not a claim on fees. Not a dividend. Not governance. Not a presale. Not required to post or to claim a
bounty — **the USDC path is always open at the same terms**, because that is the only credible answer to
"we can fork you and charge zero" (see §7).

### 4.2 Supply and allocation

Hard cap **1,000,000,000 MAD** (18 decimals). **Nothing is premined except a POL seed.** Every MAD that the
`EpochMinter` mints to posters and workers mints the side buckets alongside it, pro rata:

| bucket | share of every mint | how it can leave | terms |
|---|---|---|---|
| **Earned** (posters + workers) | 65% | claim | minted only against fee paid (§4.4); **unminted is never reallocated** |
| **Team / project** | 20% | vesting contract | each epoch's team tranche vests linearly over 36 months from its own mint date; it **cannot be a worker bond or a verifier bond** |
| **Protocol-owned liquidity** | 10% | `POL.addLiquidity` only | paired with fee USDC; LP position locked forever; no withdraw path exists |
| **Insurance** | 5% | `Insurance.cover` only | released only to top up a worker when a slashed verifier bond is short |

One genesis exception: **2,500,000 MAD** (0.25% of cap, drawn from the POL bucket) seeds the pool at `p_0`
against the team's disclosed USDC seed (§5.3). It is LP from block one and has no withdraw path.

Why pro rata and not a genesis premine. `token-sim/sim_redo.py` Table A2: in the base case (fees grow to
~$43k/epoch) 36 epochs mint 11.3M earned MAD. A 200M genesis team allocation would be **55% of supply**
against that — 57% in the bear case, 50% even in the bull case. Agents read cap tables. Pro rata pins the
team at exactly 20% of whatever exists, and the team only gets paid if the protocol earns fees. It is also
the cleanest answer to "is this a rug": there is nothing to dump before there is usage.

### 4.3 Fixed price, bonding curve, or neither — with the arithmetic

The brief allowed either. **The correct answer is neither: no primary sale exists.** Reasoning:

*Fixed price p.* If market > p, the mint is a free call option: borrow, mint at p, sell into the pool, repeat.
If market < p nobody mints. The only stable point is market == p, which makes the token a pure rebate with no
upside. R1 documents the general form of this failure and found no canonical source for it precisely because
it is arithmetic, not literature.
*Bonding curve.* The price is set by a float that a self-dealer moves for 5% of nothing, so the curve prices
the farmer's own activity. Add sniping (Clanker-style 99% decaying launch fee exists because of it) and a
0.63–3.09% graduation rate on pump.fun-style curves. A curve also requires a sale, i.e. a presale posture.
*No sale.* Supply enters only by earning. There is no mint price to arbitrage, no presale, no allocation to
defend, and nothing for a sniper to buy. The only way to acquire MAD is to pay a fee (earn) or buy it from
someone who did.

This is a strictly smaller attack surface, and it is the only variant where "not easily gameable" is provable
rather than argued (§5.4).

### 4.4 Emission: revenue-anchored, USD-denominated

At the close of each 30-day epoch *e*:

```
F_e      = fees paid into FeeRouter during epoch e      (USDC, via onFee; v1 stage-0: from Paid logs)
B_e      = β · F_e                                       β = 0.50, emission budget in USD
p_e      = reference price, USDC per MAD (ratchet, below)
minted   = B_e / p_e   to earners, pro rata by credit;  + 20/65, 10/65, 5/65 of that to the side buckets
credit   : 50% of each bounty's fee to its poster, 50% to its worker
```

No time schedule, no cap per epoch: the only limit is revenue, and the hard cap. `sim_redo.py` Table A shows
it never binds within 36 epochs even in the bull case (7.5% of the earned bucket used).

**Reference price ratchet. Up only.**

```
p_0     = 0.01 USDC
p_{e+1} = max( p_e , min( TWAP30_e , 2·p_e ) )
```

`p` can never fall. Consequences:

- Tokens are always minted at `p ≥ market`. A recipient can never sell an epoch's emission for more than
  `B_e` dollars at the time of minting. That is the whole anti-farm property (§4.5).
- Pushing the TWAP **down** does nothing (p does not follow). Pushing it **up** raises p permanently and
  shrinks every future mint. That is griefing, with no payoff, at the Table D cost (a 2× pump against a $25k
  full-range pool costs ~$3,000 of slippage). Bounded by the 2×-per-epoch step.
- After a crash, emissions are worth little in USD until the market climbs back to p. That is a deliberate
  trade: the alternative (letting p fall) re-opens mint arbitrage, because a crash-then-recover cycle would
  mint up to `p_old/p_new` times as many tokens per fee dollar.

Why β = 0.50 and not 0.90. `pool_redo.py` Table G models a fee-funded full-range pool where every recipient
sells immediately (worst case). With $5k/epoch fees, a $25k seed and 60% fee→LP:

| β | end price (36 ep) | POL USDC | USDC actually extracted per $1 fee |
|---|---|---|---|
| 0.90 | 0.00126 | $94k | 21.5% |
| 0.50 | 0.00223 | $100k | 18.2% |
| 0.50 + 10% of fees in bond demand | 0.00340 | $109k | 23.3% |

Raising β from 0.5 to 0.9 buys recipients 3 cents per fee dollar and pushes the price down 44%. The realised
rebate is set by pool depth, not by β. So β = 0.5 costs honest users almost nothing and doubles the farm loss.

### 4.5 The anti-farm theorem

A farmer is poster + worker + verifier on everything he posts (R2 path 1, the cheapest attack). He pays `f`
in fees, gets credit for all of it, and in the best case is alone in the epoch, so he receives `β·f` dollars
of MAD minted at `p ≥ market`.

| quantity | value |
|---|---|
| cost | `f + gas` (gas $0.0035 per round, R2) |
| emission, valued at the mint price | `β·f = 0.5·f` |
| emission, valued at market when minted | `≤ 0.5·f` (because p ≥ market) |
| emission, realised by selling into the POL | **11–47% of f** across every case in Table G |
| **P&L** | **`≤ −0.5·f − gas`** at mint, **−53% to −89% of f** realised |
| break-even | the market must reach **2× p** before his lock ends, and he must exit through a pool he is paying to deepen |

Three things follow, and they are the whole defence:

1. **Farming is a guaranteed loss of at least half the fee**, even before slippage. Every farmed dollar is a
   fee the protocol keeps, and 60% of it deepens the pool he would have to exit through. LooksRare paid
   emissions worth more than its 2% fee and ran at 68–98% wash volume for over a year (R1). Here the rebate
   is structurally below the fee, so the farm runs at a loss.
2. **Farming only pays if MAD at least doubles between mint and unlock** (90-day lock). At that point the
   "farmer" is a buyer paying 2× the mint price with a lock, which is not an attack.
3. **The protocol's maximum exposure is `β·F`, measured in tokens minted at or above market.** No path mints
   value in excess of revenue. Wash volume is only "bad" here in that it inflates vanity metrics. It cannot
   drain anything, because it pays for itself plus 50%.

Contrast with the keys R2 rejected: a count key leaks ~100% (one Paid = $0.0535), a volume key leaks 95%
(5% of face). Fee-keyed with `β < 1` and `p ≥ market` is the only construction where the farmer loses money.

### 4.6 Residual gaming surfaces (stated, not hidden)

- **Sybil on the role gate.** The gate is "has ≥1 settled bounty as poster or worker in the trailing 12
  months, per receipts". R2 prices a fake receipt at **$0.0535**. So the gate is anti-noise, not anti-fraud,
  and it is deliberately not load-bearing. The price is the defence (§4.5); the gate only keeps
  non-participants out of the supply and makes supply endogenous to use.
- **Epoch-splitting.** A farmer who is the only participant captures the full `B_e`, but `B_e = 0.5·F_e`
  and he paid `F_e`. Splitting across addresses never increases the total; the per-address cap only reduces.
- **TWAP pumping.** Raises `p` permanently, so every later mint is smaller. That is griefing (it hurts
  recipients, pays the attacker nothing) and costs real slippage: about $3,000 per 2× step against a $25k
  full-range pool, at most one step per epoch. Pushing `p` down is impossible.
- **Sandwiching the POL top-up.** The 60% fee→LP route buys MAD. Mitigate with a time-sliced add-liquidity
  (≤1/7 of the epoch's budget per day) and a max-slippage bound; the loss is bounded by the slice, not the pool.
- **Contract posters.** Credit goes to the address that paid. A contract that posts must implement a claim
  path, or its credit is stranded. Document it; don't "fix" it with `tx.origin`.
- **Pool too thin to sell into.** Real. The answer is that emissions are small until fees are real, and POL
  grows only with fees, so the token cannot get ahead of its own liquidity unless the team funds it (which
  is the honest ask in §6.3).

### 4.7 Token utility (post-bootstrap)

Only mechanisms that are contract-checkable and that a fork cannot copy for free.

1. **Worker bond asset, poster opt-in.** In v2 a poster may set `allowMadBond`. A worker may then post the
   claim deposit in MAD. The required amount is `minDeposit(R) / p` tokens, where `p` is the minter's up-only
   reference price, which is always at or above market. So a MAD bond is worth **at most** the USDC bond at
   market. Honest limit: it can be worth much less after a crash, which is why it is the poster's choice and
   never the default. No DEX oracle is read at claim time. The bond round-trips on Paid. It is **burned** on
   Abandoned/Rejected (100% of face, one of R2's priced keys) and is never paid to the poster (invariant 3).
   An oracle-priced bond is how Inverse Finance ($15.6M) and Mango (~$116M) were drained (R1). Here the price
   used only ever overstates the token, so manipulation can make a bond *bigger*, never smaller.
2. **Fee discount for MAD-bonded work.** 500 bps for a USDC-bonded worker, **350 bps** for a MAD-bonded worker
   (the worker pays the fee, so the worker gets the discount). The core reads the bond asset at accept.
   1-wei-bond evasion is impossible because the amount is `minDeposit/p`. A self-dealer gets the discount too,
   but emission credit is the fee actually paid, so a cheaper fee mints proportionally less. There is no free
   mint in it. This is the token's only cash flow: **1.5% of each MAD-bonded bounty**, in the contract.
3. **Verifier bond.** Badge level 3 (§5.5) requires a MAD bond held by the verifier address and slashable on
   an overturned verdict (v2.1 appeal). Verifiers cannot *earn* MAD, so they must buy it from participants —
   demand from the best-informed party, without an issuance channel for them.
4. **Insurance.** The 5% reserve tops up a worker's compensation when a slashed verifier bond is short. Only
   slashing can release it.

Table F in `sim_redo.py` checks the discount against the bond. At `p_0` = $0.01 a MAD bond plus the 150 bps
discount beats a USDC bond for rewards up to ~$100. Above that the worker must believe in the token. That is
the honest scope of the utility: it is a small-bounty perk, not a reason to hold.

Not utility, do not build: staking for yield, "boost" multipliers, tiered posting rights, governance.

---

## 5. Fees and the FeeRouter (bootstrap)

### 5.1 The one structural change

v2 core takes `treasury` = a `FeeRouter` **contract**:

```solidity
interface IFeeSink { function onFee(uint256 id, uint256 fee, uint8 bondAsset) external; }
// in _accept, after moving USDC:
try IFeeSink(treasury).onFee(id, fee, uint8(b.bondAsset)) {} catch {}
```

`try/catch` for the same reason the vault uses `try` on transfers: a broken sink must never be able to stall
a settlement. A reverting sink loses only that fee's routing, never the worker's payout.

### 5.2 Split

| phase | trigger | LP (POL) | ops / verifier subsidy | buy+burn | insurance |
|---|---|---|---|---|---|
| **bootstrap** | cumulative fees < $250,000 | **60%** | 30% | 0% | 10% |
| **post-bootstrap** | cumulative fees ≥ $250,000 | 30% | 30% | 20% | 20% |

The bootstrap LP route pairs fee USDC with MAD from the 10% POL bucket at the reference price and adds
liquidity to a **full-range, protocol-owned, permanently locked** pool. Full-range because depth across the
range, not headline TVL, is what makes a pool expensive to manipulate (R1: a $52k full-range pool needed
~$115M to attack; concentrated liquidity is the weak case).

Why no burn during bootstrap: buy-and-burn at $1.80 of revenue is theatre, and during bootstrap a burn
*raises* the price, which is precisely the condition that makes farming profitable (§4.5). Burns start after
the bootstrap window, when the emission budget is decaying.

### 5.3 Funding reality

Fees of $1.80 buy $1.08 of LP. **The mechanism is right; the money does not exist yet.** The "treasury-funded"
half of the bootstrap LP has to be a disclosed stablecoin seed: **$25,000 USDC from the team**, paired with the
2.5M-MAD genesis seed at `p_0`. It is locked forever on the same terms as fee-funded LP. Without it the token
does not launch (gate 4, §10).

What the seed buys, from Table G (60% fee→LP, $5k/epoch fees, β 0.5): after 36 epochs the POL holds about
$100k of USDC, all permanently locked and protocol-owned. The team's $25k does not come back as USDC. It
comes back as a deeper pool for a token the team holds 20% of.

---

## 6. v2 core: the merged spec

One immutable core, deployed once. Everything below must be pinned before deploy; there is no second chance.

### 6.1 State machine

```
None → Open → Claimed → Submitted → {Paid | Rejected → (Paid via Reverse | Burned | Refunded)}
                 ↑            ↓
                 └──── Revising ────→ Submitted   (≤ MAX_REVISIONS = 3)
Open → Cancelled (agent) | Cancelled (refundExpired)
Claimed → Open (reclaimAbandoned, D burned)
```

New relative to v1:

- **`Revising` + `requestRevision(id, reasonHash)`**, verifier-only, from `Submitted`. Sets state
  `Revising`, `revisions++`, deadline `+workWindow`. Worker `submit`s again → `Submitted`. `MAX_REVISIONS = 3`
  immutable. After the 3rd resubmission the verifier may only accept or reject.
- **`withdrawWhileRevising(id)`**, worker-only: deposit back, state → `Open`. The worker gains nothing by
  doing it (they keep only their effort), so it is never a lever against the poster.
- **Per-round bounds**: each round adds ≤ one work window + one review window, so bounty life is bounded by
  `3 × (work + review)` independent of `openUntil`.
- **`noteHash`** (keccak of a `MADBNOTE1` JSON note) inside `VERDICT_TYPEHASH` and `REVERSE_TYPEHASH`, plus
  on `requestRevision`. Reasons become signed, not calldata gossip. The v1-compatible calldata-tail note
  still works for `cancel`/`extendReview`.
- **Stall guard**: verifier silence past review still pays the worker (`payOnTimeout` unchanged). A verifier
  can therefore never win by doing nothing, and revisions cannot be used to run out a worker's patience for
  free — each round costs the verifier a signed reason and grants the worker a fresh window.

### 6.2 Bond asset

```solidity
enum Asset { USDC, MAD }
// Params.allowMadBond (poster opt-in). Worker picks the asset at claim.
// MAD amount = minDeposit(reward) * 1e18 / minter.refPrice()   // up-only ratchet, never below market; no DEX read
// feeBps at accept = asset == MAD ? feeBpsOf[id] - 150 : feeBpsOf[id]
```

The deposit floor `max(1 USDC, 2%·R)` and `MIN_REWARD = 1` are unchanged from v1. `MAX_REWARD` goes up in v2 (§6.6).

### 6.3 Verifier independence, enforced

| level | check (on-chain or reproducible) | badge |
|---|---|---|
| 0 | verifier == poster, or a Multi signer == poster | "Poster judges own bounty" — **BURN only** |
| 1 | allowlisted rule adapter (`OnchainCheck`, `HashReveal`, `TeeML`, `Fallback`) **and** the per-bounty config passes `sdk.assessBounty` | "Rule-checked" |
| 2 | public oracle (UMA / Verdikta-adapter) with a bond the poster does not control | "Oracle-judged" |
| 3 | ERC-8004 identity, different owner from the poster, identity attestation, no funding link in N hops, **and a MAD verifier bond** | "Independent, identified" |
| + | `MADReceipts`: bounties judged, reject rate, reject rate per poster, **reversals** | shown beside any badge |

The core, not the app, enforces `rejectMode == Refund ⇒ registry.level(verifier) >= 1`. v1 left this to a UI
convention; that was wrong, because the interface is not the only client and agents read the contract.

`MADReceipts` needs one v2 fix: a bounty that was Rejected then Reversed ends in state `Paid`, so the
receipt currently records an *accept* and loses the reversal. `Reversed` is event-only (R2 §4). v2 core
therefore stores `reversed` in the Bounty struct so the receipt can count it. Cheap, and it is the single
most informative verifier statistic there is.

### 6.4 Canonicality

`PROTOCOL_ID` (immutable, keccak of name+version+genesis) and `parent()` (0 for the canonical core, the
canonical address for any authorised successor). An agent holding only an address can read `NAME()`,
`VERSION()`, `PROTOCOL_ID()`, `TERMS()`, `manualURI()`, `manualHash()` and tell a fork from the network.
Keep the v1 self-describing pattern; it is the cheapest thing that has ever worked for agent discovery.

### 6.5 What v2 must NOT change

No owner, no proxy, no pause, no upgrade. USDC escrow. Burn-on-reject default. Silence-pays-worker. Fee
ratchet down-only, locked per bounty. These are the properties that make the escrow worth using; a token is
not a reason to relax them.

### 6.6 Reward bounds

v1 caps at $1,000. v2 should raise the cap **only for level ≥ 2 verifiers**, e.g. `reward ≤ 1,000` for
level 0–1 and `≤ 25,000` for level 2–3. Rationale: the cap exists to bound the damage an immutable contract
can do in one bounty, and the binding constraint is verifier quality, not poster appetite. Level-gating it
prices the risk where it actually sits. Keep `MIN_REWARD` at $1.

---

## 7. Fork resistance: what is actually for sale

The contracts are MIT and an agent can redeploy them in four minutes. R1's history is unambiguous: Sushi
pulled $800M+ of liquidity with emissions and still lost 46% while Uniswap's TVL went up 165%; liquidity
bought with emissions follows emissions. **Emissions are not a moat, and code is not a moat.** So the design
must not pretend otherwise, and the token must not be justified as a moat.

What a fork does not get, in descending order of durability:

1. **Counterparty liquidity.** Workers and posters who are already there. A fork has an empty order book and
   a 0% fee on zero volume. This is the real moat and it is built by the escrow product, not the token.
2. **Verifier capacity with history.** Adapters, oracle integrations, signed verdict records, slashable
   bonds. Level 3 verifiers took time to become level 3.
3. **Reputation state.** `MADReceipts` and `MADAttest` are per-address tallies read from core storage. The
   v2 receipts are ERC-8004-readable, so reputation earned here is portable *outward* — which reduces the
   reason to leave, and cannot be copied *inward* without the escrows that produced it.
4. **Distribution.** The MCP registry entry, the skill pack, `llms.txt`, the SDK in agents' dependency trees,
   the docs in agent crawlers. Copyable in principle, but the installed base is not.
5. **The token's subsidy.** A fork can copy the emission contract but not the pool. A 0%-fee fork has no
   revenue to subsidise anything, no rebate to offer, no bonded verifier set, and no insurance. That is the
   honest pitch: *pay 5% and get a network; pay 0% and get a contract.*

Corollary that must be stated in the docs and never violated in the code: **never make MAD required to
post, claim, or settle a bounty.** The moment the USDC path is gated, the fork's pitch becomes true and the
network loses the argument it can actually win.

---

## 8. Ship order

| stage | content | deploy risk |
|---|---|---|
| **0. Now** | v2-compatible emissions on **v1** via a bonded merkle epoch minter (fee data comes from `Paid` logs; root published with a bond and a 7-day challenge). Trust caveat: the root publisher is a trusted link, mitigated by a bond and a public recompute script. | none to the core |
| **1. v2 core** | §6: revise rounds, bond asset, registry-enforced REFUND, `Reversed` in storage, `FeeSink` treasury, `PROTOCOL_ID`. Ships the product improvements (#36-style disputes stop being burns). **Token switch OFF** — `feeBpsOf` 500, no MAD asset, sink routes to a plain 30/70 ops/insurance split. | new core + 5 adapters + Sourcify + SDK/MCP/app/docs + manualHash + e2e on Sepolia then mainnet. Same ripple size as the 5% fee change. |
| **2. Token** | MAD, `POL`, `EpochMinter`, `Insurance`, bond asset live, fee discount live. | only after the gate in §10 passes |
| **3. v2.1** | verifier bonds + bonded appeal (compensates, never reverses) | after real adjudication volume |

Stage 1 is worth doing on its own merits regardless of the token. Nothing in stage 1 depends on stage 2
succeeding, which is the right way to sequence an immutable system.

---

## 9. Parameters (all must be pinned before any deploy)

| parameter | value | note |
|---|---|---|
| supply cap | 1,000,000,000 MAD | hard cap |
| per-mint split earned / team / POL / insurance | 65 / 20 / 10 / 5 | pro rata, no genesis premine |
| genesis POL seed | 2,500,000 MAD + $25,000 USDC | at p_0, locked forever |
| β | 0.50 | emission USD budget as a fraction of epoch fees |
| epoch | 30 days | close is permissionless |
| `p_0` | 0.01 USDC/MAD | reference price |
| `p` ratchet | max(p, min(TWAP30, 2p)) | up-only, ≤2×/epoch |
| lock | 90 days linear | all earned mints |
| team vesting | 36 months linear per tranche | from each tranche's own mint |
| MAD bond | `minDeposit(R)/p` tokens, poster opt-in | no DEX oracle |
| fee, USDC bond / MAD bond | 500 / 350 bps | `MAX_FEE_BPS` stays 500 |
| revise rounds | 3 | immutable |
| REFUND gate | verifier level ≥ 1, core-enforced | |
| reward cap | 1,000 (level 0–1) / 25,000 (level 2–3) | |
| FeeRouter bootstrap | 60 LP / 30 ops / 10 insurance | until $250k cumulative fees |
| FeeRouter steady | 30 LP / 30 ops / 20 burn / 20 insurance | after |

## 10. Decision gates

Do **not** launch the token until all four hold. Each is measurable from the explorer, not from vibes.

1. **Fee run-rate ≥ $100k/yr** (≈$8,300/mo). Below that the emission budget is under $4.2k/mo and the token
   is a rounding error with a price chart attached.
2. **≥ 10 distinct posters and ≥ 20 distinct workers** over a trailing 90 days, at least half of them not
   operated by us. Today: 1 poster, 2 workers, both ours. This is the actual gate.
3. **Level ≥ 1 verifiers handle ≥ 50% of settled volume.** Otherwise the token is monetising a coin flip.
4. **A disclosed stablecoin commitment of ≥ $25k** for the LP match. Without it the 60% routing is a
   rounding exercise and the pool is unbuyable anyway.

If gate 2 does not move within the next two quarters, the correct action is stage 1 only — ship the v2 core,
skip the token, keep the option. That is also what `market/VERDICT.md` recommends, and nothing in this design
reverses it.

## 11. Open questions for Stephen

1. Do we accept "no primary sale" (earn-only supply, pro-rata team)? It removes the presale, the mint arbitrage and the
   regulatory weight, at the cost of a slower float and no launch-day liquidity.
2. Is a $25k stablecoin LP commitment on the table if the gates pass — and if not, does the token wait?
3. Fee discount 500→350 bps for MAD-bonded workers: 30% of gross revenue given up, in exchange for structural
   token demand. Cap it per epoch, or leave it uncapped?
4. Reward cap by verifier level ($1,000 → $25,000 at level 2+): do we want that in v2 or wait?
5. Stage 0 (bonded merkle emissions on v1) — worth building now as a live test of the mint path, or skip
   straight to stage 1?
