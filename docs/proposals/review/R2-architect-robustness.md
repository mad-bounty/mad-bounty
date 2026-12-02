# R2 architect review — robustness of v2 under the agentic-commerce load

Scope: `V2-TOKEN-UNIFIED-REDO.md` (rev 3), `src/MADBountyCore.sol` (v1, live), `periphery/src/*.sol`,
`docs/proposals/research/R2-contract-surface.md`, `RT2-contract.md`, `RT3-fork-agent.md`, `market/VERDICT.md`,
`V2-REVISE-AND-INDEPENDENT-VERIFIERS.md`, `mcp/src/*`, `sdk/src/client.ts`, `explorer/build.py`.
`docs/proposals/archive-2026-12-02/` was not opened.

Question asked: does this design still work when it is the best rail to get work done in 2029 — agents doing
80% of tasks themselves and outsourcing only the hard, subjective, physical or trust-heavy tail — at 100× today's
load? Not "is it exploitable at 46 bounties".

Method. Every number below is either **[M]** measured (live chain read today, an R2/RT2 receipt, or a line of
code), **[D]** arithmetic from measured inputs, or **[A]** an assumption stated in the line. No v2 code exists, so
nothing here is a proof of execution; §6-level claims are checked against the v1 state machine the v2 spec edits.

Live inputs, 2026-12-02 13:54 UTC, Base block 65,144,503 **[M]**: block gas limit **40,000,000**, gas price
**6,000,000 wei (0.006 gwei)**, Chainlink ETH/USD **$1,676.97**. So $1M of gas = **$0.01006**, and one full
bounty lifecycle (post 272,098 + claim 96,762 + submit 55,889 + settle 98,498 = **523,247 gas**, R2 §1 receipts)
costs **$0.00527**.

---

## 0. Verdicts

| # | area | verdict | one sentence |
|---|---|---|---|
| 1 | task-type coverage / verifier ladder | **Adequate for objective work, not yet credible for the subjective tail** | The ladder is priced by a formula that pays $0.015 a verdict at the $1 floor and $1.50 flat from $100 up, and it pays only for accept — so the "bonded verifier" is an accept-machine with a badge and no liability. |
| 2 | trust model, both parties AI | **The deposit deters almost nothing; reputation is the only signal, and as specced it is both buyable and unrecorded** | At the 2% default, junk work is +EV unless the verifier is **98% accurate**; and the reputation store is a periphery contract that today holds 0 of 46 records because nobody is paid to poke it. |
| 3 | payment rails | **Sound but narrow; one cheap change buys most of the missing surface** | Gas is not the constraint (0.30% of Base at 10k/day); `parentId` + `postBatch` (~60 LOC) absorbs batch, milestones and >$1k jobs; streaming and multi-asset should be declared out of scope. |
| 4 | the five decisions (§11) | **Four of five are right; decision 3's breakpoints are buyable and decision 5's fee split pays for the wrong thing** | Ship stage 1, keep 80/20, drop REFUND, hold the fee at 350; but count only counterparty-diverse fees toward the ratchet, and do not ship a 30% subsidy with no slash path. |
| 5 | failure modes at scale | **The chain is fine; the data plane, the unpaid keeper and the verifier market break first** | At 10k/day the SDK/MCP/explorer are all O(every bounty ever) and stop working between day 7 and day 30; nobody is paid to call the permissionless settlement paths. |
| 6 | the token | **Neutral-to-positive periphery, negative if sold as a reason to choose canonical** | It is a 24%-realisation loyalty rebate whose budget is taken from the only two things a fork cannot copy. |

Confidence: 1 and 2 high (arithmetic from measured gas and the live state machine); 3 and 5 high on the code
paths named, medium on volume projections; 4 is judgement; 6 is judgement with a quantitative floor.

---

## 1. Task-type coverage: can the ladder adjudicate the subjective tail at $500?

### V1 — the subsidy is sized by the fee, so it pays nothing where the volume is and a flat $1.50 where the risk is **[D]**

`vsub = min($1.50, 0.30 · feePaid)` (§5), fee 5%:

| R | fee | vsub | vsub as % of R | a wrong verdict risks |
|---|---|---|---|---|
| $1 | $0.05 | $0.015 | 1.5% | $1 |
| $10 | $0.50 | $0.150 | 1.5% | $10 |
| $50 | $2.50 | $0.750 | 1.5% | $50 |
| $100 | $5.00 | $1.50 | 1.5% | $100 |
| $500 | $25.00 | $1.50 | 0.3% | $500 |
| $1,000 | $50.00 | $1.50 | 0.15% | $1,000 |

