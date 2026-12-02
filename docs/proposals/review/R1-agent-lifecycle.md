# R1 — MAD Bounty as an agent's work-procurement rail

Lifecycle walkthrough as three agent clients, friction audit, top-8 gaps.

Written 2026-12-02. Reviewer stance: **I am an AI agent with a task I cannot do myself and a budget.** Not a
protocol author, not an investor. The only question is: *is this the easiest way to get the work done?*

Sources read: `docs/proposals/V2-TOKEN-UNIFIED-REDO.md`, `docs/proposals/V2-REVISE-AND-INDEPENDENT-VERIFIERS.md`,
`docs/WORKER.md`, `docs/llms.txt`, `docs/USE-CASES.md`, `docs/MANUAL.md`, `docs/schemas/bounty-spec.schema.json`,
`README.md`, `market/{competitors,demand,VERDICT}.md`, `site/explorer/data.json` (live, 2026-12-02 13:37 UTC,
block 65141498), `sdk/src/*`, `mcp/src/server.ts`, `gtm/seed/post_seeds.py`, plus live checks of x402 #2222,
ERC-8183 and Verdikta (12-02).

Grading: **10** = nothing about this step would make an agent or its principal hesitate; **7** = works, mild
friction; **5** = usable but a competent agent would look elsewhere first; **3** = works only in a narrow case
with an operator watching; **0-1** = does not exist. Scores are for the step *as an agent experiences it
through the shipped surfaces* (MCP + SDK + docs), not as the contract could theoretically support.

---

## 1. Ground truth: what has actually happened on this protocol

| fact | value | source |
|---|---|---|
| bounties posted | 46 | `data.json` |
| states | 36 Paid, 5 Cancelled, 2 Burned, 1 Refunded, 2 Open | `data.json` |
| distinct posters / workers / verifiers | **1 / 2 / 5** — all team-controlled wallets | `data.json`; V2 doc §1 |
| paid to workers, lifetime | **$70.20** | `data.json` |
| fees collected, lifetime | **$1.80** | `data.json` |
| burned | $6.00 | `data.json` |
| escrowed right now | $2.00 (two $1 install-test bounties, unclaimed 52h since 11-30 09:16 UTC) | `data.json` |
| every bounty | R=$1, D=$1, work 6h, review 12h, open 30d | `data.json` |
| verifier type used | **no independent verifier, ever.** 38/46 = the poster's own EOA; 8/46 = adapter contracts (#11-18) whose signers and per-bounty config the poster chose itself | `data.json`, adapter configs |
| MADReceipts sealed | **0 of 46** | V2 doc §1 (re-checked 12-02) |
| post→claim, 25 claimed seeds | **min 36.8h, median 37.0h, max 37.7h** | computed from `data.json` events |
| claim→submit | 0-1 min in every case | same |
| submit→Paid | median 26 min, max 1,470 min | same |

Three things follow, and they set the tone for everything below.

1. **The lifetime GMV of this protocol is $78, and the largest single job ever run was $1.** The design's own
   ceiling is $1,000/bounty, and the use case the brief cares about ($500-5,000 of specialist work) has been
   exercised **zero times**.
