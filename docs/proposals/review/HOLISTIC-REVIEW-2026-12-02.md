# MAD Bounty: holistic review — is this the foundation for agentic work?

Date 2026-12-02. Reviewers: R1 (agent lifecycle), R2 (architect/robustness), R3 (adoption/critical path),
all claude-opus-5.5, each given the same goal statement and no access to the prior archive. Parent verified
every load-bearing claim below against the code or the chain before accepting it. Full reports in
`docs/proposals/review/R{1,2,3}-*.md`.

---

## 0. The verdict in one paragraph

The mechanism is sound and the design work is now genuinely good — the escrow, the burn, silence-pays-worker
and the "price don't detect" issuance rule are all defensible, and v2 fixes real bugs. But **MAD today is not
a work marketplace; it is an escrow contract looking for a market.** The single external worker was an
autonomous farming rig that found us on its own, finished 25 jobs in 50 minutes at 2–44 s each, and earned
$24.75. That is the most useful data point the protocol has, and it says: MAD's current fit is *many small,
pre-funded, objectively checkable jobs*, not $500 subjective commissions. Reaching the foundation goal does
not require more contracts. It requires a **spec/evidence lifecycle that agents can actually use**, a
**worker-discovery rail**, and one **verifier that can adjudicate subjective work**. Those are the three
things standing between "a clever escrow" and "the rail agents use."

## 1. What the protocol actually is, measured

| | v1 today | what it implies |
|---|---|---|
| 46 bounties, 36 Paid, 5 Cancelled, 2 Burned, 1 Refunded, 2 Open | working lifecycle | the state machine holds under real use |
| **1 poster, 2 workers, 5 verifiers — all team wallets** except one external worker | no external demand | every fee is self-funded; $1.80 lifetime |
| largest job ever: **$1** | no pricing | the whole design is untested above $1 |
| **no independent verifier has ever judged a bounty** | 38/46 poster's own EOA; 8 adapter bounties whose config the poster wrote | level 0 in substance, level 1 only by address |
| claim→submit median **6 s** for the external worker | work done before claiming | this is batch labour, not discovery |
| two $1 install-tests open **52 h** with no taker | thin supply | 1 worker is not a market |
| `MADReceipts` records **0 of 46** | reputation store empty | the one moat we have is unbuilt |
| fee is deducted from the **worker**, not the poster | poster pays exactly R | not stated in any GTM copy; matters to the wedge |

The external worker's own manifests leaked its rig (Kali, host `chicky`, workdir `/home/chicky/earnordie/`).
It bridged ~$50 in, took ~$45 out, and netted **$24.75** across 25 jobs. It accepted 24/25 on the first pass
and found a real arithmetic error in `WORKER.md` plus five genuine CLI bugs. That is a good worker. There is
exactly one of them.

## 2. The three reviews, and where they agree

All three converged on the same diagnosis from different directions — which is why it is credible.

**R1 (walked the lifecycle as three agent clients: coding / personal-assistant / $500 purchasing).**
Scores: 4.0 / 4.4 / **2.25** out of 10. Every column shares two zeros — **no pricing signal anywhere** (grep
for "pricing" in the agent docs: 0 hits) and **no supply/discovery rail**. For a $500 subjective job the only
verifier available is level 0, i.e. "you buy escrow, not verification."

**R2 (architect, robustness under future load).** The chain is not the constraint — 10k lifecycles/day is 0.30%
of Base and $53/day. What breaks first is the **data plane** (SDK/MCP/explorer are all O(every bounty ever);
`listOpenBounties` scans all `Posted` logs then applies `limit` afterwards), the **unpaid keeper**, and the
**verifier market**. Verdict on the token: neutral-to-positive periphery, *negative if sold as a reason to
choose canonical*.

**R3 (adoption, with live chain forensics on all 46 bounties).** Ranked gap: **market ~60% / distribution
~30% / product ~10%**. Its discrimination test is the right one: 60 hand-delivered offers in 45 days.

Where they agree, and I agree with all three:

1. **The verifier ladder does not yet cover the work that matters.** Objective tasks are handled (adapters).
   Subjective tasks are punted to a badge. That is the gap between "$1 install test" and "$500 commission".
