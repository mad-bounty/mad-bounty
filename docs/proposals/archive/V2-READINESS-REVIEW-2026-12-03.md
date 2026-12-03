> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# v2 readiness review (2026-12-03)

Every line below was checked against the repo, npm or the chain today, not recalled.

## 1. Verified state

| area | state | evidence |
|---|---|---|
| v1 core + 5 adapters | live on Base, immutable | 126/126 v1 Foundry tests, periphery 83/83, redo 50/50 |
| v1 board | 46 bounties, **1 poster (us)**, 36 Paid | `site/explorer/data.json` |
| v2 core (`MADBountyCoreV2`) | **NOT WRITTEN** | `src/v2/` has only FeeRouter + StakedPanel |
| FeeRouter | written, 15/15 tests (incl. 3 invariants, fail-on-revert) | `src/v2/FeeRouter.sol` |
| StakedPanel | written, 10/10, **dropped** (§20.1) | do not deploy |
| Game-theory pins on live core | 4/4 | `test/v2/GameTheory.t.sol` |
| Token contracts (MADToken, Genesis, LPLock, BuybackBurner) | spec only (§17) | by design: build when a gate leg is in reach |
| npm | sdk 1.1.1, mcp 1.0.0, ai-sdk 0.1.0 | still default to the 2% deposit; local main has 10% |
| r3 F-1 (SDK safety gate trusts adapter address for REFUND) | **still open** in `sdk/src/safety.ts` | REFUND is gone in v2, but v1 SDK users are exposed today |
| Audit pages on site | **none** (`site/audit/` missing) | 4 internal rounds on disk unpublished |

## 2. The v2 decision set (final, all Stephen 12-03 unless noted)