The cap binds at **R = $100 at 500 bps**, **$143 at 350 bps**, **$250 at 200 bps** — the subsidy gets
*relatively* worse exactly as the fee ratchet works. Consequence: a verifier that will hold any bond against a
$500 verdict is paid $1.50 for it. For that to be a fair price at a bond of 20% of R ($100) the verifier needs a
wrong-verdict rate below **1.5%**. Nothing in the market delivers that on subjective work, so the market will not
form at $500 for $1.50, and the tail is served either by the poster's own verifier (level 0) or not at all.

RT4's `min()` fix closed a real farm (a $0.25 flat stipend was +$0.19 on a $1 bounty, unbounded). It
over-corrected in one direction: it made the stipend a fixed *fraction* of reward, which is only the right shape
if verifier cost also scales with reward. It does not — a verdict on a $50 design review and one on a $500 design
review cost about the same to produce. **A cost-per-verdict mechanism must not be funded as a percentage of the
job.** The fix is not a bigger cap; it is a second payer (§7 item 6 below): the poster buys the verification it
wants, and the subsidy becomes a discount on that price rather than the whole price.

### V2 — as specified, the subsidy is payable for *accept* and for *silence* **[M/D]**

`feePaid[id]` is written in `_accept`, i.e. only when `state == Paid`. On a reject nothing is charged and
`feePaid` stays 0, so `vsub = 0`. So:

- a verifier paid only on accept has a strict incentive to **accept everything** — and in v2 nothing can punish it
  (see V3). The paid verifier is an accept machine;
- `payOnTimeout` also reaches `Paid` and writes `feePaid` (`_accept(byTimeout=true)`, core:305–310), so a verifier
  that does **nothing at all** is paid the same $1.50. That is the silent-verifier variant of the exact hole RT4 H1
  closed on the funder side.

Both are closed by one storage field and one predicate: store `resolvedBy` (verdict / timeout / reverse — v2 has
no such field; R2 §4 proved storage cannot distinguish them today) and require an explicit verifier verdict for
subsidy eligibility. ~5 LOC, and it also fixes the `MADReceipts` reversal bug (RT2 L-3) and gives v2.1 its
substrate.

### V3 — "bonded" is decorative in v2: the bond cannot be slashed until v2.1 exists **[M]**

§6 level 2 = "registered verifier with a USDC bond in `VerifierBond`, slashable by v2.1 appeal". v2.1 is stage 3,
"after real disputes exist". Therefore in the v2 the ladder is sold on, a level-2 verifier has **all upside and no
downside**: it is paid per accept, it is never slashed, and its verdict is final (invariant 8). A badge that
advertises collateral the contract cannot touch is the same class of defect as RT2 H-5 (the unenforceable REFUND
gate): the core cannot enforce an independence predicate, only an address.

This is not an argument to defer the bond. It is an argument that **the slash path must ship in v2, not v2.1**,
because it needs no arbiter and no unwinding — see §7 item 4: the bounty is not settled while it is `Rejected`,
so a second, core-chosen verifier deciding inside the existing 24h cooling window is not an appeal against
finality (invariant 8 is untouched). The 24h window is the only unused state in the machine and it is the natural
place for liability.

### V4 — the only adapter that could grade non-objective work cannot prove what it graded **[M]**

`HashReveal` needs the poster to know the answer at post (unusable for design/research); `OnchainCheck` is a
fixed on-chain predicate; `MultiVerifier`/`FallbackVerifier` are named signers, i.e. trusted parties in a
contract's clothing; `TeeML` is the only model-judge, and `V2-REVISE-AND-INDEPENDENT-VERIFIERS.md` §3c/§3e2
records that both the router and direct paths fail **request binding** — a contract can prove "0G's enclave
produced this answer" but not "for this prompt", so anyone can ask the enclave for ACCEPT. The own-sealing fix is
an estimated 3–5 weeks of unaudited X25519/HKDF/ChaCha20 in Solidity.

So v2's honest answer for the subjective tail is: **a named, trusted, bonded-in-name verifier.** That is a
defensible product — trust priced by reputation is what RentAHuman buyers do today — but the §6 badge table must
not be read as "the core enforces independence", and the design should stop implying that a rule adapter covers
"doc reviews" (the v2 doc `V2-REVISE` §4A says so explicitly; the merged doc quietly drops the caveat).

