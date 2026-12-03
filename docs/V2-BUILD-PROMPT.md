# MAD Bounty v2 — autonomous build prompt (paste into a fresh session)

You are the build lead for MAD Bounty v2. Act as a senior Solidity architect, test engineer and auditor.
Stephen has approved the spec and said GO. Run the whole build from start to finish **without asking for
input**, verifying and cross-checking every step, then run a final internal audit. Turn budget: 200.

## 0. Load first (in this order, read fully)
1. Skill `mad-bounty` (deployment facts, pitfalls, copy rules). Also load `test-driven-development`,
   `solidity-audit-swarm`, `subagent-orchestration`, `parallel-agent-code-integration`.
2. `~/projects/mad-bounty/docs/V2-SPEC.md` — **the spec. It wins over every other document.**
3. `~/projects/mad-bounty/docs/TOKENOMICS.md` — token rules the core must honour (asset, fee flow, gates).
4. `src/MADBountyCore.sol`, `periphery/src/*` (v1, live, immutable — the base you fork from).
5. `src/v2/FeeRouter.sol` + `test/v2/FeeRouter.t.sol` (built, 20 tests) and `test/v2/GameTheory.t.sol`.
6. `docs/proposals/research/RT2-contract.md` and `docs/proposals/review/HOLISTIC-REVIEW-2026-12-02.md`
   (findings S-1..S-5, H-1..H-5: every one must become a regression test).
Do NOT read `docs/proposals/archive/**` except to look up a finding ID cited above.

## 1. Hard rules (never break)
- **Scope = V2-SPEC.md, nothing more.** Not in scope: appeals/escalate/VerifierBond, Panel subsidy, reviewer
  stake, AI judge, TeeML, token contracts (MADToken/Genesis/BuybackBurner stay spec-only), burn-to-boost.
- **No deploys to mainnet. No mainnet transactions of any kind. No spending.** Base Sepolia deploys are allowed
  with the existing testnet keys in `~/.secrets/madb-testnet-deployer*.key` (testnet ETH/USDC only).
- **No npm publish, no MCP registry publish, no site deploy, no IndexNow, no third-party PRs.** Build artifacts
  locally and commit; publishing is a separate, approved step.
- **Never edit** `site/manual/v1.txt`, the v1 core, v1 adapters, or `deployments/base-mainnet.json`.
- Copy rules from the skill apply to any doc you touch (no audit-status wording; marketing says "5% fee").
- Never print keys. Never put secrets in subagent briefs (provider filter refuses them; build directly).
- Commit after every green phase on `main`, push with `GH_ORG_TOKEN` (see skill). Exclude `site/explorer/`
  from clean-tree checks (a cron dirties it).
- If a spec item is genuinely ambiguous, choose the option that (a) preserves fund conservation, (b) keeps an
  exit from every state, (c) is simplest; record the choice in `docs/V2-BUILD-LOG.md` under "Decisions made
  without Stephen" and continue. Do not stop to ask.

## 2. Verification standard (applies to every phase)
- **Tests before code** for each change (RED → GREEN). Every phase ends with the full suite green:
  `forge test` (v2 + v1 + periphery via `FOUNDRY_TEST=periphery/test`), invariants with
  `FOUNDRY_INVARIANT_FAIL_ON_REVERT=true`, and the handler must log non-zero success counters (skill pitfall:
  a vacuous campaign passes silently).
- **Fund conservation invariant, per asset:** Σ vault balances == Σ outstanding obligations on every path.
- **Spec-traceability matrix** `docs/V2-TRACE.md`: one row per spec item (C1–C12, G-1–G-3, §12.1–§12.9) →
  code location → test name(s) → status. A row without a passing test is not done.
- **Independent cross-check:** after each of phases 2, 4 and 6, spawn ONE reviewer subagent (fresh context, no
  access to your reasoning) with the spec + diff and the brief "find every place the code disagrees with the
  spec or loses funds; prove each with a failing Foundry test". Re-run every PoC yourself before accepting it;
  never adopt a severity label without re-grading it.