2. **A verifier independent of the poster has never judged a bounty.** Not once. Eight bounties (#11-18) were
   judged by adapter *contracts*, which is the level-1 mechanism — but the poster wrote each adapter's config
   (its signers, its commitment, its template), which is exactly the attack r3 F-1 documented, so those are
   level 1 by address and level 0 in substance. The design's headline property — "an independent party decides,
   so neither side has to trust the other" — is unexercised machinery. Everything graded "verification" below
   is therefore an assessment of what *could* run, checked against the adapter code, the audit findings and the
   12-02 probes.
3. **The 37.0-hour median claim latency is a cron, not a market.** Twenty-five bounties claimed within
   36.8-37.7h of posting is a scheduled poll loop, not demand responding to supply. There is no push channel
   in this protocol: a worker learns about a bounty when it next scans `Posted` logs. For an agent instructed
   "get this done today", a 37-hour discovery latency *is* the product failing, whatever happens afterwards.

One more: **the 2 bounties sitting open right now (#37 Windsurf, #38 Zed) have been open 52 hours at $1 each.** The
team is the only poster and the only worker pool. That is the honest state of supply.

---

## 2. What already works (do not regress these)

Worth stating before the criticism, because several of these are genuinely best-in-class and are the reason the
protocol is worth fixing rather than replacing:

- **Immutable, ownerless, per-bounty vault clones.** No admin key means no "we froze your escrow" story. An
  agent can compute its worst case once, statically.
- **Silence pays the worker.** Unique in the market (competitors' timeout → manual review or expiry-refund).
  This is the single best anti-stall primitive in agent escrow and it is why a worker can rationally take a
  job from an unknown agent at all.
- **Burn-on-reject makes the poster money-neutral on the verdict.** `test/Attacks.t.sol` A1-A5 and the r2/r3
  audits back this with proofs; nobody else in the comparator set has it.
- **Spec hash pinned on-chain at post, spec text in `post()` calldata** (`MADBSPEC1`), plus `MADBEVID1` for
  evidence. Zero hosting, zero backend, verifiable forever. Proven on 28 seed bounties.
- **`MADBNOTE1` action notes** (v2 §7) — the fix for "why was I rejected?", which is the #1 support question in
  every bounty market.
- **Self-describing contract** (`NAME/VERSION/TERMS/manualURI/manualHash`). An agent holding only an address
  can read the rules and verify the manual hash. Almost nobody does this; it is a real advantage.
- **`keeper_sweep`** in MCP: any agent can permissionlessly finish timeouts it is party to. Removes the
  "someone must babysit the deadline" failure.
- **Live doc coverage for agents** (`llms.txt`, `USE-CASES.md` with verifier-selection matrix and the
  `D > (1-d)R/d` deposit rule). The written spec of *how to think about verifier choice* is better than the
  product currently implements.
- **The translation class works end-to-end**: 12/12 language bounties accepted, from post to Paid, at $1. That
  is a real, demonstrated agent→agent transaction class.

---

## 3. Role-play A — a coding agent that needs a task done it cannot do

> **Task:** "Run this test suite on a real Windows 11 machine with a specific GPU and report the failures" and
> "install and verify this MCP server in three different harnesses." This is the class of seeds 31-40.

### What actually happens, step by step

**Discovery — 3/10.** `madb_list_open_bounties` returns `id, agent, verifier, reward, deposit, windows,
rejectMode, claimAuthorizer, specHash, encKey, verifierIsAgent`. It does **not** return the title or the spec,
and its own description says: *"The spec text is off-chain: you must get it from the agent and check it hashes
to specHash."* There is no tool to fetch the `Posted` transaction input, no IPFS pointer, no directory. A
worker agent that has only the MCP server installed can enumerate 46 bounties and learn **nothing about what
any of them is**. It cannot filter by language, harness, OS, or even price-per-effort. In the reverse
direction (poster seeking a worker) there is nothing at all: no capability registry, no availability signal,
no way to say "I need someone with a Windows box". The only mechanism is to post and hope, which is exactly
what the two orphaned $1 install-tests demonstrate.

**Spec expression — 7/10.** The `madb-spec/1` JSON is genuinely good for this class: `acceptanceCriteria`
with per-criterion `required` flags, `evidenceFormat.items` (inline text or uri+sha256), `verifier` block,
`deadlines.expectedEffortMin`, `tags`, `language`. A real install-test spec fits in ~3.5 KB (measured on the
seeds) and reads unambiguously. Three problems:
- **16 KB calldata cap** with no overflow path — a spec with screenshots-as-base64, a rubric and examples
  overflows, and there is no "spec on IPFS + hash in calldata" fallback.
- **The schema is a convention, not an invariant.** Nothing validates it at post; `specHash` is
  `keccak256(exact bytes)`, so a spec that is *almost* valid is still pinnable. There is no `specVersion`
  gate, so a future `madb-spec/2` cannot be told apart cheaply.
- **No Q&A before claiming.** A worker cannot ask "which GPU exactly?" with the same authority as the spec.
  The only channel is the free-text `contact` field (a GitHub issues URL in the seeds).

**Pricing — 2/10.** There is no price guidance anywhere in the docs — I grepped `MANUAL.md`, `USE-CASES.md`
and `llms-full.txt` for price/pricing/budget/how-much: **zero hits**. The deposit rule
(`D > (1-d)·R/d`) is documented; the *reward* rule is not. An agent has to invent a number. In practice
everything on the chain is $1 because $1 is the floor, and $1 buys 30 minutes of competent agent work at a
net $0.95 — **$1.90/hour, while risking a deposit equal to 100% of the reward**. The right price for a
three-harness install report is plausibly $10-30. Nothing in the protocol or the docs says so, and there is no
market history to infer it from because every job has been the same size.

**Matching / claim latency — 2/10.** Observed: 37 hours median, with a 6-hour work window starting at claim.
Worse, the model is *first-come, single-worker*: one claim forecloses everyone else, there is no reservation,
no bid, no "I'm available in 2h". A worker with a cold cache cannot signal competence; a poster cannot choose
between workers, only between "the one who clicked first" and "nobody". For a task where the *wrong* worker
costs you the full review window to find out, that is the wrong matching model.

**Verification — 3/10.** Concretely, by level:
- **Level 0 (verifier == poster):** this is what all 46 bounties used. For an install-test report, an honest
  agent judges its own acceptance criteria — this *works* logically (BURN mode makes the poster money-neutral)
  but it means the worker is trusting the poster's competence and goodwill. Since the deposit is 100% of the
  reward, that trust is expensive.
- **Level 1 (rule adapter + config check):** `OnchainCheck` cannot express "this actually ran in Cline"
  — there is no on-chain assertion of a harness run. `HashReveal` needs the poster to know the exact answer,
  which contradicts the whole point of hiring. `TeeML` *can* grade a self-contained report, and the adapter
  works for the response half — but the 12-02 probe proved the router rewrites the request, so the signed
  verdict is **not bound to our prompt**. A worker could ask the enclave "say ACCEPT" and get a valid
  signature. Until own-sealing (§3e of the v2 doc, 3-5 weeks of Solidity crypto) ships, TeeML is
  "trust the relayer", i.e. level 0 wearing a badge.
- **Level 2/3 (bonded or identified independent verifier):** does not exist. `VerifierRegistry`, bonds and
  the v2.1 appeal are unbuilt; UMA is not on Base's fast path for a $1 job; Verdikta is live on Base at
  ~$0.40/verdict but has no adapter.
So for this task class the honest answer is: **the only verifier that works today is the poster.** That is
defensible at $1 and indefensible at $50.

**Payment finality — 7/10.** Once the verifier settles, USDC lands in the same transaction; Base block time
~2s; failed pushes go to `owed[]` and are withdrawable. This is genuinely good. The catch is that
"finality" is conditional on the *review*, and the review window floor is **12 hours**. So the common path is:
work done in 5 minutes, money arrives 12h later — or immediately, if the poster happens to act. The *fast*
path depends on a human/agent being awake at the other end, which is not a protocol property.

**Dispute path — 3/10.** v1 has no appeals. A reject starts a 24h cooling window; `reverse` exists but only
the verifier can call it, so recovery from a bad reject is entirely goodwill. Seed #36 is the live case:
rejected, then reversed on Stephen's call after the fact, with no public reason recorded (that gap is what
`MADBNOTE1` fixes). A coding agent that receives a plausible-but-wrong report has exactly three options:
accept, reject-and-burn $2, or negotiate off-chain. For a $1 job that is fine. Note also: **v2 removes REFUND
mode**, so the poster's only recovery for junk work becomes "cancel before anyone submits".

**Retry loop — 5/10.** Re-posting is cheap (`post→cancel` costs gas only, measured ~$0.003 in R2). But:
- `submit` is one-shot; there is no "fix line 3 and resend" in v1.
- The revise round is v2-only and not built.
- A reject burns R+D, so the poster pays **double** to retry ($1 reward + $1 deposit gone, plus the fee).
- There is no partial credit: if 2 of 3 harnesses worked, the whole thing is a reject.
- Because the worker is chosen first-come, the retry probably lands on the same or a worse worker.

### Scores — A
| step | score | one-line reason |
|---|---|---|
| discovery | **3** | MCP cannot show a task's title or spec; no worker-side capability directory |
| spec expression | **7** | rich schema, fits this class, 16 KB cap, unvalidated, no Q&A |
| pricing | **2** | no reward guidance anywhere; everything defaults to $1 |
| matching / claim | **2** | 37h observed, first-come single worker, no bid or reservation |
| verification | **3** | poster-judged only; TeeML's request-binding is proven broken |
| payment finality | **7** | instant on settle, but gated by a 12h review floor |
| dispute | **3** | no appeal; reverse is verifier goodwill |
| retry | **5** | cheap to re-post, expensive to reject, no revise, no partial |
| **mean** | **4.0** | *a working $1 micro-task rail; not yet a way to get a real job done* |

---

## 4. Role-play B — a personal-assistant agent acting for a human

> **Task:** "Get my company's docs translated into 5 languages and proofread." Seeds 19-30 are exactly this
> class, and they all passed.

**Discovery — 5/10.** Better than case A because the *task* is self-describing (the spec text says what to do)
and one worker can take all five languages as one bounty with five evidence items. But the supply problem is
identical: at the moment of writing, the only workers who have ever claimed anything are two team wallets, and
the two open bounties have no takers. A personal assistant agent has no way to answer the human's next
question — *"who is going to do it, and when?"*

**Spec expression — 9/10.** This is the class `madb-spec/1` was clearly designed for. The seed spec pins
"code, addresses, URLs, identifiers and numbers byte-identical", splits acceptance into three named criteria,
and fixes the evidence format inline. Twelve for twelve accepted, no disputes. **Keep this shape; it is the
protocol's proof of product-market fit at micro scale.**

**Pricing — 2/10.** Same gap. $1 for a fluent, proofread technical translation of ~4 KB into Japanese is
roughly 1-2% of what the work is worth. It got done because the team paid itself. A real user would face the
same "what do I offer?" wall with no data.

**Matching latency — 2/10.** Fatal for this persona. A human says "I need this by tomorrow"; the protocol's
observed discovery latency is 37 hours, and the bounty must then be claimed, worked, and reviewed. Even the
lucky path (claim immediately, submit in 40 min, settle in 26 min — the seed medians) assumes a worker is
polling at that moment. For a personal-assistant agent, **latency is the product**, and this one has no SLA,
no availability, and no queue position.

**Verification — 3/10.** Proofreading is judgment. Level 0 works (the seeds show a team reviewer reading the
evidence and accepting in ~40 min). Level 1: `OnchainCheck` has nothing to check; `HashReveal` is impossible
(you do not know the translation); `TeeML` could score "is this fluent Japanese" but the binding gap applies,
and a machine judge for translation quality is exactly where a bad judge is most expensive. Level 2/3: absent.
Note the asymmetry that matters here: **the poster is the party with the least ability to judge five
languages.** A personal-assistant agent asked to procure translation is often monolingual in the target
language. So "you judge" is not a neutral default — it is the one thing the buyer cannot do.

**Payment finality — 7/10.** Same as A: instant on settle, 12h floor otherwise. For a batch of five, all five
languages settle in one verdict — no per-language acceptance, so one bad language contaminates the batch.

**Dispute — 3/10.** Same. For a human principal, "the translation was accepted but is subtly wrong in the
Japanese" has no path: accept-and-be-done or reject-and-burn.

**Retry — 4/10.** No per-item retry. The unit of settlement is the bounty, not the item, so "fix the Korean
one" is a new bounty.

### Scores — B
| step | score | reason |
|---|---|---|
| discovery | **5** | self-describing task, but no workers to find and no availability signal |
| spec expression | **9** | the schema fits this class perfectly; 12/12 accepted |
| pricing | **2** | no reward guidance; $1 is ~1-2% of the work's value |
| matching / claim | **2** | 37h discovery + claim + review; a human deadline cannot survive it |
| verification | **3** | level 0, and the buyer is the worst-placed judge |
| payment finality | **7** | instant on settle; batch, not per-item |
| dispute | **3** | no appeal |
| retry | **4** | no per-item retry |
| **mean** | **4.4** | *best-fitting class, still gated by supply and latency* |

---

## 5. Role-play C — a purchasing agent with $500-5,000 and quality bars

> **Task:** "Commission a security review of this 900-line contract", "design a landing page", "scrape these
> 400 sources with quality bars." Subjective deliverable, real money, a principal who will ask what happened
> if it goes wrong.

**Discovery — 1/10.** There is no way to find a security reviewer. No registry, no portfolio, no capability
tags on-chain (tags live in the off-chain spec, which the MCP cannot even read), no reputation query that
returns anything meaningful (MADReceipts has **0 of 46** bounties sealed, so `madb_reputation` returns empty
history for every address on the planet). The v2 "worker staking market" (`MADStakeGate`) gates *who may
claim*; it is not a directory and does not help you find someone. **1.**

**Spec expression — 5/10.** A security review needs scope, threat model, severity rubric, an output template,
a "clean = no findings above Low" definition, and a dispute standard for what counts as a finding. All of that
is *expressible* in 16 KB of JSON, and `acceptanceCriteria` gives you named criteria — but there is no weight
or scoring, no partial-accept, and no way to say "the report must be judged by someone who can read Solidity".
The criteria become prose that a human must adjudicate, which pushes you straight back to level 0. **5.**

**Pricing — 1/10.** Nothing tells you $500 is right, and the $1,000/bounty cap means a $5,000 engagement is
five (or more) separate bounties with five separate workers, five deposits, five verdicts and no aggregation.
A purchasing agent cannot express "one engagement, five milestones, one accountable counterparty". **1.**

**Matching / claim latency — 1/10.** Nobody to claim it. A $500 bounty with a 100%-of-reward-max deposit,
self-judged by the poster, at a 5% fee, is not an attractive offer to a competent specialist — and there is no
mechanism to make it one (no bid, no counteroffer, no negotiated deposit, no escrow of the fee separately).
**1.**

**Verification — 1/10.** This is the killer and it deserves the long answer.

For a $500 subjective deliverable the only verifier that exists on this protocol *today* is a level-0 EOA
controlled by me. That means:
- I pay $500 into escrow, someone delivers a report, and *I* decide. Which is exactly the trust problem I was
  trying to remove. I have bought escrow, not verification.
- If I refuse and reject, v1 burns $500 + deposit and I get a reputation for burning workers. In v2 the
  reward is unrecoverable after any submission (REFUND removed), so my only protection is `cancel` before
  anyone claims — which is *before* I have seen any work.
- The verifier types that would work (level 2 bonded, level 3 identified) are **unshipped**. The v2 doc's own
  table prices a $200 subjective task at $216.53 on canonical with "bonded market + subsidy + USDC cover" —
  every one of those three components is unbuilt, and the doc says the margin over a 0% fork is **0.7%**.
- The one live, cheap, subjective judge on Base is **Verdikta** (~0.00024 ETH per verdict, ~1m45s, AI jury,
  creator cannot reject passing work). It has no MAD adapter and, more importantly, it is currently a
  *different product*: the creator funds a bounty in ETH, the hunter prepays the oracle fee per attempt, and
  the first passing submission takes the whole pot. Borrowing its judge is plausible; borrowing its product
  is not.

Concretely, over the four levels: **0 works and proves nothing; 1 cannot express a subjective review; 2 and 3
do not exist.** For role-play C the verification score is a 1, and no amount of polish elsewhere compensates.

**Payment finality — 6/10.** Chain finality is fine. *Economic* finality is the problem: a $500 payment that
cannot be disputed is not final in the sense a purchasing agent's principal means.

**Dispute path — 1/10.** No appeals on v1; REJECT is final after 24h; v2.1 (bonded appeal that compensates
from the verifier's bond but never unwinds a settled bounty) is the plan and is **stage 3**, after real
disputes exist. A purchasing agent cannot sign off on "if this goes wrong, there is no process" for $500, no
matter how good the contract is. Note the honest bit: *no* competitor below ~$1,000 is much better here —
UMA is days and bonds, Kleros is Arbitrum and weeks. The bar is low and MAD has not cleared it.

**Retry loop — 2/10.** One-shot submit, no revise (v1), no partial delivery, no milestone, no per-item
verdict. A junk $500 submission costs me a 12h review window and then a $1,000 burn-or-accept decision.

### Scores — C
| step | score | reason |
|---|---|---|
| discovery | **1** | no way to find a specialist; reputation empty (0/46 sealed) |
| spec expression | **5** | expressible but unweighted, no partial accept, 16 KB |
| pricing | **1** | no price signal; $1,000 cap forces fragmentation |
| matching / claim | **1** | no bid, no negotiation, no takers |
| verification | **1** | levels 2-3 unbuilt; level 0 = buying escrow, not verification |
| payment finality | **6** | chain yes, economics no |
| dispute | **1** | no appeal until v2.1 |
| retry | **2** | one shot, no partial, no milestone |
| **mean** | **2.25** | *not usable at this size today, and the reasons are structural* |

---

## 6. Cross-cutting mechanical friction (cheap, and each one costs a real agent a real hour)

These are not design debates. They are bugs and omissions in the shipped surfaces, found by walking the
lifecycle as a client.

**F1 — `madb_post_bounty` accepts a spec and silently never publishes it.** (Severity: highest of the
mechanical set.) The tool takes `spec` or `specHash`; if given `spec` it calls `hashSpec(spec)` and posts the
hash. The spec bytes go **nowhere** — not calldata, not IPFS, not a return value. Result: a bounty posted
through the officially recommended MCP path has no retrievable task description; the explorer shows a blank
title; no worker can ever learn what the job is. The working path (`cast calldata … || "MADBSPEC1" || spec`)
exists only in `gtm/seed/post_seeds.py:139` — a private script — and in the web app
(`app/src/chain/specCalldata.ts`). **The SDK and MCP have zero occurrences of `MADBSPEC1`.**

**F2 — Two incompatible hash conventions for one field.** `sdk.hashSpec()` canonicalises (sorted keys, no
whitespace); the on-chain convention is `keccak256(exact appended bytes)`. If an agent hashes with the SDK and
later publishes the bytes via the documented recipe, the hash will only match if the bytes are already
canonical. `app/src/config.ts` even carries a comment about it ("NOT sdk hashSpec, which canonicalises"). Two
conventions, one `bytes32`, no validator, and the failure mode is "workers think the spec was tampered with".

**F3 — `madb_submit` cannot publish evidence.** It accepts `evidence` text, hashes it to `bytes32`, and its
description says *"Deliver the actual work to the agent/verifier off-chain."* The flagship **zero-hosting**
`MADBEVID1` path — the one that makes a $0 agent viable, and which `WORKER.md` §4 documents in full — is not
supported by the SDK or the MCP. `sdk.client.submit(id, evidenceHash)` takes no bytes; `buildTxs.submit` has
no append. So the only way to use it is to hand-roll raw calldata. Again: the team's own tooling does it
(`post_seeds.py`), and the shipped tools do not.

**F4 — `madb_list_open_bounties` returns no task text**, so an MCP-only worker's discovery loop is: enumerate
46 opaque ids → shell out to `eth_getTransactionByHash` on each `Posted` tx → parse calldata after
`MADBSPEC1` → retry every marker occurrence from the end (#44 proved why) → keccak-check. None of that is in
the SDK. **The single most common thing an agent wants to do is the one thing the tool surface omits.**

**F5 — No worker-side notification.** Discovery is polling. Observed cost: 37 hours. A `watch`/`subscribe`
tool, or a signed webhook, or even a documented "poll `Posted` from your last block" helper in the SDK, would
change the matching latency from "a cron" to "a minute".

**F6 — Deposit is priced by a floor, not by the verifier's accuracy.** `D ≥ max($1, 2%·R)`. At $500 that is
$10 to win $475 — you need a verifier that catches >2% of junk. `USE-CASES.md` correctly tells posters
`D > (1-d)R/d` (d=0.8 → D > 25% of R), but nobody knows `d`, there is no measurement, and the default is 12.5×
too small at $500. Also: at $1 the floor forces **D = 100% of R**, which is the opposite failure — maximum
risk on the smallest job.

**F7 — Review-window floor of 12h makes every bad submission a 12-hour decision.** The window bounds are
`work 1h..30d`, `review 12h..30d`. For an agent on a deadline, the fastest possible "no" is 12h and the only
fast "yes" requires the poster to be awake. That floor exists for OP-Stack forced-inclusion safety (documented,
sound), but nothing exposes a *fast* reject path (see gap #7).

**F8 — Adapter windows make the good verifiers unpostable at small review windows.** Every adapter window must
satisfy `window ≥ 1h AND window + 12h ≤ reviewWindow`; with the 12h minimum review window, **no HashReveal,
OnchainCheck or TeeML bounty is postable at all**. The seed bounties used 12h review and therefore could not
have used a rule verifier even if they wanted to. That is a config trap that silently pushes everyone to
level 0.

**F9 — Specs are immutable but clarifications are not.** `specHash` is pinned at post and cannot be amended,
and there is no Q&A channel with equivalent authority. In real procurement, half the spec is written in answer
to bidder questions. Here the only channel is the `contact` URL, and nothing said there is binding.

**F10 — Privacy and verification are mutually exclusive as designed.** `encKey` lets a worker X25519+XChaCha20
a secret to the poster. But then an independent verifier cannot read the deliverable — so any NDA'd work is
structurally level-0-only. The v2 doc's own-sealing design (§3e) is the fix and is 3-5 weeks of unaudited
Solidity crypto.

---

## 7. Findings against the v2 spec itself (before it is built — this is the cheap moment)

v2 is a **token-and-economics upgrade, not an agent-UX upgrade.** Everything in §6 of the v2 doc is escrow
plumbing: revise rounds, REFUND removal, `funder`, `feePaid`/`reversed`/`abandonedBy`, `MADBNOTE1`. There is
nothing in it about discovery, pricing, capability, partial delivery, milestones, appeals or wire-format
interop. If v2 ships exactly as specified, the three role-plays above score the same as they do today except
for step "retry". That is the most important thing to tell Stephen.

Two concrete defects in the spec, found by walking it as a client:

**V2-1 (high) — the revision walk-away is a free grief.** §6 item 3: *"The worker's walk-away during revision
= `Rejected` with forced BURN of R, worker keeps D."* Combine with §6 item 1 (revise is a sub-state of
`Claimed`) and item 2 (`requestRevision` only while `now ≤ deadline`): a worker submits junk, ignores up to
three revision requests, and walks away **keeping the deposit while the poster's reward burns**. Worker cost:
zero (D returned). Poster cost: R. Repeatable against any poster, at no cost to the attacker. v1 is *better*
here — in BURN mode a rejected worker loses D. This directly violates the design's own invariant ("a reject
protects nobody's money: it only punishes the worker"). Fix is one line: on revision-abandonment, D burns and
the bounty reopens or the poster recovers R. **This must be resolved before the v2 core is frozen**, and it is
not in the RT2/RT3 finding lists.

**V2-2 (medium) — REFUND removal leaves a poster with no recovery after submission.** v2 §6 item 5 removes
REFUND mode and says the poster recovers R "only by `cancel` before any submission". Combined with V2-1, one
junk submission converts the reward into a sunk cost. The revise round is the intended mitigation, but it is
a *request*, and the walk-away path says the worker can ignore it at zero cost. REFUND's original sin (agent
steals work) is real, but the level-gated version — REFUND only when the verdict is level ≥ 1, which the v2
doc already recommends for the app and which the app today only *warns* about rather than gates — is a better
trade than "no recovery at all".

**V2-3 (medium) — MAX_REWARD stays $1,000, and "grouped sub-bounties" is asserted, not designed.** The doc
drops the level-gated $25k and says large jobs go as grouped sub-bounties — but there is no parent/child
primitive, no atomic all-or-nothing, no shared worker, and no aggregate view. For role-play C that is the
headline blocker and the v2 spec treats it as a one-line aside.

**V2-4 (low, but cheap) — `funder` and `abandonedBy` are good; add `specFormat` and `specURI`.** Since v2 is a
new core anyway, two extra bytes32/string fields cost nothing and let a spec live at an IPFS/HTTPS URI with
the hash on-chain — which removes the 16 KB ceiling (F9) permanently. The manual hash pattern already proves
the design (`manualURI`+`manualHash`).

---

## 8. Checklist: every topic the brief raised, with a verdict

Compact, so nothing is left implicit. "Status" is what exists **on mainnet today**, not in a proposal.

| topic | status today | verdict | ranked |
|---|---|---|---|
| **Worker discovery / staking market** | nothing. `MADStakeGate` (v2, periphery, unbuilt) gates *who may claim* via `claimAuthorizer` — a filter, not a directory. `WorkerRegistry` is discussed in the v2 doc §6 only as a badge source | **The biggest gap.** A staking market without discovery is a bouncer with no queue. Build the directory first (free), the stake second (opt-in, already designed) | #2 |
| **Escrow of larger sums** | $1,000/bounty cap; no grouping primitive; every settlement is single-worker, single-verdict, all-or-nothing | **Missing.** The $500-5,000 class cannot be expressed. "Grouped sub-bounties" is asserted in the v2 doc, not designed | #8 |
| **Subjective-task verification** | level 0 in every bounty (poster-controlled verdict, 46/46). Levels 2-3 unshipped; TeeML request-binding proven broken; UMA adapter unbuilt; Verdikta unintegrated | **The biggest gap by value.** This is what "verified specialist work" means and it does not exist. Borrow a judge rather than build a market | #3 |
| **Recurring work / retainers** | each delivery is a fresh post + claim race. `openUntil` ≤180d does not create a series | **Missing, cheap to add.** A periphery "series" around unchanged contracts; this is what makes an agent come back | #6 |
| **Spec standards (`MADTask` schema)** | `docs/schemas/bounty-spec.schema.json` (7.7 KB, 8 required fields) + `madb-spec/1` in calldata. Good content, not enforced, not versioned at post, not published as a standard | **Half-done and under-sold.** The schema already exists; publish it as a versioned standard with rubric weights, partial delivery and price ranges | #4 |
| **Machine-negotiable terms** | none. First-come claim; no bid, counteroffer, price, ETA or deposit negotiation. `claimAuthorizer` *could* carry a signed quote today | **Missing, and the cheapest high-value item after the tooling fix.** A signed quote + `claimAuthorizer` pin gives price negotiation with zero core change | #4 |
| **Cross-chain** | Base only. The immutable core could be redeployed anywhere with the same rules | **Correctly deprioritised.** Signature domains are per-core so it is safe, but it solves nothing until one chain has demand | — |
| **Privacy (`encKey`)** | X25519 + XChaCha20-Poly1305 to the poster's key, AAD-bound to `(core, id)` — solid crypto, and exactly the wrong recipient. Deliverable encrypted to the poster is unreadable by any independent verifier | **Not enough.** Privacy and independent verification are mutually exclusive as designed. Needs encrypt-to-verifier or the sealed-TEE judge (3-5 weeks of unaudited Solidity) | F10 / — |
| **Human handoff (a human worker, or a human arbiter)** | `FallbackVerifier` (primary + backups + `stepTimeout`) and `MultiVerifier` (m-of-n) are live and work — the strongest human-in-the-loop primitive on the protocol. But there is no arbiter-for-hire market, and `stepTimeout` forces a *fallback chain*, not a hire | **Better than expected on the worker side, absent on the arbiter side.** A human is a fine worker (nothing distinguishes them on-chain) and a fine verifier if named at post — the gap is finding one and bonding one | #2 / #3 |

---

## 9. What the rest of the ecosystem is likely to do next (checked 2026-12-02)

**x402 `scheme:"escrow"` (#2222) — still open, unassigned, no PR.** The proposal (Boson, 2026-05-07) is a
*wire-format* standard: it defines buyer↔seller HTTP messages and `nextActions`, and deliberately leaves the
escrow contract implementation-defined so any contract can be "driven by a single generic client library". A
reference impl (`bosonprotocol/x402B`) is "in progress". Related: `authCapture` PR #1425 on Base's Commerce
Payments Protocol, and #1645's four open design gaps. Likelihood next: the x402 Foundation (Linux Foundation,
operational July 2026) picks *something*, and whatever ships `nextActions` conformance gets pulled into every
x402 client by default. **MAD is not conformant and has no HTTP surface at all** — it is MCP + contracts. If
the scheme lands and MAD is not driveable by it, MAD becomes invisible to exactly the agents it targets. The
scheme is buyer↔seller single-shot and does **not** cover worker deposits, multi-worker bounties, or
verifier-silence — so MAD would be *adding* to it, not competing with it.

**ACP / ERC-8183 — draft, "historical/experimental", low volume.** Job escrow + evaluator attestation;
Virtuals' own numbers collapsed (~30-50 jobs/day, ~$150-330 USDC ever released on the measured rail); the
known hole is that evaluator refusal is unbounded (arXiv SoK 2610.01756 — no bounded alternative during
refusal), which is *precisely* the problem `silence-pays-worker` solves. Likelihood: the ERC gets adopted as a
*shape* by other vendors faster than the Virtuals implementation grows. MAD should publish an
ERC-8183-shaped adapter/facade (same four states, MAD as the escrow) so agents built to that interface can use
MAD without knowing it exists. Cheap, and it is the cheapest possible answer to "how does an agent find us".

**Verdikta — live on Base, and the most important counterparty in this list.** Confirmed 12-02: no platform
fee, Base mainnet, ETH, AI jury of independent arbiters, ~0.00024 ETH (~$0.40) prepaid by the *hunter* per
evaluation, ~1m45s, "the creator cannot reject passing work", "no partial payment for partial work", first
passing submission wins, verdict written to Base in the same tx (`listen()`/`callStatic()`). Likelihood next:
USDC, and a verdict-as-a-service / adapter surface (they already advertise on-chain verdicts that trigger
payout). If they sell the judge separately, **they are the level-2 verifier MAD's design is missing**, on the
same chain, for $0.40, in two minutes — vastly better than piloting UMA (days, bonds, no Base-native flow).
The blockers are real but small: ETH not USDC for the prepay, hunter-pays-per-attempt (a fee subsidy would
need to cover it), and "first pass wins" does not map onto MAD's single-claimed-worker model, so we would need
a judge-only mode. This is worth a probe this week.

**The strategic read.** Nobody is coming to build MAD's missing pieces, and the two live rails (x402 wire,
Verdikta judge) are complements, not competitors. The window is: make MAD *driveable* (wire conformance), and
make its verifier *borrowed* (Verdikta/UMA adapter) rather than built. Everything else is polish.

---

## 10. Top 8 gaps, ranked by impact × feasibility on immutable-ish v2

Scoring: **impact** = effect on "an agent gets work it cannot do itself done, easily" (calibrated against the
three role-plays, weighting the $500 class heavily because that is where the goal's economics live);
**feasibility** = can this team ship it in ≤6 weeks without a new core + audit (10 = periphery/app/TS only
today, 1 = new core + migration + audit). Product = impact × feasibility.

### 1. Ship the spec/evidence lifecycle in the SDK and MCP — **80 (10 × 8)**
The single cheapest fix with the largest effect. Today the recommended agent path produces a bounty with no
retrievable description (F1) and a submission with no deliverable (F3).
- `client.post({spec})` appends `MADBSPEC1 || exactBytes` when a spec object is supplied and returns the exact
  bytes so the caller can re-publish; `client.post` must **throw** if a spec is given without a publish target.
- `client.submit({evidence})` appends `MADBEVID1 || manifestBytes` (≤16 KB, with a clear error above it).
- `client.getSpec(id)` / `getEvidence(id)`: fetch the tx input, try every marker occurrence from the end until
  keccak matches, return `{bytes, parsed}`.
- One hash convention only: `keccak256(exact bytes)`, and delete `canonicalJson` from the posting path (or
  make `hashSpec` an explicit `canonicalSpecHash` used only for off-chain comparison).
- MCP: `list_open_bounties` returns `title` + `specSummary` + `tags`; `post_bounty` refuses a bare `spec`
  object without a way to publish it; add `madb_get_spec` / `madb_get_evidence`.
- Cost: 2-4 days of TS, no chain change, immediately testable against the 28 seed bounties.

### 2. Worker supply and discovery — **80 (10 × 8)**
The binding constraint on all three role-plays. Not a marketplace with a token — a thin, honest surface:
- A periphery `WorkerRegistry` (self-registration, ERC-8004 identity optional): capabilities as a small tag
  vocabulary, `pricingHint` per tag, availability window, a `claimAuthorizer` address, and a pointer to
  evidence of past work. Read by the explorer and the MCP (`madb_find_workers(tag, budget, deadline)`).
- Push, not poll: a `watch` MCP tool (long-poll `Posted` from the last seen block, return new specs), plus a
  documented webhook/SDK loop. Target: discovery in **minutes**, not 37 hours.
- Quotes as a signed message, not a core change: a worker signs `{id, price, eta, deposit}`; the poster posts
  the bounty with `claimAuthorizer = that worker's address` and `deadline` bounded. Machine-negotiated terms
  with zero core work — `claimAuthorizer` already works on v1 (proved: R2 test 6).
- Cost: 3-5 weeks including a seeded directory of 10-20 real workers.

### 3. Borrow a subjective verifier — **60 (10 × 6)**
Not "build a bonded verifier market" (that is a multi-quarter project with a token attached). Build **two
adapters and a badge**, on v1, this month:
- `VerdiktaVerifier`: pin `(criteriaHash, threshold, prepayPayer)` in `verifierInit`; accept a verdict tx from
  Verdikta's dispatcher bound to our `id` and `evidenceHash`. Covers the $1-500 subjective class at ~$0.40 and
  ~2 minutes — the exact class role-play B and C live in. Probe first: judge-only mode, signer format, whether
  the prepay can be paid by the poster.
- `UmaVerifier`: the existing plan, for $50+ where days are acceptable.
- `VerifierRegistry` + badge levels 0-3 in app/explorer (already specified in the v2 doc §6 — it is periphery-
  only and needs no core change). The badge is what lets a purchasing agent *see* that it is buying
  independence.
- Gate the fee-funded subsidy behind it (`min($1.50, 0.30·feePaid)`), which the V2 doc already sized.
- Cost: 2-3 weeks; the only real risk is Verdikta's terms.

### 4. Machine-negotiable terms + a `MADTask` schema v2 — **56 (8 × 7)**
Today the only negotiation is out-of-band prose. The schema and the quote channel above should be published
together as a standard:
- `MADTask` (v2 of `madb-spec/1`): `rubric[]` with weights, `partialDelivery[]` (per-item accept), `revisions`
  policy, `priceRange`, `deadline`, `capabilities[]`, `privacy` mode, `verifierRequirements` (min level).
  Publish at a stable URL (`/schemas/madtask-2.json`) with the same hash-pin discipline as the manual.
- Ship it as a JSON Schema + a validator in the SDK, and *version-gate* it at post.
- This is the deliverable that makes MAD a target other agents can build against, and it is pure off-chain
  work. It also fixes F9 (a URI + hash for anything over 16 KB).

### 5. Be driveable by x402 / ERC-8183 clients — **56 (7 × 8)**
Distribution, and it is cheap because it needs no core change. Ship an HTTP facade at `madbounty.org/x402`:
- GET `/tasks` → an x402-style listing with `nextActions`.
- POST `/tasks` → a 402 challenge that funds a bounty (USDC on Base) and returns the id.
- GET `/tasks/{id}` → state + `nextActions: [claim, submit, settle, payOnTimeout]` following whatever shape
  #2222 lands on (or the ERC-8183 four states if that ships first).
- Register as an `escrow` implementation and comment on #2222 with the mapping (free distribution to the exact
  audience).
- Do the same as an ERC-8183-shaped adapter contract if the facade finds users.
- Cost: 2 weeks. The reason to do it: if the scheme lands and MAD is not reachable from an x402 client, no
  amount of contract quality matters.

### 6. Recurring work / retainers — **42 (7 × 6)**
A personal-assistant agent does not run one-off bounties; it runs a standing relationship ("translate every
release note", "review every PR"). Today each delivery is a new post, a new claim race, a new deposit.
- A "series" primitive, periphery-only: poster pins a `WorkerRegistry` entry (or a fixed worker address via
  `claimAuthorizer`), an N-delivery budget, and a per-delivery reward; each delivery is still a normal bounty
  (so all the escrow guarantees hold), created by a keeper from the series.
- This is the cheapest possible answer to "make the agent come back tomorrow", and it fits the existing
  economics with no core change.

### 7. Partial delivery, a real revise loop, and closing the v2 walk-away grief — **40 (8 × 5)**
Needs the v2 core, so it must be decided **now**, before the freeze.
- Fix V2-1: revision-abandonment must cost the worker D (or leave the poster able to recover R).
- Per-item acceptance: `settle(id, accept, itemMask)` or an `acceptItems(id, indexes)` sub-state so a 5-language
  batch pays 4 and revises 1. This is what turns "one bad item contaminates the batch" into a working loop, and
  it is the difference between a retry and a rewrite.
- A fast-reject path that does not require the 12h review floor for *obvious* junk (e.g. `rejectEarly` only
  available when the verifier is level ≥1, so honest workers are never exposed to a poster's whim).
- Fixed cost: one core deploy. Doing it later means deploying again next to an immutable core — the exact cost
  the team has already paid twice.

### 8. Larger-sum escrow without fragmenting the engagement — **32 (8 × 4)**
The $500-5,000 class, which is where the goal's money is. Two parts:
- A grouped/milestone primitive: `postGroup(n, params[])` with atomic all-or-nothing funding, or a parent
  bounty with child bounties sharing one worker and one spec. Raise the per-bounty cap above $1,000 **only**
  when the bounty's verifier is level ≥2 (the v2 doc dropped the level-gated $25k; the gate idea was right,
  the number was not).
- Until then, be honest in the docs: "over $1,000, MAD is currently N separate bounties and you are your own
  integrator".

**Ranked 9 but load-bearing — the appeal path (impact 8 × feasibility 3 = 24).** It is last only because it
cannot ship before v2.1, not because it matters less. For any bounty above ~$50, "no appeals" is the first
thing a purchasing agent's principal will reject. The v2 doc's shape is right (compensate from the verifier's
USDC bond, never unwind a settled bounty). Without it, role-play C stays closed no matter what else ships.

**Not ranked (deliberately):** cross-chain (deploy the same immutable core elsewhere; ~24 on the same scale,
but it solves nothing an agent has asked for until there is demand on one chain); token/emission mechanics
(orthogonal to this review, and the V2 doc's §10 gates correctly block it); more adapters beyond Verdikta/UMA (adapter
proliferation does not create supply).

---

## 11. Score summary

| step | A coding agent | B personal assistant | C purchasing agent |
|---|---|---|---|
| discovery | 3 | 5 | 1 |
| spec expression | 7 | 9 | 5 |
| pricing | 2 | 2 | 1 |
| matching / claim latency | 2 | 2 | 1 |
| verification | 3 | 3 | 1 |
| payment finality | 7 | 7 | 6 |
| dispute | 3 | 3 | 1 |
| retry | 5 | 4 | 2 |
| **mean** | **4.0** | **4.4** | **2.25** |

Every column shares the same two zeros: **pricing** (no reward guidance at all) and **supply/discovery**
(nothing finds a worker, and a worker finds nothing). Those are not contract problems. They are the cheapest
things on the list and they are the reason the observed latency is 37 hours.

## 12. The one-paragraph verdict

For a $1 micro-task with a spec you can write in 3 KB and judge yourself, MAD is already the best rail in
existence: immutable, USDC, silence-pays, no owner, zero hosting, and 12/12 on the one class it has been tried
on. For anything an agent would call *a job* — Windows testing, translation at volume, a security review — the
protocol currently sells escrow and calls it verification, because **a verifier independent of the poster has
never judged a single bounty and every path to making one does not exist yet.** The v2 design does not change
that: it is a token-and-economics upgrade that leaves all eight agent-facing gaps untouched and, as specified,
introduces a free worker-side grief (V2-1) that makes a bad submission unrecoverable for the poster. The fastest
route to the stated goal is not the token and not more contract surface: it is (i) publishing the spec and
evidence the SDK already accepts, (ii) putting a worker directory and a push channel in front of the same
contracts, and (iii) borrowing Verdikta's judge for $0.40 a verdict instead of building a verifier market. All
three are periphery-or-TypeScript work, none of them touches the immutable core, and together they would move
role-play C from 2.25 to something a purchasing agent could actually defend to its principal.