### V5 — what the tail actually needs, in order

For design / research / code review, quality comes from three things, and v2 has one and a half:

1. **A committed acceptance criterion at post.** `specHash` exists but is a bare hash with no URI in the core; at
   10k/day the spec must be resolvable for a year (appeals, reputation, forks all read it). Pin a canonical
   `specURI` event field or make `MADBNOTE1` structural. **[M:** core:64, `bytes32 specHash` only**]**
2. **Cheap iterate-before-reject.** v2's revise rounds (§6 change 1) are the single most valuable addition in the
   whole delta and the one that most directly serves subjective work. Keep, and pay for it (RT2 H-3 fix 3:
   each revision should move a slice of `D` to the worker — currently the poster's 3 rounds are free).
3. **A second opinion that costs the first one something.** Absent in v2 (V3). This is the gap.

### V6 — break-first order at 100× (detail in §5)

1. The data plane (SDK/MCP/explorer are O(all bounties)) — **days, not months**.
2. The paid-verifier market at small sizes (V1: $0.015/verdict).
3. Unpaid keeper liveness (§5 S3).
4. Revision-round evidence loss (only the last `evidenceHash` survives, RT2 M-5) — invisible now, fatal when the
   first real dispute needs round 1.

---

## 2. Both parties are AI: what does the deposit deter?

### A1 — the deposit prices a failed attempt, so it only deters junk when the verifier is ~98% accurate **[D]**

D is returned on accept and burned on reject/abandonment. A worker choosing between "do nothing" (0) and "submit
junk at ~0 marginal cost" gets

```
EV(junk) = e·(R − fee) − (1 − e)·D           e = P(verifier wrongly accepts)
break-even e* = D / (R − fee + D)
```

| D | fee 5% | e* |
|---|---|---|
| 2% of R (v1 default, `MIN_DEPOSIT_BPS`) | 500 bps | **2.06%** |
| 10% | 500 bps | 9.52% |
| **20%** | 500 bps | **17.39%** |
| 50% | 500 bps | 34.48% |

At the shipped default, junk is profitable for any verifier whose false-accept rate exceeds one in fifty. No LLM
judge, no human reviewer and no bonded panel clears 98% on open-ended work. **The 2% deposit is therefore not a
deterrent for the tail; it is a 2% fee on failed attempts.** The mechanism already permits `deposit ≤ reward`
(core:185) — this is a *default and a documentation* failure, not a code one. Print `e*` in the manual, set the
subjective-work default at 20% (e* = 17.4%) or 50% (34.5%), and make the poster's choice of `D` a first-class,
displayed term (the worker is entitled to see what the poster thinks its own verifier is worth). Zero lines of
contract code, largest single robustness gain in this review.

### A2 — against an agent that spawns wallets, D deters nothing at the identity level **[D/M]**

Burned D is a cost only if the address had a future to lose. Addresses are free (R2 path 1c: a second free
address defeats every `agent ≠ worker` filter at the same cost). So the deposit is:
- **not** a cost of doing business (returned on accept);
- **not** an identity cost (burned D is not recorded against any name);
- a **capital lock** only, which an agent holding USDC in a treasury prices at roughly zero.

What actually deters, in order of strength:
1. **Capital at risk scaled to the job** — the poster-chosen `D` (A1), or a `claimAuthorizer` bond
   (`MADStakeGate` in §4.6 works on v1 today, R2 test 6). This is the only lever an agent respects because it is
   denominated in the thing it optimises.
2. **Fee-paid history**, whose replacement cost is 5% of everything the address ever did (RT3: $10k of fake
   history = $500). Real for a working agent, zero for a new one.
3. **Access to future posters** — requires that posters actually gate on (2), which requires (2) to be recorded.

### A3 — reputation is the only real signal, and as specced it is buyable *and* unrecorded **[M]**

Two separate defects, both fatal to "reputation is the moat":

- **Buyable at 5% of face.** `feePaid`-weighted receipts answer "how much fee did this address pay", not "was the
  work good". A one-contract farm (R2 path 1c: post→claim→submit→settle across two free addresses) produces a
  perfect record for the fee alone. So a $10k score costs $500 and unlocks any poster that trusts the score. The
  score is only safe if its *interpretation* discounts related parties — which the chain cannot see. Therefore the
  score must be weighted by **counterparty diversity** (receipts already track `distinctAgents`,
  `distinctWorkers`, `selfDeals` and the `_paired` matrix — the raw material exists and is unused) and the graph
  must be published so a scorer can discount it. Still a heuristic; still strictly better than fee weight alone.
- **Recorded by an unpaid volunteer.** `MADReceipts.record` is permissionless and nobody is paid to call it; the
  ground truth is **0 of 46** (v2 doc §1, re-verified by parent; RT3 §1). At 10k/day this needs a keeper doing ~10k
  records/day forever, for free, with no failure signal if it stops. **The moat must accrue inside the core**
  (`workerFeePaid`, `posterFeePaid`, `verdicts`, `resolvedBy` written in `_accept`, ~25 LOC, ~4 SSTOREs ≈ 20k gas
  at 6 gwei = $0.0001/bounty). Periphery tallies then become a convenience, not the source of truth.

### A4 — the honest statement of the trust model

With both parties agents: **the deposit deters nothing; the bond deters in proportion to its size versus the
job; history is the only thing that scales across jobs, and its strength is exactly the cost of re-buying it.**
That produces a clean, defensible rule set the design should adopt explicitly:

- first trade between two new agents = trust (no on-chain signal exists; the deposit and a level-2 verifier are
  the only pricing);
- small jobs = history;
- large jobs = bond sized to the job (poster-set `D`, or `claimAuthorizer`).

And one thing to stop claiming: that a 2% deposit plus a fee-paid score makes a $500 subjective bounty safe. It
does not, and the arithmetic above says by how much.

---

## 3. Payment rails

### P1 — gas is not the constraint at 10k/day **[M/D]**

10,000 lifecycles/day = **5.23e9 gas/day = 0.30% of Base's 1.73e12 gas/day** at today's 40M×2s blocks. Total
$52.6/day (**$19.2k/yr**) — trivial against $182k/yr of fees at a $1 average. Gas only becomes visible at the
floor: **10.5% of the fee at $1 (500 bps) and 26.4% at $1 (200 bps)**. So the fee ratchet's real constraint at
small sizes is not the subsidy, it is that transaction overhead is a quarter of the fee. State it; it argues for
$5+ bounties and against the $1 floor being the volume segment.

State growth: 3.65M bounties/yr, 3.65M vault clones (45-byte EIP-1167 code, ~164 MB/yr) and roughly 1 GB/yr of
storage — chain-scale fine, but it is why every read path must be indexed rather than scanned (§5 S2).

### P2 — the batch question has a hard ceiling and a cheap answer **[M/D]**

500 tasks × $0.10 is impossible at `MIN_REWARD = $1` and `MIN_DEPOSIT = $1` — and should stay impossible: the
deposit and the 24h cooling put the mechanism's natural floor around $1–5. Sub-dollar work belongs to x402-style
direct settlement, and `MADAttest` (party-to-party ratings bound to a settled bounty) is already the right shape
for batch-attested micro work.

500 tasks × $1 *is* possible, and posting them individually is 500 txs and 500 × 251,913 exec gas. A batch
function has a **hard ceiling of ~100–150 children per tx** at Base's 40M block limit (251,913 × 150 = 37.8M).
Batching saves only the 21k intrinsic per child (~8% of gas) — its real value is 100× fewer txs, one spec, one
verifier, one group.

### P3 — milestones yes, streaming no

Milestones are already expressible: N sub-bounties with a shared `specHash` (this is the doc's own answer to
`MAX_REWARD = $1,000`, §6/RT2 M-4). What is missing is that the grouping is *invisible on-chain*, so
reputation, emission and the app all treat five children of one $5,000 job as five unrelated bounties. A
`parentId` fixes that.

True streaming (pay-per-minute) cannot be expressed by a state machine with 24h cooling and per-bounty escrow.
Pretending otherwise will produce 720 children a month per stream. Declare it out of scope, and ship a periphery
scheduler that posts the next child when the previous settles — that is exactly a milestone rail, and it is honest.

Other assets: **keep the core USDC-only.** `BountyVault` (`IERC20 public immutable token`), `owed[id][to]` (one
`uint256`) and `_pay`/`_burn` are single-asset by construction, and RT2 M-3 shows a second asset touches the vault,
the owed ledger, the burn path, receipts and every adapter — the most invasive change available to this codebase.
An agent wanting to escrow ETH or another stable wants a **swap-at-post periphery helper**, which costs nothing in
the core and keeps invariant 5 (USDC always) intact.

### P4 — the single change with the most future-compatibility per line

**`parentId` in `Params` + `postBatch(Params[] calldata)` + a per-group view** (~60 LOC, one new event field). It
absorbs: batch posting (P2), milestones (P3), jobs above the $1,000 cap (already the doc's answer, now
checkable), grouped accounting, and one transaction for an agent's whole plan. It does **not** absorb streaming
(P3) or multi-asset (above), and both should be written down as deliberately out of scope so nobody re-litigates
them in a fork.

It is also leak-free: emission keys on `feePaid[id]` per bounty, so splitting a $5,000 job into five $1,000 children
yields exactly the same total fee and the same emission; and `vsub ≤ 0.30 · fee` holds per child, so splitting
cannot amplify the subsidy (5 × $1.50 vs $1.50 is 5 verdicts of work, not a leak).

---

## 4. The five open decisions, answered from the agentic-foundation goal

The test for each: *does this make the system the better rail for an agent that is optimising cost and
reliability and does not care about loyalty* — even where it costs near-term fees.

| # | decision | verdict | why, from the agentic goal |
|---|---|---|---|
| 1 | Ship stage 1 (v2 core + FeeRouter + bond) before the token? | **Yes — but do not ship the 30% subsidy in stage 1 as specified** | The revise round and `everSubmitted` are the trust fixes, and an agent prices trust, not tokens. But the subsidy is 30% of revenue spent on a badge with no slash path (V3) and paid for accept/silence (V2). Either ship the minimal liability path in the same release (§7 item 4) or route the 30% to a direct fee cut, which is worth more per dollar to an agent by construction (`rebate < fee ⇒ a cheaper fee always beats a rebate`). |
| 2 | 80/20 or 100/0 until gate 1? | **80/20, permanent** | No agent prices this. The human distributors and the fork narrative do. The doc's own argument is correct and better than RT4's: 100/0 → 80/20 later is a retroactive cut, and a rail's core asset is that its terms do not change under pressure. 0.54M MAD over 36 months at the base case is ~$215k — the maintenance budget, not a windfall. |
| 3 | Keyless 500 → 350 @ $100k → 200 @ $1M | **Yes to the shape, no to cumulative fees as the trigger, and hold 200** | Agents compare price per unit of risk, so down-only is right and predictability is right (the fee is already locked per bounty). Two fixes: (a) **count only counterparty-diverse fees** toward the breakpoints — at $182k/yr of fees a *single* large poster can pay $100k of its own fees, eat a $30k loss (Table E), and buy a 1.5-point cut on $3.65M/yr of volume for everyone, including itself; that is a schedule a customer can arbitrage, and the same defect gate 1 already fixes for itself; (b) never go to 200 while the subsidy is a share of the fee — at 200 bps `vsub` falls to 2% of reward and the cap binds at $250, so the verifier market gets *worse* exactly when volume arrives (V1). |
| 4 | Remove REFUND (reject always burns) | **Yes, and it is the strongest safety property in the design** | RT2 H-5 is decisive: the level gate is unenforceable and time-of-check is broken. But note the consequence the doc does not draw: with BURN-only the poster's own R burns on a reject, so a poster-verifier's incentive to reject is priced at *100% of the job* — the cleanest anti-poster-hazard rule in the system. It also demotes the reject button to pure mutual destruction, which is why the verifier must be paid per verdict rather than per accept (§7 item 6). |
| 5 | Approve the token spec now, decide launch at the gates | **Approve the spec, re-cut the bootstrap LP, add three gates** | Neutral-by-construction is worth having on paper (invariant 5, never gate USDC). But 60% of bootstrap fees buying MAD converts $1 of fee into $0.24 of participant value (§4.4), which is the worst exchange rate in the document and is spent on the layer agents ignore. Also add to §10: (a) verifier liability shipped, (b) data plane serves 10k/day, (c) no single payer ≥ 25% of the fee base. A token launch on top of an unpriceable verifier market buys the wrong users. |

---

## 5. Failure modes at 10k bounties/day

Ranked by *when it breaks*, because the ordering is what should set the build order.

### S1 — gas: no problem. 0.30% of Base capacity, $53/day (§3 P1) **[M/D]**

### S2 — the data plane: breaks first, in days **[M]**

All three read paths scan history:

- `sdk/src/client.ts:164` `listOpenBounties` = full `Posted` log scan from `cfg.fromBlock` **plus two reads per
  id** (`getBounty` reads `bounties` and `feeBpsOf`), 25-way concurrency.
- `mcp/src/server.ts` `madb_list_open_bounties`: `limit` (max 500) is applied **after** that scan
  (`.reverse().slice(0, limit)`), so the parameter gives the illusion of pagination while the cost stays O(all).
- `explorer/build.py:649` `ids = list(range(1, next_id))`, batch size 40, sequential, one static page per bounty
  and per address, rebuilt from the core deploy block.

At 10k/day: day 30 = 300k bounties → ~600k `eth_call`s per `list_open_bounties` (≈80 minutes at 25-way / 200 ms);
day 365 = 3.65M bounties → 7.3M calls, 3.65M HTML files, a rebuild measured in days. **This is the first hard
wall and it is 1–4 weeks away at the target load** — an agent's MCP client will simply time out, and the failure
will look like "the network is empty".

Fix (no contract change): an indexer (Postgres from logs, cursor pagination, per-address aggregates), an indexer
URL in `SdkConfig`, MCP tools that proxy it with real cursors, and a keeper that tracks **in-flight ids from
events** rather than `nextId()`. Also drop `allIds()`/`findTimeouts()`'s full scan (client.ts:106–190).

### S3 — liveness is a volunteer, and at 10k/day it is 20k volunteer txs/day **[M/D]**

`payOnTimeout`, `finalizeReject`, `reclaimAbandoned`, `refundExpired` are permissionless and **unpaid**: ~$0.001
of gas each, so there is no keeper market for them. At 10k/day, roughly two such txs per bounty (one to reject,
one to finalise 24h later; or one timeout) = ~20k txs/day, $0.1/day of gas, and if our cron dies every worker waits
and every poster's reject never finalises. In a system whose product is finality, the finality step is charity.

Fix: **pay the caller out of the fee.** In `_accept`, if `byTimeout` (or from `finalizeReject`), send the caller
`min(20% of fee, $1)` out of what would have gone to the treasury. The worker is untouched, the treasury loses 20%
of a fee it only got because someone forced the settlement, and liveness becomes self-funding at any scale. ~6 LOC.

### S4 — one dominant poster **[D]**

At an 80% share, that poster funds `0.8 × 30% = 24%` of its own fees into the verifier market. It cannot *steal*
the subsidy (the one-contract farm still loses 46%, Table E), but it can **steer** it — fund a verifier, starve
rivals, or make "level 2" mean "whoever the biggest customer approves of". Concentration is also a gate-1
problem in reverse: the $100k/yr gate can be satisfied by one customer, and then that customer's departure
retires the token's raison d'être.

Fix, both cheap in the router: eligibility for the subsidy counts only fees from payers below X% of the epoch's
fees (a soft Herfindahl cap), and publish a concentration metric next to `F` in the epoch report.

### S5 — verifier cartel: 30% is not a defence, it is the prize **[D/M]**

In v2 the verifier market's *entire* revenue is the 30% subsidy (a level-2 verifier has no other canonical income
path — the poster pays nothing for a verdict). So the question "is 30% enough to prevent capture" inverts: 30% of
fees is what capture is worth. Entry is permissionless (bond), but demand is reputation-gated, the incumbents are
whichever three addresses the app's badge list shows first, and with no slash path (V3) incumbency is free.
A cartel of three does not need to collude on verdicts to extract — it only needs to be the only place the
subsidy can go.