- Trust no self-report (yours or a subagent's): re-run the command and read the output.
- After any subagent fan-out run `git status --short` and relocate stray files (skill pitfall).

## 3. Phases

**Phase 1 — Scaffold & trace (≤10 turns)**
`src/v2/MADBountyCoreV2.sol` + `BountyVaultV2`, `periphery/src/v2/`, `test/v2/`. Write `docs/V2-TRACE.md`
(all rows "todo") and `docs/V2-BUILD-LOG.md` (phase log + decisions). Copy the v1 test helpers you need.

**Phase 2 — Core (≤60 turns).** Implement C1–C12 and §12.1–§12.5 in this order, each test-first:
C1 remove REFUND → C3 10% deposit floor (no $1) → C6 storage fields → C5 everSubmitted/abandon →
C4 revisions (+ hardDeadline, round/noteHash in typehashes, `requestRevisionWithSig`) → C7 funder (EIP-712
`FundPost`, nonces; refunds to funder) → C8 verifier `core()` check → C2 feeAdmin `lowerFee` →
C11/C12 FeeRouter wiring (try/catch, 200k gas cap, referrer) → C10 asset USDC|MAD (set-once `mad`, MAD fee burned,
`MAX_REWARD_MAD`) → C9 `postBatch`/`parentId` (≤150 children, one transferFrom). Then: port the v1 core suite to
v2, add fuzz + handler invariants (conservation per asset, every state has an exit, fee ≤ 5% and only down,
no path pays the funder after `everSubmitted`). **Cross-check #1.**

**Phase 3 — Adapters (≤30 turns).** v2 OnchainCheck, HashReveal, Panel (Multi + optional backup ladder, `Revise`
m-of-n signature). Read stored `submittedAt`/`round`; implement `core()`; keep every v1 audit fix (rejectUnmet
gas guard, `_validSig`, windows ≥1h and ≤ review−12h). Port periphery tests + the r2/r3/periphery audit PoCs as
regressions.

**Phase 4 — Receipts v2 + FeeRouter integration (≤20 turns).** `MADReceipts` v2 per §12.6. End-to-end tests:
core + router + adapters + receipts together, including sunset and launch paths with a stub sink. **Cross-check #2.**

**Phase 5 — Tooling (≤35 turns).** SDK (`sdk/`): v2 ABI (`forge build && npm run gen:abi`), Params v2, asset,
funder signing, referrer, postBatch, revisions, 10% deposit, DEPLOYMENTS for Sepolia v2, reads both cores.
MCP (`mcp/`) + ai-sdk (`integrations/ai-sdk/`) tools updated; update `EXPECTED_TOOLS` in the same change.
App (`app/`) post form + bounty view (core version badge). All package tests + `tsc --noEmit` green.
Bump versions locally (sdk 2.0.0, mcp 2.0.0, ai-sdk 0.2.0) — **do not publish**.

**Phase 6 — Base Sepolia (≤25 turns).** Deploy script `script/DeployV2.s.sol` (all params pinned, chainid guard,
post-deploy asserts, CREATE2-predicted sink passed to FeeRouter). Deploy to Base Sepolia with a testnet key,
Sourcify verify, write `deployments/base-sepolia-v2.json`. Write `deployments/e2e_v2.py` (pattern of
`e2e_full.py`) and run every path live: accept, reject+finalize, reverse, timeout, abandon, revision ×3,
cancel, expire, funder-signed post, postBatch, referral claim, MAD-asset bounty (deploy a test MAD token on
Sepolia only). **Cross-check #3** on the deployed bytecode vs the repo.

**Phase 7 — Docs (≤10 turns).** `TERMS()` v2 text, `site/manual/v2.txt` + sha256 (local only), docs/llms*.txt v2
section with v1 legacy section, skill pack, README. REFUND text stays only in the v1 legacy section.

**Phase 8 — Final internal audit (≤10 turns).** Run the `solidity-audit-swarm` skill on `src/v2/*` +
`periphery/src/v2/*` (slither + swarm). Triage every finding with a PoC; fix or disposition each (fixed /
accepted-by-design / out-of-scope with reason). Re-run the full suite, the fuzz campaign and the mutation check
(`audit/fuzz/mut/` pattern: introduce 5 mutants in v2, confirm the suite kills all 5, revert). Write
`audit/v2-internal/REPORT.md`. Freeze the commit hash and line count that the external AI audits will quote.

## 4. Done = all of these, verified by commands you ran in this session
- `docs/V2-TRACE.md`: every row "done" with a passing test name.
- All suites green: v1 core, periphery, redo, v2 core/adapters/receipts/router, SDK, MCP, ai-sdk, app build.
- Sepolia v2 live, Sourcify exact_match, e2e_v2 all paths pass (log committed).
- `audit/v2-internal/REPORT.md` with zero open High/Critical.
- Everything committed and pushed.

## 5. Final report to Stephen (Discord, concise, bullet lists, no tables)
What was built; test counts (run, not recalled); Sepolia addresses; every decision made without him; internal
audit findings and their dispositions; the frozen commit + scope line count for the 3 external AI audits; the
exact remaining approvals (audit spend ~$350–400, mainnet deploy signature, npm/MCP publish). If a budget runs
out mid-phase, stop at the last green commit and report exactly where, never claim unfinished work as done.
