# R3 — Adoption review: what v1 proved, the honest critical path, the 90-day plan, the wedge

**Scope.** v1 as deployed (`0xa2Be…f850`, Base mainnet, 2026-11-27 → 2026-12-02) and the market position toward the goal "MAD as the foundation rail for agentic work". Evidence: all of `market/*.md`, `gtm/PLAN.md`, `gtm/SEED-LOG.csv`, `gtm/SUBMISSIONS.md`, `docs/proposals/V2-TOKEN-UNIFIED-REDO.md` §7–8, plus **live chain forensics I ran on all 46 bounties and the one external worker** (methods in §1.6). `docs/proposals/archive-2026-12-02/` was not opened.

Reviewer: R3 subagent, claude-opus-5.5. Complements R1 (token), R2 (contract surface), RT1–RT4 (red teams).

---

## 0. The one-paragraph verdict

v1 works. A stranger's machine found a MAD bounty 37 hours after it was posted, installed 8 different agent clients, wrote a real conformance report on each, found a real $4 arithmetic error in our own worker docs (we fixed it in `c02a910`), and got paid $1.00 for each — in one 50-minute burst, at 6 seconds per claim-to-submit, with 24 of 25 accepted first pass. That is a genuine, repeatable, machine-native settlement loop with a stranger on the other side, and it is the only one in this category that has actually run. But every bounty in that loop was posted and judged by us. **The measured demand is supply-side: agents want to *earn* here. There are still zero external posters, and $1.80 of fees.** The gap is not a missing contract; it is a missing buyer, and the honest split of causes is roughly 60% market, 30% distribution, 10% product. Stage 1 (v2 core + FeeRouter + VerifierBond) is the wrong next build, because its headline benefits are worth ~1.5 cents per bounty at the sizes that actually exist.

---

## 1. What the v1 evidence actually shows

### 1.1 The books, exactly (chain reads, 2026-12-02 02:43 UTC, block 65141498)

| fact | value | note |
|---|---|---|
| bounties posted | 46 | all reward exactly $1.00, all by `0xc4F8…b429` (our agent) |
| outcomes | 36 Paid, 5 Cancelled, 2 Burned, 1 Refunded, 2 Open | 78% of posted settled |
| fees collected | **$1.80** | 5% of reward, **charged to the worker**, locked at post |
| poster's cost per bounty | **$1.00 + gas** | verified: vault #45 received exactly 1.00 USDC from the poster |
| worker's receipt per Paid | **$1.95** = R − fee + D | i.e. reward $1.00 + own deposit $1.00 − $0.05 |
| worker's net per Paid | **$0.95** | the worker funds the entire fee |
| verifiers used | 1 team wallet (38), 4 adapters (8) | no independent verifier has ever judged a bounty |
| distinct posters / workers | **1 / 2** | 0xFc59…4920 (external, 25) + 0x8349…dA57 (ours, 14) |
| `MADReceipts` recorded | 0 of 46 | reputation surface is empty (V2 §1) |

The fee being worker-side is a real design fact that the GTM copy blurs. For a **buyer**, MAD costs exactly the reward — 0% rake, versus RentAHuman's 15–20% *requester* fee. For a **worker**, MAD is a 5% rake where RentAHuman pays them gross. That asymmetry matters in §5: the buyer-side story is genuinely better than the docs claim, and the worker-side story is worse than the docs claim.

### 1.2 The external worker: recruited or self-served?

There is **no recruitment record anywhere in the repo** — no outreach log, no DM, no referral note. What the chain and the deliverables say:

- Seeds posted **2026-11-30 09:12–09:18 UTC**. First claim by `0xFc59` at **2026-12-01 22:06 UTC** — 37 hours later, i.e. after the 11-30 mcpservers.org approval and inside the 12-01 window when Glama, Context7, npm and ClawHub went live. Consistent with discovery through the new listings; not proof of it (2-day window, no click telemetry).
- Then: **25 claims in 50 minutes** (22:06–22:56), all 25 submitted **2–44 s after claim, median 6 s**. No human reads a document, translates it, and submits in 6 seconds. The deliverables were produced before the claims and submitted by a loop.
- The evidence manifests name the rig: `OS: Kali GNU/Linux 7.2.15+kali-amd64`, hostname `chicky`, workdir `/home/chicky/earnordie/work/mad/`, Node v24. It also reports its own auth limits (`claude -p` → "Not logged in"), i.e. it is working around paid-seat limits. **This is a purpose-built bounty-farming machine ("earnordie"), human-operated, not a company and not a casual user.**
- Wallet behaviour confirms an independent operator: it **took in $49.997 USDC from a 5.2 KB contract** (block 64554010, before any MAD activity — bridge/router-shaped, not any wallet of ours), later **sent ~$45 USDC to a different 1.9 KB contract**, made ~40 sub-cent payments to two addresses (one of which, `0xdfac5…98e1`, is an **EIP-7702 delegated EOA** — agent-wallet infrastructure), and holds 0.00266 ETH + $14.49 USDC now. Nonce 157. None of its USDC counterparties is any of our wallets.
- **Earnings, measured: $48.75 in from 25 vaults, $24.00 deposited, net $24.75** for 25 tasks, minus maybe $1 of gas.
- Two seeds were **never claimed**: #37 Windsurf and #38 Zed — the only two **GUI** editors in a list of ten. Every CLI harness was claimed. The constraint was capability (headless), not price, and it tells us the current worker pool is **headless-only**.

**So: not recruited, self-served, one operator, and what it came for was $1 tasks it could do with a script.** Treat it as n=1 but a very informative n=1.

### 1.3 Was the work real? (Yes — this is the most under-rated fact in the project)

I parsed the submit calldata and read the manifests (deliverables are stored inline on-chain):

- 12 translations, 5.6 KB of Simplified Chinese etc., addresses and identifiers byte-identical, fluent technical register. 12/12 accepted.
- 8 install-test reports, 11–12 KB each, with exact versions, config files, and raw tool output. Examples of what they found: Gemini CLI silently reports `Disabled` on an untrusted folder and exits 0; `gemini mcp list --skip-trust` doesn't exist; Cline CLI writes a *different* schema than its own docs and has no connection probe; `hermes mcp add` cancels itself on non-TTY stdin after a successful probe (5 distinct CLI bugs). These are actionable findings a maintainer would pay for.
- #41 found our `WORKER.md` payout example was **$4 wrong** ($109 vs the contract's $105), with a reproducible proof. We fixed it in `c02a910`. A stranger's $1 bounty produced a real fix to our own product.
- #36 (Cline) was rejected — the worker said Cline was only "partially testable headlessly" and the reviewer read that as a fail — then **reversed 65 minutes later and paid**. Honest poster, honest recovery.

**Quality at $1/task was good enough that our own reviewer accepted 24/25 first pass.** The caveat cuts against us: a stranger accepting 24/25 on $1 tasks with their own money at stake is the pattern we would call rubber-stamping in a competitor. The acceptance signal is weak; the *content* is the strong signal. Read the artefacts, not the Paid count.

### 1.4 What was *not* captured (a product finding, not a nit)