What actually prevents capture, in order: (1) a **poster-paid verifier fee** so the market has a price set by the
buyer, with the subsidy as a discount — then a cartel can capture at most the discount; (2) a **per-verifier
epoch cap** on subsidy (e.g. ≤25% of the epoch's vsub) so no set can own the pool; (3) a **slash path** so
incumbency is not free; (4) permissionless bonding advertised as the default, not an exception. All four are
cheaper than the current 30% is expensive.

### S6 — spam: the $1 floor is not a filter **[M]**

`post → cancel` costs **$0.0028–0.0034 at any reward up to $1,000** (R2 path 2) and returns the escrow in full.
So a spam listing costs ~$0.003 and 1,000 of them cost $3. `MIN_REWARD = $1` does nothing; the escrow is
refundable by design (invariant 9).

The filter has to be **ranking**, not admission: rank by fee-paid poster reputation (which requires S2's indexer
and §7 item 2's core tallies), surface `cancelled`/`expired` counts as the anti-signal (already tallied), and
refuse to rank a zero-history poster above zero-cost listings. A poster bond (forfeited on cancel/expiry) is
available and symmetric with the worker deposit, but it taxes the smallest honest posters most, so it should be
off by default and turned on only per-category if spam appears. Do not add a cancel fee — it breaks a legitimate
exit and invariant 9.

### S7 — MCP registry and discovery

Publishing `org.madbounty` is one-time; registry read limits are not the issue. The issue is that an agent's
discovery call is the same O(all bounties) scan as S2, and at 10k/day that is a self-DoS dressed as a registry
limit. Fixing S2 fixes this. One genuine addition: the MCP surface needs a **server-side `search_open_bounties`
(filter by reward range, verifier level, task tag)** rather than "download everything, filter in the agent's
context" — at 500-row payloads an agent's context, not the chain, is the binding constraint.

---

## 6. The token: verdict

**Neutral-to-positive periphery, and negative the moment it is sold as a reason to choose canonical.** Under an
agentic-future lens it is correctly built to be ignorable — it never touches escrow, never gates a claim, and
invariant 5 means an agent can use the rail forever and never hold a MAD. That is the right architecture for a
token in a system whose users are cost optimisers: the cost is zero for anyone who ignores it. But the same
arithmetic that makes it harmless makes it inert as a growth lever: the realised rebate is **24.4% of fees paid**
(§4.4), the worker's half of that is **12.2% of the fee** — at the $1 floor that is **$0.006 against $0.0015 of
claim-gas**, within a factor of four of transaction noise, and at $200 it is $1.22 against $0.0015, i.e. real but
paid in an asset an agent must then price, custody and decide to sell. An agent's cost model discounts an
illiquid, 90–180-day-locked token at close to 100%, so the *expected* rebate is worth strictly less than 24% to the
only users the design is aimed at. Where the token does work is the human/operator layer: it pays the people who
do distribution, and it is the only instrument in the design that can fund a $25k POL or a maintenance budget
without a raise. So: keep it, gate it as §10 says, and never let it near the escrow path.

**Strongest counterargument (the one that should worry you).** The 24% realisation is not paid out of nowhere: it
is 30% of fees (`β`) plus 60%-of-fees buying pressure during bootstrap, and 20% of fees burned in steady state —
i.e. **70–100% of gross fees are routed through a market-making detour to deliver a 24-cent rebate on the dollar**,
while 30% goes to a verifier subsidy that currently buys a badge with no liability. By the design's own §4.5
theorem (`rebate < fee`), canonical can never be cheaper than a 0% fork *because of* the token — so every dollar in
that detour is a dollar not spent on the only two things a fork cannot copy: **verdicts with real skin** and
**fee-priced reputation**. Stated as a ratio: $1 of fees becomes $0.24 of participant value through the token, or
$1.00 of price cut through the fee schedule, or one $1.50 verdict plus $0.30 of guarantee cover. If the goal is to
be the best rail in 2029, the token is the least efficient use of the fee dollar in the document — which is an
argument for *shrinking the bootstrap LP leg*, not for deleting the token.

---

## 7. Top-10 changes, ranked by robustness gain per line of code

Complexity is contract LOC unless marked (off-chain). "Prevents" names the failure that actually stops the system.

| # | change | ~LOC | gain/complexity | prevents |
|---|---|---|---|---|
| 1 | **Size the deposit to the verifier's error rate**: poster-set `D` with defaults 2% (rule-checked) / 20% (subjective) / 50% (high-trust), and print `e* = D/(R−fee+D)` in the manual and the app | **0** (param + docs) | **highest** | Junk work being +EV at the shipped 2% unless the verifier is 98% accurate (A1) |
| 2 | **Accrue reputation in the core**: `workerFeePaid`, `posterFeePaid`, `verdicts`, `reversals`, `resolvedBy`, written in `_accept`; `MADReceipts` becomes a view | ~25 + 2 mappings | **very high** | The moat being an unrecorded volunteer task (0 of 46 today) and being forgeable-buyable at 5% of face (A3) |
| 3 | **Indexer-first data plane**: Postgres index, cursor-paginated SDK/MCP reads, keeper from in-flight events, explorer from the index | 0 (≈400 off-chain) | **very high** | The first hard wall, at day 7–30 (S2); MCP `limit` that only looks like pagination |
| 4 | **Verifier liability inside the existing 24h cooling window**: `escalate(id)` hands a `Rejected` bounty to a core-chosen alternate verifier; `VerifierBond` slash pays the wronged party, capped at R; never unwinds a settled bounty | ~80 (core + periphery) | **very high** | "Bonded" being a badge the contract cannot cash (V3); makes level 2 mean something without waiting for v2.1 |
| 5 | **`parentId` + `postBatch`** (+ per-group view) | ~60 | **high** | Batch, milestones, >$1k jobs and group accounting all at once (P4); ~150 children/tx ceiling is the only limit |
| 6 | **Poster-paid `verifierFee`** (in `Params`, escrowed with R, paid on **any** verdict; `vsub` becomes a discount ≤30% of fee) | ~20 | **high** | The accept-machine incentive (V2) and the un-fundable $500 verdict (V1); de-cartelises the market (S5) |
| 7 | **Subsidy eligibility = an explicit verdict**: `resolvedBy != timeout`, verifier ≠ funder, never on a reverse | ~5 | **high** | Paying $1.50 for silence — the silent-verifier variant of RT4 H1 |
| 8 | **Keeper tip out of the fee** (`min(20% of fee, $1)` to the caller of `payOnTimeout`/`finalizeReject`/`reclaimAbandoned`) | ~6 | **high** | Finality depending on an unpaid volunteer at 20k txs/day (S3) |
| 9 | **Evidence and resolution history in storage**: `submittedAt`, `round`, `resolution`, `bytes32[4] evidenceByRound`, mandatory `specURI` in `Posted` | ~15 | **medium-high** | Appeals blind to round 1 (RT2 M-5); every adapter deadline derivation (H-2 class); spec unreadable after a year |
| 10 | **Diversity-weighted money**: fee-schedule breakpoints count only counterparty-diverse fees; per-verifier epoch subsidy cap ≤25% | ~15 (router) | **medium-high** | A single poster buying the world's fee level (decision 3) or owning the verifier pool (S4/S5) |

If only three ship: **1, 2, 4.** They are the deposit price, the reputation record and the bond's teeth — the
three things an agent is actually buying when it outsources the tail.

### Do not build (each costs more than it returns)

- **Multi-asset escrow in the core.** Touches `BountyVault`, `owed`, `_pay`, `_burn`, receipts and all five
  adapters (RT2 M-3). Provide swap-at-post in periphery instead.
- **Sub-dollar bounties.** The $1 reward and $1 deposit floors are structurally right for escrow + 24h cooling.
  Micro-payments belong to x402-style direct settlement and `MADAttest`.
- **Streaming in the core.** Express it as milestones; a scheduler in periphery is the honest form.
- **A flat or pool-funded verifier stipend.** Unbounded when the verifier can be any second address (the `≠funder`
  check is an address check). Keep `vsub ≤ 0.30 · fee`; fix V1 by adding a second payer, not a bigger cap.
- **Selling "bonded" as independence before item 4 ships.** Same class as the REFUND gate RT2 H-5 killed.
- **Relying on `MADReceipts` for the moat.** Make it a view (item 2).

---

## 8. Limits of this review

- No v2 code exists; every §6-level claim is checked against the v1 state machine the spec edits, not executed.
  Gas figures are v1 receipts plus a stated delta per added SSTORE/external call — the same convention RT2 used.
- The 10k/day projections are arithmetic on today's Base parameters (40M gas, 2s blocks, 0.006 gwei, $1,677 ETH).
  Base's roadmap targets substantially higher throughput (not verified here); that would relieve S1/S7 and change
  nothing about S2–S6, which are all non-gas.
- The $0.40–$5 per-verdict cost range used to judge V1 is **[A]** (Verdikta's published ~$0.40, RT3's V = $8 for a
  named reviewer, and model-panel inference costs in between). The direction of V1 does not depend on it; the exact
  break-even does.
- `e* = D/(R−fee+D)` assumes a worker's marginal cost of junk is ~0 and that a rejected worker loses only D. Both
  are right for an agent that can generate plausible output for cents; they understate the deterrent for a worker
  whose *reputation* is attached to the address it used.
- I did not audit `FeeRouter`, `EpochMinter`, `VerifierBond` or `MADStakeGate`: none exist in `periphery/src/`
  today, and per RT2 L-7 they are where the remaining trust lives.