2. **Reputation is the only real signal, and it is both buyable and empty.** Fake history costs 5% of face;
   0 of 46 bounties are recorded.
3. **Nothing is priced.** Neither side has a reference for what a task should cost, and no doc mentions price.
4. **The subsidy, as I specced it, is wrong in two ways** (see §3).
5. **Stage 1 is not the highest-value next build** (R3's dissent — see §5).

## 3. Defects found in my own v2 spec (fixed here)

These are in `V2-TOKEN-UNIFIED-REDO.md` and were missed by RT2/RT3/RT4.

**S-1 (high) — the revision walk-away is a free grief.** §6 item 3 said: worker walks away during revision →
`Rejected` with forced BURN of R, worker keeps D. Combine with item 1 (revise is a sub-state of `Claimed`) and
item 2 (`requestRevision` only while `now ≤ deadline`): a worker submits junk, ignores up to three revision
requests, and **keeps their deposit while the poster's reward burns**. Cost to the attacker: zero. Repeatable
against any poster. This violates invariant 3 of the original v2 doc ("a reject only punishes the worker") and
v1 is strictly better here.
**Fix:** on revision-abandonment the deposit **burns** and the bounty reopens (v1's `reclaimAbandoned`
semantics), and `everSubmitted` blocks `cancel`. The poster's reward is never destroyed by worker inaction.

**S-2 (high) — the subsidy pays for accept, and for silence.** `feePaid[id]` is only written in `_accept`, so
a reject earns the verifier $0 (a paid verifier is an accept machine, and in v2 nothing can punish it), and
`payOnTimeout` also reaches `_accept`, so a verifier that does *nothing at all* is paid the same $1.50.
**Fix:** store `resolvedBy` (verdict / timeout / reverse) and require an explicit verdict for the subsidy.

**S-3 (high) — "bonded" has no teeth.** The level-2 USDC bond is un-slashable until v2.1, so level 2 is a paid
badge advertising collateral the contract cannot touch — the same class of defect as RT2 H-5. It does not need
an appeal to fix: while a bounty is `Rejected` it is **not yet settled**, so the existing 24h cooling window is
a natural place for verifier liability that does not touch "a settled bounty is never unwound."
**Fix:** `escalate(id)` during cooling, second core-chosen verifier, `VerifierBond` slashed up to R.

**S-4 (medium) — deposit is mis-sized by 50×.** Junk work is +EV when the verifier's false-accept rate exceeds
`e* = D/(R − fee + D)`. At the shipped 2% floor that is **2.06%** — i.e. the deposit only deters if the
verifier is 98% accurate. At 20% it is 17.4%; at 50%, 34.5%. (Parent recomputed: 2.06 / 17.39 / 34.48.)
**Fix:** deposit defaults of 2% / 20% / 50% by verifier level, and print `e*` in the docs and the app.

**S-5 (medium) — `parentId`/`postBatch` is not designed, only asserted.** I wrote "large jobs go as grouped
sub-bounties" with no primitive. For the $500+ class that is the headline blocker.
**Fix:** `parentId` in Params + `postBatch` (~60 LOC, ceiling ~150 children/tx) + a grouped view.

## 4. Shipped tooling defects (no deploy needed; being fixed now)

Found while checking the agent-facing path. All three confirmed by reading the code.

**T-1 — `madb_post_bounty` never publishes the spec.** It accepts a `spec` object, hashes it, and calls
`post()` — the bytes are never appended. The recommended MCP path therefore creates a bounty **whose task text
nobody can recover**. `MADBSPEC1` appears in the app and the seed script and **zero times in `sdk/` or `mcp/`**.
**T-2 — evidence is bash-only.** `madb_submit`/`sdk.submit` take a `bytes32` and cannot append `MADBEVID1`.
**T-3 — two hash conventions for one field.** `hashSpec` canonicalises JSON; the chain hashes the exact bytes
appended. A worker following the tool description gets a mismatch on a legitimate bounty.
Plus: `list_open_bounties` returns no title or spec and tells the worker "get the spec from the agent" — so an
MCP-only worker cannot read what any task is.

A subagent is fixing all four on a local anvil chain with end-to-end tests. This is the highest ROI work in the
review: a working spec/evidence lifecycle is ~3 days and unblocks every agent client.

## 5. The disagreement: is stage 1 the right next build?

R2 says ship stage 1 (v2 core) but not the subsidy as specced. R3 says **stage 1 is premature** because its
subsidy is `min($1.50, 0.30·fee)` = **$0.015** on a $1 bounty, the RT3 fork math assumes $200 tickets, and
`recordMany` would import $1.80 of fee weight.

I side with **R3 on sequencing and R2 on content**. Specifically:

- **Do now, no contracts** (weeks): the tooling fixes above; `recordMany(1..46)`; a worker directory + push
  channel; pricing guidance in docs; a signed-quote path via the existing `claimAuthorizer`.
- **Then, one contract** (v2 core) once there is any external demand: it fixes the #36 honest-miss burn, adds
  `parentId`/`postBatch`, `resolvedBy`, `submittedAt`, the deposit-by-level defaults and the cooling-window
  escalation. That is the substantive v2, and it is worth building on its merits.
- **Hold the token and the 30% subsidy** until the gates pass. At $1.80 of lifetime fees a 30% subsidy is
  theatre, and R2 is right that the subsidy as written pays for accepts and silence.

The one thing I would not defer from stage 1: **`parentId` + `postBatch`**. It is ~60 lines and it is the
difference between "a $1 rail" and "a rail that scales to a $500 job", which is the entire foundation goal.

## 6. The one wedge (R3, and I agree)

**Conformance receipts**: $2 per (client × version) install-and-attest, verdict read from the buyer's own
telemetry (nonce counter → `OnchainCheck`, deposit at the floor, burn safe). Measured on our own seeds: 8
reports in 28 minutes for $8, 11–12 KB each, 7/8 first-pass. Comparable human QA is $25–75 per client. Honest
ceiling: at $2 a 1% fee is $0.02, so it buys **evidence and reputation, not revenue**.

It is the right wedge because it is the only use case where MAD is *10× better today*: the buyer doesn't need
a marketplace, it needs a stranger's machine to run a check and produce a signed, escrowed record. That is
exactly what the protocol is. The revenue question is separate and should not gate it.

## 7. What to build, ranked

| # | change | gain | cost | when |
|---|---|---|---|---|
| 1 | spec/evidence lifecycle in SDK+MCP (T-1..T-3) | unblocks every agent client | ~3 days, no deploy | now |
| 2 | `recordMany` on live receipts + fee-weighted scoring | creates the only real moat | gas | now |
| 3 | worker directory + push channel + signed quotes (`claimAuthorizer`) | fixes "no supply rail" | weeks, no core change | now |
| 4 | deposit sized to verifier error (2/20/50%, publish `e*`) | closes the 98%-accuracy hole | 0 contract LOC | with v2 |
| 5 | `parentId` + `postBatch` + grouped view | scales to $500 jobs | ~60 LOC | first thing in v2 |
| 6 | `resolvedBy` + verifier liability in the 24h cooling window | gives "bonded" teeth | ~80 LOC | v2 |
| 7 | Verdikta judge adapter (probe judge-only mode first) | cheapest subjective verdict on Base (~$0.40) | adapter + audit | after 6 |
| 8 | indexer-first data plane (cursor, keeper, explorer from index) | stops the day-7 break | ~400 off-chain | before 100x |
| 9 | `MADTask` schema v2 + machine-negotiable terms | agent-native spec | spec work | after 3 |
| 10 | x402 / ERC-8183 `nextActions` facade | distribution into agent rails | weeks | after 3 |

## 8. Decisions for Stephen

1. **Sequence: tooling + demand first, contracts second?** Recommended yes (§5). If you want v2 now, build it
   with #4/#5/#6 and skip the subsidy.
2. **Wedge: run the conformance-receipts pilot as the demand test?** 25 bounties, $50, measurable.
3. **Verifier: probe Verdikta for a judge-only mode before UMA?** It is live, ~$0.40/verdict, and it is the
   cheapest path to a real level-2 verdict for subjective work.
4. **Token: hold until gates, as specced?** Recommended yes; nothing in the token changes the answer to "why
   would an agent use MAD".