**Core**
1. REFUND removed; every reject burns.
2. Fee 500 bps max, admin `lowerFee` strictly down, locked per bounty. FeeRouter never holds the fee-admin role.
3. Deposit floor **10% of reward, no $1 floor**, poster may raise to 100%.
4. Revise rounds ≤ 3 as a sub-state of Claimed + `hardDeadline` (§6 #1–#2).
5. `everSubmitted`, revision-abandonment burns D and reopens (§6 #3).
6. `submittedAt`, `round` stored; `round` + `noteHash` in the verdict typehashes (§6 #4).
7. Storage: `feePaid`, `reversed`, `abandonedBy`, `resolvedBy` (§6 #6).
8. `funder` in Params (EIP-712 if ≠ sender) (§6 #7).
9. `post` rejects a verifier whose `core()` ≠ this (§6 #9).
10. `parentId` + `postBatch` (§6 #12): the only way above the $1,000 cap; the single most important item for GMV.
11. **New (12-03):** `asset` in Params (USDC | MAD), same token for R/D/fee; MAD fee 100% burned; set-once `mad` address.
12. **New (12-03):** `referrer` in Params → 10% of the fee in USDC.
13. Treasury = FeeRouter; settlement calls `onFee` in try/catch (USDC bounties only).

**Tokenomics** (`TOKENOMICS-v3-RND.md` §18–§21): no credit; pre-launch fees fund the LP reserve; funder earns
MAD at p₀ $0.002 (FDV $200k); launch = locked gate AND reserve ≥ $10k; early-user MAD vests 1 month; no team
top-up; utility = MAD bounties + buyback/burn; reviewer stake dropped.

**Verifier menu:** poster judges / rule check / Panel. TeeML frozen, ReExecJudge parked.

## 3. Contradictions found in the docs (fix before building)

| # | where | conflict | resolution |
|---|---|---|---|
| X-1 | V2 doc §6 #13 `escalate` + `VerifierBond` | relies on a "second core-chosen verifier" = the AI judge that is parked, and on a USDC bond nobody posts | **Drop from v2.** No working second verifier exists. Revisit with v2.1 if real disputes appear |
| X-2 | V2 doc §6 verifier-level table (levels 2–3, ReExecJudge, Verdikta, UMA) | superseded by the 3-option menu | Mark superseded; app/SDK already use the 3 options |
| X-3 | V2 doc §8 ship order stage 0c (ReExecJudge) and stage 2 (`EpochMinter`) | both dead | Replace §8 with §5 below |
| X-4 | V2 doc §9 parameter table (β, EpochMinter, 80/20, p₀ $0.01) | superseded by TOKENOMICS-v3 §18 | Banner already says NOT FINAL; add pointer to §18 |
| X-5 | V2 doc §6 header "dual deposit max(1, 2%·R)" kept unchanged | contradicts #11 (10%, no floor) | Fix the header line |
| X-6 | Panel subsidy (`SUB_BPS` in FeeRouter) assumes a "registered Panel" check | no registry exists; v1 Multi is permissionless | v2: pass `subPayee = 0` until a registry exists, or drop the subsidy. **Recommend drop for v2** (§21: Panel risk is the poster's; a subsidy invites the self-dealer to name its own sybil panel) |
| X-7 | v2 core is now "simpler than spec'd": no REFUND, no escalate, no levels | — | Good: fewer states to audit |

## 4. Still to do, in order

**A. Before writing v2 (decisions + doc hygiene, ~1 h)**
1. Confirm X-1 (drop escalate/VerifierBond) and X-6 (drop Panel subsidy).
2. Apply X-2..X-5 to the V2 doc so the spec has one answer per question.

**B. Build v2 (agent-days, not weeks)**
3. `MADBountyCoreV2.sol` — the 13 items in §2, minus X-1.
4. Adapters v2: OnchainCheck, HashReveal, Multi (Panel, with optional backup ladder = Fallback merged). Read
   stored `submittedAt`/`round` instead of deriving them.
5. `MADReceipts` v2: reads `resolvedBy`, `reversed`, `asset`; weights by USDC `feePaid` only.
6. Tests: port the v1 suite, fuzz/invariant harness (conservation per asset), every 12-02/12-03 PoC as a
   regression, fork test vs Base USDC.
7. Wire FeeRouter (`setCore` once), Sepolia deploy + e2e sweep, then mainnet.

**C. Tooling (parallel to B)**
8. SDK/MCP/ai-sdk/app: v2 ABI, `asset`, `referrer`, `postBatch`, `parentId`, revisions, 10% deposit, REFUND gone.
9. Public reject keeper cron for rule-check bounties (§21.3 #2).
10. Review watcher (`madb_review_queue`) for poster-judged bounties (§21.3 #4).
11. Claim gating via `claimAuthorizer` + MADReceipts history (§21.3 #3).
12. Rule-check pre-post safety gate (§21.3 #5).
13. **Fix r3 F-1 in the v1 SDK now** (independent of v2; v1 REFUND bounties are still postable).
14. Republish sdk/mcp/ai-sdk once 9 + 13 land.

**D. Trust (parallel)**
15. Publish the 4 internal audit rounds as `site/audit/` (Stephen 12-02 ask, still undone).
16. External AI audits (Guardix + Savant + V12, ~$350–400) **on the final v2 code**, not before.
17. New frozen manual + manualHash for v2; docs/llms/agent-card/skill sweep (REFUND: 62 files reference it).

**E. Demand (the real bottleneck — 0 external posters)**
18. Day-one $50 campaign runs on v2 (needs 50 USDC in 0xc4F8…).
19. Integrator pitch (10% referral) to MCP-client / framework maintainers once v2 is live.
20. Design-partner hunt for `postBatch` (gate leg C).

## 5. Ship order (replaces V2 doc §8)

| stage | content | gate |
|---|---|---|
| now | F-1 fix, audit pages, reject keeper on v1, deposit default republish | none |
| 1 | v2 core + adapters + FeeRouter + MADReceipts v2, Sepolia → external AI audits → mainnet | A1–A2 decided |
| 1b | day-one campaign, integrator outreach, design partner | v2 live |
| 2 | MADToken + Genesis + LPLock (+ BuybackBurner) | locked gate AND reserve ≥ $10k |
| later | v2.1 appeal path, burn-to-boost, AI judge | real disputes / ~200+ open bounties / TEE request binding |

## 6. Risks that remain after v2

- **Demand.** Zero external posters. Every token number depends on ~$50k/month of GMV after launch.
- **Liveness.** Silence pays the worker; agents vanish. Keeper + watcher reduce it, don't remove it.
- **Bribed Panel.** Not fixable on-chain; priced as poster risk + reputation.
- **Fork.** A 0%-fee fork costs ~$0.08 of gas. The moat is distribution, reputation written by the canonical
  core, and the referral income integrators lose by switching.
- **Token promise.** Pre-launch MAD allocations are a promise until the gate + reserve fire.