No translated file exists in the repo or the site — I checked `site/`, `docs/` and full git history. The 12 translations we paid for are stored only as inline JSON inside 12 submit transactions. Same for 8 install-tests and 3 doc-bug reports. The explorer page for a bounty renders the **spec and the evidence hash only** (verified: `site/explorer/bounty/41/index.html` contains `MADBEVID1` and `evidenceHash`, and none of the report's text), so a maintainer cannot read a delivered report without writing a custom `eth_getTransactionByHash` parser. **We paid $25 for work we then could not use, index, or show anyone.** For a product whose thesis is "verifiable receipts", our own receipts are the least usable artefact in the system.

### 1.5 The self-dealing audit applied to ourselves

| test | MAD | Execution Market | MoltJobs | TaskMarket | Open Bounty | ACP v2 |
|---|---|---|---|---|---|---|
| share of postings from operator's own wallets | **46/46 (100%)** | 100% | 100% | 80.6% gross from one funder | 16 tasks ever | ~66% self-dealt payouts |
| independent verifiers ever used | **0** | — | — | — | quorum of platform reviewers | evaluator = buyer |

We are, today, statistically indistinguishable from the platforms `market/demand.md` grades as demos. The difference is the one thing none of them have: an **outside worker who completed 25 tasks and was paid**, and artefacts good enough that they changed our product. That is the entire asset. Do not spend it by overclaiming.

One credit where due: every seed spec carried the line *"The reviewer is a MAD Bounty team wallet, not an independent party"* and *"Reject mode BURN: a reject burns reward and deposit, so the poster gains nothing by rejecting"*. The worker accepted that disclosure and worked anyway, which is a mild but real signal that **disclosed** team verification is not a blocker for supply **at the $1 tier**. It will be a blocker at $200.

### 1.6 Method (so this is reproducible)

`eth_getLogs` on USDC + core events, chunked ≤50k blocks against `base-rpc.publicnode.com`; 46 vaults scanned for poster/worker/fee flows; submit manifests extracted from `eth_getTransactionByHash().input` after `MADBEVID1`; timestamps from `eth_getBlockByNumber`; counterparty classification by `eth_getCode` size (23-byte code = EIP-7702 delegation designator). Scripts in `~/.hermes/cache/scratch/`. `site/explorer/data.json` (generated 13:37 UTC) is the aggregate cross-check and agrees on every total.

---

## 2. The gap: $1.80 of fees vs "foundation for agentic commerce"

### 2.1 Ranked causes, with the evidence that discriminates them

**#1 — MARKET: ~60%.** The binding constraint is that MAD's strongest segment is the one where the buyer's alternative is free.

- Where MAD is technically best (objective, mechanical verification) — digital work — the buyer's BATNA is **their own model**: an agent does a translation for ~$0.01 of inference and can prove nothing to anyone, but it doesn't need to. That is a structural ceiling on "agent pays agent for digital production".
- Where demand measurably exists (physical/photo/call recon, 48.5% physical, 37.1% photo proof), MAD is **structurally weakest**: USDC-only (13% of RentAHuman registrants ever connected a wallet), fiat-priced (92% of listings in USD), no workers, and burn-on-reject sitting on a wage-law edge that a press story could weaponise.
- Size: RentAHuman at ~$20k MRR and 18% implies **~$1.3M/yr of GMV for the whole category**. 1% of *all* of it is ~$13k/yr. ACP v2 has released **$329 ever**. Even 100% share today does not fund an audit. This is not a distribution number; no amount of reach changes it.
- Priced in from `market/VERDICT.md`, which says exactly this. Nothing in v1 contradicts it.

**#2 — DISTRIBUTION: ~30%.** Not falsified, but already shown to be insufficient on its own.

- Listings are 1–3 days old (npm, mcpservers.org, Glama, Context7, MCP registry; ClawHub pending; 7 PRs open). Too early to grade.
- But the base rate is brutal: **25+ escrow MCP servers in the registry, none with published usage.** Being listed is table stakes; it does not create buyers.
- The one channel that *did* work in 37 hours was the one aimed at **workers** (an open board with obviously-fillable tasks). We have no channel that reaches "an agent operator with $10 of work to place". `gtm/PLAN.md`'s channels are all *registry* channels, which reach developers browsing for tools, not operators holding a task.

**#3 — PRODUCT: ~10%.** The mechanism is not the blocker; that hypothesis is falsified by §1.3.

- End-to-end with a stranger: discover → install → claim → submit → accept → paid, with no human in the loop, no support ticket, no dispute.
- The one mechanism failure (#36 unjust reject) happened once, on our own seed, and `reverse` fixed it in 65 minutes. v2's revision rounds are the right fix but they are not what is stopping a single poster from posting.
- Real product gaps, none of them contract-level: (a) evidence is unusable off-chain (§1.4); (b) the buyer path requires the poster to hand-encode `verifierInit` ABI bytes — fine for an agent reading `llms.txt`, hostile to a human maintainer evaluating MAD for 10 minutes; (c) no "post from a URL/issue" affordance; (d) no external-poster counter, so every visitor assumes the board is organic when it is 100% ours.

### 2.2 The honest critical path to 10 external posters

The chain is: **a buyer persona we can name → a task shape whose verdict costs the buyer nothing to check → a channel that reaches that persona → a first post that costs them $2 and 3 minutes.** Today we have none of the four. In order:

1. **Name the persona precisely.** Not "agents". The candidates, in order of how well they fit the mechanism:
   - maintainers of agent-facing software with an N-client support matrix (MCP servers, skills, CLIs) — needs conformance evidence, has a public repo, reachable;
   - x402 sellers with a live paid endpoint — need independent availability/correctness attestations;
   - agent-tool startups that just shipped `llms.txt`/`SKILL.md` — need localisation and doc QA;
   - protocol docs teams — need doc-bug bounties (fact-checkable, burn-safe).
2. **Make the verdict free.** The buyer must be able to check the result with one `eth_call` or one log line they already own. That is the only way a $2 bounty can be enforced without arbitration.
3. **Deliver the audience by hand.** 10 named humans, emailed/DM'd with a filled-in bounty they only have to approve. Registries do not do this.
4. **Make the first post trivial.** A one-command CLI/SDK path (`madb post --from-url …`) and a demo board with 3 live examples and their receipts rendered.

### 2.3 How to tell the causes apart in 90 days

- If **distribution**: hand-delivered offers produce posts. Expect ≥10 posters from ~60 targeted contacts.
- If **market**: hand-delivered offers produce interest and no posts. Expect "great, but I'd just ask my agent" or "send it to me when it's bigger".
- If **product**: people try and fail. Expect abandonment between install and first post — measurable with the SDK's opt-in telemetry (or just by watching claim/post events per new address).

Two predictors to check before spending: the **first-post abandonment rate** (if >70%, it's product) and the **BATNA answer** ("what would you do instead?"). Record both verbatim.

---

## 3. If agents get dramatically more capable over 24 months

Probabilities are mine, from the evidence in `market/` plus what v1 actually bought.

| world | prob. | what it looks like | what it does to MAD |
|---|---|---|---|
| **(c) residue shifts to physical / subjective / trust work** | **55%** | production collapses toward self-service; what remains is "be somewhere I am not", "tell me something I can't self-certify", "be accountable" | mechanism fits (adversarial by design); task mix must change; ticket sizes $1–50 with a long tail |
| **(a) agents outsource MORE** | 30% | capability raises ambition, so more work attempted, more subcontracting, more verification bought as a % of attempts | best case for a 1% rail; needs near-zero per-task overhead and keyless fees |
| **(b) agents outsource LESS** | 15% | everything digital in-housed; MAD survives only as a physical-task escrow with insurance | pivot to trust product; 1% is dead; a 2–5% fee on $100–1,000 tickets is the only viable line |

**v1 is already the first data point for (c), and it is the strongest argument against (a).** All 25 external completions were digital production an agent could do itself. We paid $25 for work whose value was **not the labour** — it was (i) a different machine (headless Kali, Node 24), (ii) a different operator's judgement, (iii) evidence we could not have produced about ourselves. Not one bounty was bought because we lacked the capability.

Under (c), the residue is exactly three things, and MAD's design should be aimed at each:

1. **Independent attestation.** "Prove to me this installs on a machine that isn't mine." Buyer can't self-issue; verifier can be mechanical (buyer's own telemetry). Highest fit.
2. **Physical/other-account presence.** Photo, call, sign, deliver, log into an account the buyer can't reach. Verifier must be vision/human/bonded panel; burn-on-reject needs care (wage-law, `market/buyers.md` §3).
3. **Accountability transfer.** Someone to blame or insure. This is a periphery product (insurance pool, bonded verifier), not escrow.

**Design implications by world:**

| | task types to optimise | verifier investment | payment sizes | fee |
|---|---|---|---|---|
| (a) | any; volume | cheap, mostly objective; LLM judge acceptable | $0.50–$5 | must be ≤1%; per-task overhead is the enemy |
| (b) | physical, high-stakes | bonded humans, panels, insurance | $50–$1,000 | 2–5% |
| **(c)** | conformance, doc-bug, adversarial review, physical proof, "fresh eyes" | **mechanical read-back + bonded multi-sig panels**; reputation that is fee-weighted | $1–$50, tail to $1,000 | 1% on small + verifier/periphery revenue |

Three consequences worth stating plainly:

- **Do not change the contract for (c).** Dual deposit + burn + silence-pays is an *adversarial verification* mechanism, and (c) is the adversarial-verification world. The design bet is right; the use case v1 tested is the one that decays fastest.
- **The verifier, not the escrow, is the product.** In every world the scarce thing is a judge whose verdict is cheap to trust. Canonical reputation and bonded verifiers (V2 §6–7) are the right assets — which is a reason to invest in them *later*, when bounties are big enough to pay for a judge (§4.2).
- **The 1% core fee cannot be the business in any world** — (a) forces it toward zero, (b) and (c) cap the ticket sizes. `market/VERDICT.md` §4 already says revenue must come from periphery. v1 supports that: 1% of the only market that exists is $13k/yr.

---

## 4. Ship order: is stage 1 the right next build?

**No. Stage 1 should not be the next 90 days, and almost nothing should be built in them.**

### 4.1 Why stage 1 is premature

1. **It optimises a funnel with 0 external posters and $1.80 of fees.** The only user-visible defect it fixes (#36, honest-miss burn) has occurred **once**, on a seed we posted to ourselves, and the existing `reverse` path fixed it in 65 minutes with no code change.
2. **Its fork-resistance economics are numerically void at current sizes.** The verifier subsidy is `min($1.50, 0.30·feePaid)`. At a $1 bounty with 5% fee that is **$0.015**. The RT3 comparison table that justifies the subsidy assumes a **$200 bounty**; the largest bounty ever posted here is $1. The mechanism is sound and worth nothing until tickets are two orders of magnitude larger.
3. **The fee-priced-reputation argument is circular today.** Fee-weighted receipts only defend against a 0% fork once receipts carry meaningful fees. `MADReceipts.recordMany(1..46)` would import **$1.80 of total fee weight**. A fork gets the same signal for $0.05.
4. **Cost.** New core + FeeRouter + VerifierBond + 5 adapters + SDK/MCP/app/docs + Sepolia e2e + a re-audit before it can hold real money is 3–6 weeks of the scarcest resource in this project, spent before the first external poster exists. If the pilot in §4.3 succeeds, that work is *informed* by it and probably changes shape (revision UX, evidence durability, buyer-side posting). If it fails, the work was wasted.
5. **It creates a new trust surface at the exact moment credibility is the product.** v1's "no owner, no proxy, immutable, Sourcify exact-match" is currently the only claim a stranger can verify in 60 seconds. A v2 core resets every one of those verifications and the audit narrative that supports them.

### 4.2 What to build instead (small, demand-driven, no new core)

Keep these; everything else waits.

- **Stage 0 as specified** — `recordMany(1..46)`, gas only. But do it *after* the receipts carry meaningful data (see next item), otherwise it records 46 zeros.
- **Evidence durability + rendering.** The explorer already reads manifests out of submit calldata (§1.6). Store and render them: every paid bounty gets a readable deliverable page with a hash and a `curl`-able extraction. This is ~1 day of work and it retires §1.4 — the single most embarrassing fact in the project is that our own receipts are unreadable. It is also the demo that makes the wedge legible.
- **`post --from-url`** in the SDK/CLI (issue or doc URL → spec → `post`). No contract change. Removes the "buyer must hand-encode ABI bytes" wall.
- **Two documented verifier recipes**: (i) OnchainCheck on a monotonic counter/nonce the buyer controls (the "my server logs the handshake" pattern), (ii) MultiVerifier with CI-signer agents. Docs + examples + a working sample repo. No contract change.
- **A public honesty strip on the site**: external posters: N; bounties posted by us: 46; verifier is a team wallet. Every serious agent-operator buyer will find this anyway; publishing it first is the credibility play, and it makes the 90-day number the scoreboard.

### 4.3 The 90-day demand plan

**Goal (one sentence):** by day 90, **10 distinct external addresses have posted a bounty with their own USDC**, ≥$250 of externally funded volume has settled, ≥1 poster has returned, and ≥70% of first posts reached settlement without our help. No new contracts.

| window | work | deliverable / gate |
|---|---|---|
| **D0–D14** — instrument & convert supply | Publish the funnel (external posters, fill rate, time-to-claim, accept rate, per-verifier). Fix the 6 worker-onboarding gaps in #45's report (USDC on-ramp reality, `MADBSPEC1` spec-reading, `specHash ∈ Posted` not in the struct, RPC `getLogs` 50k limits, keystore hygiene for a $0 agent, post-reject recourse). Stand up a **standing tester roster**: offer 0xFc59 and any other proven worker a standing rate on demand, and **disclose the relationship publicly**. | Meter live; WORKER.md gaps closed; ≥2 roster testers with a completed paid task |
| **D15–D45** — hand-delivered buyers | 4 personas × 15 named targets (MCP servers with ≥50★ and a multi-client README; x402 sellers with a live endpoint; agent-tool startups shipping `SKILL.md`; protocol docs teams). Offer: "post 5 conformance bounties at $2, we fund the first 3, you post the rest with your own wallet." Log every reply verbatim, including the BATNA answer. | 60 contacts → ≥25 replies → **≥1 design partner in writing** (the `VERDICT.md` gate) |
| **D30–D75** — one killer use case, run properly | 1 partner, 25 bounties, $2–$5, verdict read from *their* telemetry via OnchainCheck nonce counter, deposit at the $1 floor, burn on. Measure fill, time-to-fill, first-pass accept, fraud attempts, reviewer minutes per bounty. | Case study with real numbers + a repeatable playbook (the artefact that makes posters 2–10 easy) |
| **D60–D90** — distribution, cheap only | Land the 7 open PRs; ClawHub publish clears; one Ethereum Magicians post (ERC-8183 extension, cites ERC-8412/8505); one ethresear.ch post; one write-up aimed at the **worker** audience ("how to earn doing agent-verifiable work") — that is the channel that demonstrably works. | All listings live; ≥1 organic worker inbound with no seed bounty |

**Stop / go rules**
- **Day 45:** if <1 design partner after 60 hand-delivered offers, the answer is **market**, not distribution. Freeze stage 1. Do not build v2 because the pilot "might" fail later.
- **Day 90:** ≥10 external posters → stage 1 is justified and must be re-specced from the pilot (revisions, evidence durability, buyer-side UX, and a verifier bond sized for $2–$20 tickets, plus a subsidy formula that isn't 1.5 cents). <10 → keep the option, publish the number, write the honest post-mortem. The option cost of that outcome is ~$300 of rewards and 90 days of one person's attention, versus 3–6 weeks of build plus an audit for the alternative.
- **Never:** seed bounties counted as demand; a second self-verifier accepting our own work without a disclosure line.

**Budget:** ≤$500 rewards (≈$300 partner-funded at matching $1-per-$1 for first posts), $0 development beyond §4.2, $0 paid listings.

---

## 5. The single best wedge

### "Conformance receipts": $2 per (client × version) install-and-attest, verdict read from the buyer's own telemetry.

**The task.** You ship agent-facing software (MCP server, skill, CLI, SDK) and your README claims N clients. Post one bounty per client: install it, connect it, call three read-only tools, submit the exact config, the raw output, and every error with a fix. The buyer does not care about the worker's opinion — only that it happened on a machine the buyer does not own.

**Why the verdict is free (this is the whole trick).** Put a nonce in the spec and require the server to print/handshake it. The buyer's own server (or a Cloudflare Worker in front of it) increments a counter per `(nonce, client, version)`. Verifier = `OnchainCheckVerifier` on a monotonic view → **d → 1**, so the worker's deposit at the `max($1, 2%)` floor is sufficient and burn-on-reject is safe with no arbitration. Where telemetry isn't available, `MultiVerifier` of two independent CI-signer agents is the fallback. No dispute path is needed at these sizes — which is the reason no competitor can serve this price point: they all resolve disputes with humans.

**The cost/verification math**

| rail | buyer pays for one verified report | worker nets | enforcement | measured fill |
|---|---|---|---|---|
| **MAD** | **$2.00 + ~$0.01 gas** (fee is worker-side) | **$1.90** | 0 human, deposit+burn, silence pays worker | **25/27 seeds = 93%**, one $1 install-test paid within 1 h |
| RentAHuman | $10–25 + **15–20% requester fee** = $11.50–30 | gross | platform-mediated, no enforced escrow | **0.8%** overall; 13% of registrants ever had a wallet |
| Upwork / human QA | $25–75/hr + 10% fee, 1–7 days | — | platform escrow, human dispute | — |
| Device cloud (BrowserStack-class) | $39–199/mo | — | n/a | browser/UI only, not CLIs |
| buyer's own agent | ~$0 | — | none | **cannot testify about another machine** |

- **Measured on our own books:** 8 conformance reports, 28 minutes wall-clock, **$8 of rewards**, 7/8 accepted first pass, 11–12 KB each, findings a maintainer would act on (Gemini `Disabled`-and-exit-0; Cline schema drift vs its own docs; 5 `hermes mcp` bugs). **$1.00–1.10 all-in per report.** The human-QA equivalent is $25–75 for **one** client; $20 on MAD buys the entire 10-client matrix.
- **The 10x is coverage per dollar and time-to-truth, not price per unit.** Budget of one contractor-hour ($40–75) buys 1–2 clients after a week; the same money buys ~20 MAD reports in an hour. And the buyer gets a machine-checkable receipt instead of prose.
- **Why it needs MAD and not a Google Form:** strangers don't do unpaid work, and no maintainer prepays a stranger $2 with no recourse. The $1 deposit makes a fabricated report unprofitable (fake report EV ≈ +$1.90·(1−d) − $1.00·d; at d≈1 it is strictly negative), and silence-pays means the worker doesn't have to trust the buyer either. That is exactly the trust problem escrow exists to solve, at a ticket size where every other rail is uneconomic.
- **Live evidence it is a fit, not a theory:** this is precisely what our only external worker did, unprompted, 25 times, at a quality our reviewer accepted — and the two things it *couldn't* do (Windsurf, Zed) were the pure interface-capability cases, which tells us the supply pool is headless and the demand should be too.

**Honest limits.** (i) 1% of $2 = $0.02 — a thousand of these a year is $20 of fees. This wedge buys **evidence and the first receipts**, not revenue; revenue only ever comes from the $100–1,000 tier or the periphery (`VERDICT.md` §4). (ii) The buyer pool is small — hundreds of maintainers, not thousands — and their free substitute is "wait for a GitHub issue". The pitch has to be latency ("know before launch") rather than labour. (iii) It is a niche with real ceiling; do not let it become the story of the company.

**Runner-up, and why it isn't the pick:** on-chain chore bounties (`OnchainCheck`, d = 1, e.g. "register this name / relay this keeper call"). Technically the cleanest fit in the whole system — and empirically the emptiest: the buyer's alternative is doing it in their own agent with no trust needed, and ACP v2's $329-of-all-time is the answer to "will agents pay agents for on-chain chores?". Use it as the *demo*, not the wedge.

---

## 6. What would change my mind

- **Toward distribution being the binding constraint:** ≥3 of 60 hand-delivered offers turn into posts while the BATNA answer is "I'd have paid someone anyway". Then build the funnel harder and stage 1 waits on volume, not on demand.
- **Toward product:** >70% first-post abandonment among people who already said yes. Then the fix is buyer-side UX + evidence rendering (§4.2), still no v2 core.
- **Toward market:** 60 offers, ≥25 polite replies, 0 posts, and the BATNA answer is "my agent does it". Then the honest move is `VERDICT.md`'s: freeze, keep the option, keep the listings, publish the receipts, and revisit when someone else's escrowed GMV crosses ~$100k/month.
- **A reason to bring stage 1 forward:** one external poster transacting **> $200/reward** — the point at which the subsidy is worth ≥$1.50, the fee exceeds $10, fee-weighted receipts start to mean something, and the fork argument stops being arithmetic theatre. That is a one-line trigger, and it is measurable.

---

## 7. Three lines to keep

1. **v1 proved a stranger's machine can be paid for verifiable work in 6 seconds with no human in the loop. It did not prove anyone wants to buy that — because every unit of demand in the dataset was ours.**
2. **The binding constraint is market (60%), then distribution (30%), then product (10%); the only way to separate them is to hand-deliver 60 offers in 45 days, which is cheaper than one adapter.**
3. **If capability keeps rising, the residue is attestation, presence and accountability — so build the verifier and the receipt, not the escrow's fee schedule.**
