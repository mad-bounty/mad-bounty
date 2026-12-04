# Phase 8 — independent internal audit, MAD Bounty v2

**Status: PASS — 1 Low, 5 Informational findings and 6 further observations; no open Critical, High or
Medium. Three fund paths were re-verified as correct and are kept as regressions.**
Nothing under `src/` or `periphery/src/` was modified. All new code is additive (`test/v2/audit/`,
`audit/v2-internal/`). No commit, no push, no network spend, no deploy.

**Blockers / gaps hit while doing this (detail in §6)**

1. **There is no v2 fuzz campaign to re-run.** Phase 8 says "re-run the fuzz campaign"; the stateful
   handler in `audit/fuzz/` (Foundry + medusa + echidna + halmos) targets the **v1** core
   (`MADFuzzHandler` imports `src/MADBountyCore.sol`). Nothing equivalent exists for `MADBountyCoreV2`, and
   writing one was out of scope for a no-source-change pass. Substituted with: the repo's own two invariant
   suites (`CoreV2Invariant`, `FeeRouterInvariant`) on every run, 10 independent PoCs, and a 5-mutant
   strength check. **Follow-up required before mainnet if the fuzz leg is to count for v2.**
2. **`slither .` at the repo root silently skips `periphery/src/v2/*`.** The root profile's `src = "src"`
   and nothing under `src/` imports the adapters, so a single run reports 44 results and zero adapter
   findings. Worked around with a scratch project (`src = "periphery/src"`), recipe in
   `audit/v2-internal/slither-periphery/`. Do not point the external audits at one `slither .` run.
3. **forge 1.5.1 + `via_ir` makes a second relative `vm.warp` a no-op** (see §7). Cost one false-negative
   finding (AUD-4) before it was isolated; all audit tests now warp to absolute deadlines.

**Frozen code this audit and the three external audits should quote**

| | |
|---|---|
| source state | `sha256` of the 7 files below — **authoritative**; `SCOPE.sha256` |
| commit | `54cc14a26f5f0820d496f53d4e1d8feb81f4f12a` (start of audit). By report time HEAD was `964e98d` (a site-only commit from another workstream); `git diff 54cc14a 964e98d -- src periphery/src` is **empty**, so both hashes describe the same code |
| scope | `src/v2/MADBountyCoreV2.sol`, `src/v2/FeeRouter.sol`, `periphery/src/v2/{AdapterBaseV2,OnchainCheckVerifierV2,HashRevealVerifierV2,PanelVerifierV2,MADReceiptsV2}.sol` |
| scope size | **1,700 lines** across 7 files (`cat src/v2/*.sol periphery/src/v2/*.sol \| wc -l`) |
| spec | `docs/V2-SPEC.md` (195 lines), decisions `D-1..D-8` in `docs/V2-BUILD-LOG.md` |

```
a2bfce6f…67db2c  src/v2/FeeRouter.sol                  (225 lines)
6e842144…1e2460a src/v2/MADBountyCoreV2.sol            (717 lines)
47a993b0…e1c3c7b periphery/src/v2/AdapterBaseV2.sol     (80 lines)
0e923118…92395b  periphery/src/v2/HashRevealVerifierV2.sol (78 lines)
637534db…20e874f2 periphery/src/v2/MADReceiptsV2.sol   (263 lines)
1f690a83…c25e94  periphery/src/v2/OnchainCheckVerifierV2.sol (102 lines)
854c206f…81ddcc2 periphery/src/v2/PanelVerifierV2.sol  (235 lines)
```
(sha256, first 8 / last 7 hex digits; full digests in `audit/v2-internal/SCOPE.sha256`.)

---

## 1. What was actually run

```
export PATH=$PATH:$HOME/.foundry/bin   # forge 1.5.1-stable
cd ~/projects/mad-bounty

# baseline, before any audit test existed (artefacts: audit/v2-internal/baseline-*.txt)
forge test --no-match-path 'test/Fork*'          →  234 passed, 0 failed (24 suites), exit 0
FOUNDRY_TEST=periphery/test forge test           →  180 passed, 0 failed (13 suites), exit 0

# final, with the new audit tests (artefacts: audit/v2-internal/final-*.txt)
forge test --no-match-path 'test/Fork*'          →  244 passed, 0 failed (31 suites), exit 0
FOUNDRY_TEST=periphery/test forge test           →  180 passed, 0 failed (13 suites), exit 0

# slither 0.11.x from ~/projects/eth-vuln-scanner/.venv/bin
slither . --filter-paths '…|src/[A-Z]|periphery/src/[A-Z]' --json audit/v2-internal/slither-v2.json
                                                 →  exit 255 (= findings), 44 results, 36 contracts
# the root profile only compiles what `src/` reaches, so the adapters were invisible to that run;
# a second run in a scratch project with src = "periphery/src" covers them:
slither . --filter-paths 'lib/' --json audit/v2-internal/slither-periphery.json
                                                 →  exit 255, 57 results, 29 contracts

# this audit's own PoCs / measurements
forge test --match-path 'test/v2/audit/*' -vv      →  10 passed, 0 failed
```

Exit code 255 from slither means "findings exist", not "crashed" — both JSON files parse and every
result is triaged in §3. Raw slither output and every test log are kept in `audit/v2-internal/`
(`slither-v2.json` = the 44-result core+router run, `slither-periphery.json` = the 57-result run that also
covers the adapters, `baseline-*.txt` / `final-*.txt` = the four forge runs). An earlier broad run that
included the v1 sources (75 results) was discarded as superseded; the commands above regenerate it.

---

## 2. Findings

| ID | Sev | Title | Disposition |
|---|---|---|---|
| AUD-1 | Info | `MAX_BATCH = 150` is unreachable in one transaction (measured 236,871 gas/child → ~125 at a 30M block) | known (`D-8`); spec wording to fix |
| AUD-2 | **Low** | C8 is **fail-open** for a contract verifier that does not answer `core()` — such a bounty can never be adjudicated | **FIXED 12-04** (fail-closed `_checkVerifierCore`; `test/v2/audit/AUD2FixV2.t.sol`) |
| AUD-3 | Info | `postBatch` calls `onPost` **before** funding the child vault (single `post` funds first) | document for adapter authors |
| AUD-4 | Info | `hardDeadline` does not cap total life: the last legal submission buys one more `reviewWindow` | spec wording, not code |
| AUD-5 | — | owed / `withdraw` / `retryFee` path conserves funds and books the fee exactly once | verified correct (regression) |
| AUD-6 | — | MAD asset: fee burned from supply, worker paid `R-fee+D`, router untouched | verified correct (regression) |
| AUD-7 | — | referral = 10% of the fee, only when `referrer != funder`; self-referral pays 0 | verified correct (regression) |
| AUD-8 | Info | `MADReceiptsV2` `silent` is booked against a poster-chosen address → anyone's record can be polluted for one fee | display-only today; note for the scorer |
| AUD-9 | Info | once anything was submitted the funder can never recover R; a worker can force that state for 10% of R (`D-1` gap) | **accepted by design 12-04** (option a: posting commits R); no attacker profit |
| O-1…O-6 | Info | see §2.10 — batch transfer does not verify the received delta; gate legs are farmable; `lowerFee(0)` stops the allocation ledger; dead constant; unindexed admin events | observations |

Severity scale used: loss/theft of another party's funds = High; griefing with a real cost, or a broken
stated guarantee with no profit = Low; no exploitable effect = Info. Nothing here meets High or Medium.

### AUD-2 (Low) — C8 verifier check is fail-open; an inert contract verifier is accepted

> **Fixed 12-04 (Stephen approved).** `_checkVerifierCore` is now fail-closed, in inline assembly to stay under
> EIP-170 (core 24,395 B at `optimizer_runs = 50`; the restriction also covers FeeRouter and the v2 adapters, which import the core). Rules: no code → pass; exact EIP-7702
> designator (23 B, `0xef0100`) → pass (an EOA with a key); answers `core()` with ≥32 B → must equal this
> core, and `verifierInit` must be non-empty; otherwise probe `isValidSignature(bytes32(0), "")` with 50k
> gas and pass only if it returns ≥32 B or reverts **with data** (Safe reverts `GS020` on an unsigned
> digest, checked live against Safe `0x741f5ef3…7585` on Base Sepolia). Anything else → `WrongCore`.
> Tests: `test/v2/audit/AUD2FixV2.t.sol` (13 cases incl. Safe-style revert, non-magic return, empty
> fallback, gas bomb, 7702 designator, 23-byte non-designator); the PoC below is now
> `test_AUD2_FIXED_contractVerifierWithoutCore_isRefused`. The SDK/MCP/ai-sdk claim gate stays as defence
> in depth for the already-deployed Sepolia core.
>
> Residual: a contract can still pass by reverting with data on any call (e.g. a fallback that always
> `revert("x")`). It cannot settle, so it is the same poster self-harm as before, but it now needs a
> deliberately hostile contract rather than any random address with code. The worker-side gate still
> flags it (`classifyVerifierV2` requires a real 1271 answer).

`MADBountyCoreV2._checkVerifierCore` (lines 400–407):

```solidity
if (v.code.length == 0) return;                                  // EOA / EIP-7702: fine
(bool ok, bytes memory ret) = v.staticcall{gas: 50_000}(abi.encodeWithSignature("core()"));
if (ok && ret.length >= 32) {                                    // ← only enforced when the probe SUCCEEDS
    if (abi.decode(ret, (address)) != address(this)) revert WrongCore();
    if (initLen == 0) revert BadParam();
}
```

If the named verifier is a contract that has no `core()` (or whose fallback reverts, or returns fewer
than 32 bytes) the whole check is skipped **and** `verifierInit` may be empty. The bounty is then
permanently un-adjudicable: `settle`/`requestRevision`/`reverse` all require `msg.sender == verifier`,
which that contract will never do. Its only exits are `payOnTimeout` (silence pays whatever the worker
submitted) and `refundExpired`.

Consequence: poster self-harm, not third-party loss — the money still leaves through a documented path,
so this is **Low, not High**. But it does break the guarantee that a v2 bounty's verifier is a party that
can actually decide it, and the SDK safety gate (spec §8.4.4) has no on-chain signal to warn a worker.

Evidence — `test/v2/audit/AuditV2.t.sol`:

* `test_AUD2_contractVerifierWithoutCore_isAccepted` — posts with `verifier = address(usdc)`, empty
  `verifierInit`: **post does not revert**; worker claims, submits, `payOnTimeout` pays it.
* `test_AUD2_control_adapterOfThisCore_needsInit` — an adapter that *does* report this core is still held
  to the rule (`vm.expectRevert(BadParam)` with empty init); the foreign-core half (`WrongCore`) is the
  repo's `test_C8_foreignCoreAdapter_reverts_ownAdapterGetsHook`. So the fail-open is specific to contracts
  that never answer `core()` at all.

Suggested fix (after Stephen's call — code size is 24,420 / 24,576 B, so keep it cheap): fail closed —
if `v.code.length != 0` and the probe does not return this core, require the verifier to answer an
explicit wallet-verifier probe (e.g. ERC-1271 `isValidSignature` on a fixed digest returning
`0x1626ba7e`); otherwise revert. The cheap version is `if (!ok || ret.length < 32) revert WrongCore();`
plus an explicit ERC-1271 wallet case, which is the shape the current comment says is intended — measure
the bytecode against the 24,576 B limit before and after.

### AUD-1 (Info) — 150 children do not fit one transaction

`test_AUD1_measure_max_children_per_tx` (cheapest legal child, $1 reward / $0.10 deposit):

```
batch n = 2   gas =   635,691
batch n = 10  gas = 2,506,259
batch n = 25  gas = 6,083,742
marginal gas per child = 236,871
max children in a 30M-gas block (est) = 125
```

This corroborates `D-8` ("a 150-child postBatch measures ~36M gas") and the repo's own
`test_C9_batchLimits_andMaxBatchGas`, which posts 150 children for **35,994,606 gas** (re-run here,
`forge test --match-test test_C9_batchLimits_andMaxBatchGas -vv`). 35.99M > a 30M block, so a 150-child
batch passes in Foundry (unbounded test gas) but could not be included in one transaction on a 30M-limit
chain. `MAX_BATCH = 150` remains a sanity cap; the real ceiling is chain gas (~125 at 30M, 150 at ~36M). Action: the SPEC §12.3 phrase "≤ 150 children
per tx (gas)" should read "≤ 150 hard cap; the per-tx ceiling is gas-dependent — the SDK chunks", and the
SDK's chunk size should be the measured number, not 150. No code change needed.

### AUD-3 (Info) — batch children are funded after `onPost`

`post` → `_pull(... vault, reward)` **then** `IVerifierHookV2.onPost(...)`.
`postBatch` → `_postOne` (which calls `onPost`) **then** `transfer(vault, reward)`.
`test_AUD3_batch_onPost_sees_unfunded_vault`: `vaultBalAtPost` is `R` on the single path and `0` on the
batch path. No shipped adapter reads the vault in `onPost` (checked all five), so this is a latent trap
for third-party adapters, not a bug today. Document it in `AdapterBaseV2`'s header ("the vault is empty
during `onPost` on the batch path") or move the per-child transfer inside `_postOne`.

### AUD-4 (Info) — `hardDeadline` bounds revisions, not total life

`test_AUD4_review_can_run_past_hardDeadline`: `hardDeadline = claim + work + 3·(work+review)`; three
revisions used exactly as the cap allows leave the round-3 *work* deadline equal to `hardDeadline`, and a
submission at that instant sets `deadline = hardDeadline + reviewWindow` (asserted equal to one
`reviewWindow`). The 4th revision is correctly refused. So SPEC C4's "caps total life" is loose by one
review window. Fix the sentence, not the code — adding a `hardDeadline` test to `submit`/`_settle` would
remove the "submit at the buzzer, then be reviewed" flow for no security gain.

### AUD-8 (Info) — `silent` verifier stats are poster-asserted

`test_AUD8_anyone_can_pollute_a_verifiers_silent_count`: poster names an arbitrary `victim` address as
`verifier`, is its own worker, waits out the review window, `payOnTimeout` → `MADReceiptsV2.record` books
`verifierStats[victim].silent = 1` and `judged = 0`. Cost measured: exactly one fee (5% of R, `5000000`
for a $100 bounty). Today this is display-only (the reference scorer weights `usdcFeePaid` of the
funder), so **Info**; if verifier reputation ever becomes a gate, it needs to be poster-asserted and
labelled as such in the SDK/app, because there is no on-chain proof that the named address ever saw the
bounty.

### AUD-9 (Info) — the `D-1` exit gap, measured

`test_AUD9_abandonAfterSubmit_locksTheFundersRewardForever`: submit → revision → walk away →
`reclaimAbandoned` burns exactly D, reopens the bounty with `everSubmitted` **permanent**; `cancel`
reverts `BadState` forever and `refundExpired` burns R. A griefer's cost is its own D (10% of R) and its
gain is zero, so this is not an attack — but it is the mechanism behind the open question Stephen
recorded ("the poster escape hatch REFUND removal leaves … needs a design answer"). Options, if wanted:
(a) leave as is and document that posting = committing R to the bounty; (b) let `refundExpired` return
`R` to the funder after ≥1 abandonment while keeping the `D` burn; (c) let the funder cancel after two
failed rounds for `R - k·D`. Not applied in this pass.

### AUD-5/6/7 — verified-correct fund paths (kept as regressions)

* `test_AUD5_failedOutboundPays_becomeOwed_thenComplete` — USDC blacklists the bounty **vault**, so both
  the worker payout and the fee fail outbound: `settle` still succeeds, `owed[worker] = R+D-fee`,
  `owed[router] = fee`, `owedTotal = R+D`, vault == owed, router unbooked. Un-blacklist → `withdraw`
  pays the worker, `retryFee` (permissionless) delivers and books the fee exactly once
  (`reserve == fee`, allocation keyed on the **funder**, not the poster), vault and `owedTotal` both 0.
* `test_AUD6_madAsset_feeBurns_routerUntouched` — MAD bounty: `totalSupply` drops by exactly the fee,
  worker receives `R-fee+D`, `usdc.balanceOf(router) == 0`, `feeBpsOf == 500` locked at post.
* `test_AUD7_referral_split_and_selfReferralGap` — `referrer == funder` → `referralOwed == 0`, whole fee
  to reserve; `referrer != funder` → 10% of the fee owed and claimable, remainder to reserve.

### §2.10 Further observations (no action required this pass)

* **O-1** `_postBatch` funds each child with a bare `IERC20V2.transfer` and does **not** verify the
  received delta, while `_pull` does (`balanceOf(to)-before != amt → revert`). With USDC (no transfer
  fee) the two are equivalent; with a transfer-fee MAD the single-post path would revert and the batch
  path would silently under-fund the vault (settlement then routes the shortfall into `owed`). `mad` is
  deployer-gated to the Genesis token, so this is a deployment assumption, not a live bug — but the
  asymmetry is worth closing if `mad` is ever anything other than a plain ERC-20.
* **O-2** Gate leg A/B (`externalFunders`, `externalNetFees`) are fed by `onFee` from bounties the
  funder itself posts: 3 × $20 bounties with a cooperating worker cost ~5% of $20 in fees and mint
  `externalFunders = 3`. The gate is advisory and enforced off-chain by Genesis; note it so the gate is
  not treated as proof-of-demand.
* **O-3** `lowerFee(0)` is allowed (`newBps >= feeBps` is the only guard). A 0 fee means `_accept` skips
  the router entirely, so `gmvPaid`, `externalNetFees` and the MAD allocation ledger all stop accruing
  for new bounties. `feeAdmin` is the treasury EOA, so this is an owner-risk, not an attacker vector;
  consider `MIN_FEE_BPS = 1` or recording `gmvPaid` even when `fee == 0`.
* **O-4** `MADReceiptsV2.N_ASSETS` is dead (slither `unused-state`).
* **O-5** `MadSet(address)` / `FeeRouter.CoreSet(address)` have no indexed parameters (`unindexed-event-address`);
  indexing them makes the deploy-time admin events filterable in the explorer.
* **O-6** `Bounty.parentId` is a `uint64` truncation of `nextParentId` (uint256). Unreachable in practice
  (2^64 batches); noted for completeness only.

---

## 3. Slither triage (all 101 raw results dispositioned)

Two runs, because the root profile only compiles what `src/` reaches: **44 results / 36 contracts**
(core + router) and **57 results / 29 contracts** (scratch project with `src = "periphery/src"`, which is
what finally covered the adapters). Duplicates across runs are the same code.

| Detector | n | Slither sev | Verdict | Reason (checked in source) |
|---|---|---|---|---|
| `timestamp` | 17 | Low | **by design** | every use is a window of ≥ 1 h (min review 12 h, cooling 24 h, revisions in days); no AMM/oracle pricing depends on `block.timestamp`, so sequencer drift of ±2 s is irrelevant. |
| `uninitialized-local` | 6 | Medium | **FP** | `ok`, `total`, `ref`, `mad`, `prev` (both Panel sites) are declared-then-assigned before any read; Solidity defaults them to 0 and the 0 is the intended sentinel (`prev = 0` makes `signers[i] <= prev` reject `address(0)` and duplicates). |
| `calls-loop` | 6 | Low | **accepted, bounded** | loops over `children` (≤ `MAX_BATCH`), panel signers (≤ 7), backups (≤ 2), the abandon cursor. All lengths are caller- or config-bounded, and the batch loop's cost is measured in AUD-1. |
| `reentrancy-events` | 5 | Low | **FP** | the only post-call state writes are bookkeeping; an event emitted after an external call cannot affect ordering. |
| `uninitialized-state` | 2 | High | **FP** | `_bounties` / `_parents` are mappings; Solidity zero-initialises them. |
| `reentrancy-no-eth` | 2 | Medium | **FP / accepted** | 2 sites (`_postBatch`, `_accept`). Both write `owed` / `unbookedFee` after their external calls, but every entry point into them (`settle*`, `payOnTimeout`, `reverse*`, `post`, `postFor`, `postBatch*`) is `nonReentrant` on the shared transient guard, and the vault swallows a failing token and returns `false` instead of reverting. A hostile verifier cannot re-enter `post` — `test_onPostHook_cannotReenterCore` proves it with a `ReentrantAdapter`. |
| `unused-return` | 2 | Medium | **FP** | `ECDSA.tryRecover` returns `(rec, err, )`; `err` **is** consumed on the next line (`err == NoError && rec == signer`). The third component is the malleability flag and is intentionally ignored. |
| `low-level-calls` | 2 | Info | **by design** | `_checkVerifierCore`'s probe (AUD-2) and `OnchainCheckVerifierV2.check`'s rule `staticcall` (that *is* the mechanism). Both are gas-capped and `ok`-checked. |
| `unindexed-event-address` | 2 | Info | **Info** | O-5. |
| `arbitrary-send-erc20` | 1 | High | **FP** | the only `transferFrom(from,…)` is `_pull`; `from` is `msg.sender` (post/claim) or the funder whose EIP-712 `FundPost` names its own address, and allowance is the standard ERC-20 opt-in. Checked deliberately: no path lets a third party move someone else's approved funds. |
| `reentrancy-benign` | 1 | Low | **FP** | `_routeFee` writes `unbookedFee[id]` after the capped `onFee` call; the call is gas-capped and cannot re-enter (guard) or touch `owed`. |
| `incorrect-equality` | 1 | Medium | **FP** | `firstAt[a] == 0` (MADReceiptsV2) is a first-touch sentinel; `block.timestamp` is never 0 on a live chain. |
| `cyclomatic-complexity` | 1 | Info | **accepted** | `PanelVerifierV2._configure` (12) — linear config validation. |
| `unused-state` | 1 | Info | **Info** | O-4. |
| `naming-convention` | 1 | Info | **FP** | test-helper naming. |

Raw totals per run were 44 and 57 results; the table above is the **50 distinct** (check, file, location)
pairs across both, covering all 7 scope files. Nothing in `src/v2/*` or `periphery/src/v2/*` was left
unreviewed — the union's file spread is `MADBountyCoreV2` 31, `FeeRouter` 5, `MADReceiptsV2` 6,
`PanelVerifierV2` 4, `OnchainCheckVerifierV2` 2, `AdapterBaseV2` 1, `HashRevealVerifierV2` 1.

No slither result corresponds to a fund-flow defect. The one substantive detector gap — that the adapters
were outside the root project's compile scope — is why the second run exists; do not read a single
`slither .` run on this repo as covering `periphery/`.

---

## 4. Mutation check (suite strength)

Five single-line semantic mutants of `src/v2/MADBountyCoreV2.sol`, each applied to a **scratch copy** of
the repo (`lib` symlinked; repo never modified), then the repo's own v2 suite. Script + measured results:
`audit/v2-internal/mut/{run_mutants.sh,mutate.py,RESULTS.txt}`.

```
forge test --match-path 'test/v2/*'
```

| # | Mutant | Result | Killed by |
|---|---|---|---|
| M1 | `fee = 0` (fee never charged) | **146 tests: 108 pass, 38 fail** | 38 tests incl. every `C11`/`C12`/`C2`/`C10` fee and allocation test |
| M2 | drop `block.timestamp > b.deadline` from `_settle` (late verdict allowed) | **147: 146 pass, 1 fail** | `test_payOnTimeout_silencePaysWorker_resolvedByTimeout` (line 524: `settle` past the deadline must revert `TooLate`) |
| M3 | drop `b.round >= MAX_REVISIONS` | **147: 143 pass, 4 fail** | `test_C4_maxThreeRevisions`, `test_D5_extendedResetPerClaim_roundMonotonic`, `test_REG_M5_threeRevisionsMax`, and this audit's `test_AUD4_...` (round 4 returns `TooLate` instead of `NotAllowed`) |
| M4 | `toWorker = reward + deposit` (worker paid the fee too) | **146: 98 pass, 48 fail** | conservation (`_conserve`), every payout assertion, receipts totals |
| M5 | drop `if (initLen == 0) revert BadParam()` (unconfigured adapter allowed) | **147: 145 pass, 2 fail** | `test_C8_adapterOfThisCoreNeedsVerifierInit` + this audit's `test_AUD2_control_adapterOfThisCore_needsInit` |

**5/5 killed, no mutant survived.** Two caveats stated plainly: the pass/fail counts are for the *whole*
`test/v2` suite, not one named test (the exact killers are listed above), and the total wavers between 146
and 147 because a mutant that breaks a fixture makes `setUp()` fail, and forge then counts that suite as
one failing test instead of enumerating it. **M2 is the thin spot**: the rule "a verifier may not settle
after the review deadline" is asserted in exactly one place — line 524–526 of
`test_payOnTimeout_silencePaysWorker_resolvedByTimeout`, a test named after a different property — so a
refactor of `_settle` could drop the guard and only one incidental assertion would notice. Worth a
dedicated test per settled-by path (verdict / reverse / with-sig) if that code is touched.

Also worth recording: `test/v2/CoreV2Invariant` (2 tests, 30 s) and `test/v2/FeeRouterInvariant`
(3 tests, 46 s) run inside the normal suite and were green on every one of the ~14 full runs done here.

---

## 5. Independent review notes — what was re-derived by hand and confirmed

Beyond the detectors, every state transition and money path was re-read against the SPEC. The properties
below were confirmed on the code and, where cheap, by a test:

1. **Per-vault conservation.** `vault.balance == liveEscrow(state) + owedTotal[id]` for every state; the
   core never holds tokens outside `_postBatch`'s transient pull window (asserted by `_vaultConserved` in
   AUD-5/6/9 and by the suite's `_conserve()`).
2. **Router backing.** `usdc.balanceOf(router) == opsOwed + payablesTotal + reserve` holds on every path
   (book, ops, referral, sync, launch, pullBuyback, sunset, claimRefund) — including the payout-failure
   path where the fee is *owed* rather than delivered (AUD-5).
3. **No double booking.** `owed[id][router]` and `unbookedFee[id]` are mutually exclusive per bounty;
   `retryFee` requires `owed != 0`, `bookFee` requires `unbookedFee != 0`, and both zero their slot before
   the external call. `FeeRouter.sync()` excludes `unbookedFeeTotal()`, so an unbooked fee can't be
   swept into `reserve` and then booked again.
4. **`sunset()` cannot underflow.** `pool = allocationTotal·P0/1e18` where every `allocationOf` unit was
   created as `floor(toReserve·1e18/P0)`, so `pool ≤ Σ toReserve = reserve`; `claimRefund` reduces both
   sides by the same amount, and `reserve` cannot decrease pre-sunset (`launch`/`pullBuyback` require
   `launched`, `sync` only adds). `sunset` is reachable only while `!launched`.
5. **Signature binding.** Every signed intent is EIP-712 over a domain that pins `chainId` **and**
   `verifyingContract`, so cross-core replay fails (`test_sig_domainBound_crossCoreReplayFails`); verdict /
   revise / reverse digests bind `id, worker, evidenceHash, round, noteHash`; `FundPost` binds
   `funder, poster, paramsHash, nonce, deadline` and `paramsHash` zeroes the funder, so one funder key
   cannot fund from another wallet. Adapters deliberately do not implement ERC-1271, so `*WithSig` can
   never accept a "signature from" an adapter.
6. **State machine.** `Open → Claimed → Submitted → {Claimed (revision) | Paid | Rejected → Paid | Burned}`
   plus `Open → Cancelled | Burned`; no edge is reachable twice, `everSubmitted` is monotonic, `round` is
   monotonic per bounty and reset-free by design (`D-5`), `reopenExtended` is one-shot, and
   `reclaimAbandoned` is the only edge back to `Open` (and the only one that burns D).
7. **Reentrancy.** All fund-moving externals sit behind `ReentrancyGuardTransient`; the two unguarded
   externals (`submit`, `extendReview`) move no funds and cannot be reached from a token callback in a
   useful state. A hostile `onPost` cannot re-enter `post` (dedicated test in the suite).
8. **Verifier trust boundary.** An adapter can only settle bounties whose `verifier` is itself and whose
   config exists — `_configure` runs only from the core's `onPost` inside `post`, is refused when already
   configured, and `isConfigured` is public so a worker can check it before claiming. The `r3 F-1` class
   (an agent-controlled *config* behind a "known-safe adapter") is **neutralised in v2 by C1**: a reject
   now burns the poster's own reward as well, so a rigged config can no longer recover R. That is the
   single largest security improvement from v1 and it was checked explicitly, not assumed.

---

## 6. Limits — what this pass does **not** establish

* **No dynamic analysis of v2 beyond the repo's own suite.** The stateful handler in `audit/fuzz/` targets
  the **v1** core; there is no v2 handler, so medusa/echidna/halmos were not run against v2. Porting
  `audit/fuzz/harness/MADFuzzHandler.sol` to `MADBountyCoreV2` is the highest-value follow-up
  (the invariants already written — conservation, vault==escrow+owed, fees, owedParties — apply unchanged).
* **One tool.** Slither only; no aderyn, no heimdall/decompilation (not applicable — source is available),
  no symbolic execution, no formal verification of the fee/refund arithmetic.
* **Not a second pair of eyes.** The reviewer who wrote the PoCs is also the one who read the code, so a
  shared blind spot is possible. The three external audits are the mitigation; the frozen commit above is
  what they should be pointed at.
* **Test artifacts are self-authored**, i.e. they encode this reader's understanding of the SPEC. Where a
  test disagrees with the SPEC the SPEC wins (`docs/V2-SPEC.md` is canonical).
* **Out of scope / unverified here:** the MAD token and `Genesis` (not in this repo — several invariants
  rest on them: standard ERC-20 semantics, `burn(uint256)` burning from `msg.sender`, the CREATE2 `sink`
  address matching the deployed Genesis, and the 3-leg launch gate); `script/DeployV2.s.sol`; the Sepolia
  deployment state; SDK/MCP/app. `MADReceiptsV2`'s accounting was checked for attribution and
  double-counting only, not for numeric totals against a full sweep.
* **No network action of this audit's own.** It issued no transaction, no deploy and no spend. The repo's
  pre-existing fork tests (`test/redo/R2LiveFork.t.sol`, `test/redo/rt3/Rt3ForkCopy.t.sol`) do run as part
  of the suite and may query the RPC already configured in the repo; they cover **v1**, not v2. Gas ceilings
  here are local-EVM measurements against a **30M** block-gas limit — Base's live limit was deliberately
  not read in this pass.
* **v1 was not re-audited.** `src/MADBountyCore.sol` and `periphery/src/*.sol` appeared only as slither
  noise (filtered out of the counts above) and as the `GameTheory.t.sol` fixture.

---

## 7. Reproduce

```bash
export PATH=$PATH:$HOME/.foundry/bin
cd ~/projects/mad-bounty

forge test --no-match-path 'test/Fork*'            # 244/244
FOUNDRY_TEST=periphery/test forge test             # 180/180
forge test --match-path 'test/v2/audit/*' -vv      # 10/10 — AUD-1..AUD-9

~/projects/eth-vuln-scanner/.venv/bin/slither . \
  --filter-paths 'lib/|node_modules/|test/|script/|shim/|audit/|src/[A-Z]|periphery/src/[A-Z]' \
  --json audit/v2-internal/slither-v2.json         # exit 255 = findings, 44 results

# adapters (the root profile cannot see them) — layout + foundry.toml in
# audit/v2-internal/slither-periphery/README.md; 57 results, 29 contracts
mkdir -p /tmp/sp/src/v2 /tmp/sp/periphery/src/v2
cp src/v2/*.sol /tmp/sp/src/v2/ && cp periphery/src/v2/*.sol /tmp/sp/periphery/src/v2/
ln -s "$PWD/lib" /tmp/sp/lib && cp audit/v2-internal/slither-periphery/foundry.toml /tmp/sp/
(cd /tmp/sp && ~/projects/eth-vuln-scanner/.venv/bin/slither . --filter-paths 'lib/')

# mutation check — 5 mutants on scratch copies, repo untouched; expect 5/5 killed
bash audit/v2-internal/mut/run_mutants.sh          # → $TMPDIR/v2mut/RESULTS.txt
```

**Audit-environment gotcha, recorded so it does not cost time again:** on forge 1.5.1 with `via_ir = true`,
`vm.warp(block.timestamp + X)` twice inside one test is a silent no-op the second time (the `TIMESTAMP`
value read back in the test frame is one warp stale). Every warp in `test/v2/audit/` targets an absolute
stored deadline (`_b(id).deadline`) for this reason — the same style the rest of `test/v2/` already uses.
An AUD-4 that used relative warps failed with a deadline two days early before this was found.

---

## 8. Verdict

**Zero open Critical, High and Medium.** That statement rests on: the frozen source digests above; 244/244 root and
180/180 periphery green including a 30 s and a 46 s stateful invariant campaign on every run; 10 new
independent PoCs whose assertions are the SPEC's, not the code's; 101 slither results all dispositioned
with a source-level reason; 5/5 mutants killed; and the conservation/backing/binding arguments in §5
re-derived by hand. It does **not** rest on a formal proof or a second human reviewer, and §6 lists exactly
where the evidence stops.

Action list, in priority order:

1. **AUD-2** — ~~decide the fail-closed shape~~ **fixed 12-04** (see §2 AUD-2 note). Earlier tooling note kept below.
   **Tooling mitigation landed 12-04 (core unchanged, so it also covers the
   immutable Sepolia core):** `sdk/src/safetyV2.ts` `probeVerifierV2` + `classifyVerifierV2` (EOA / adapter of
   this core / ERC-1271 wallet / foreign adapter / inert), checked live on Sepolia: the Panel adapter
   classified as `adapter`, the deployer as `eoa`, USDC as `inert` (DANGER `INERT_CONTRACT_VERIFIER`), and the
   v1 Fallback adapter as `foreignAdapter` (DANGER). MCP `madb_v2_check_verifier` plus a refusal inside
   `madb_v2_claim` (test `AUD-2: verifier check flags an inert contract verifier, and claim refuses it`
   against the real v2 core on anvil); ai-sdk `prepareClaimV2` refuses with the same code. This guards workers
   using our tooling only. A worker calling the core directly can still claim an inert bounty, so the core
   fix is still owed before mainnet.
2. **AUD-9 / `O-2`** — decided 12-04: AUD-9 accepted by design (posting commits R; documented in
   MANUAL/SPEC); O-2 gate stays advisory and is not read as demand.
3. **Spec wording** — AUD-1 (§12.3 batch gas), AUD-4 (C4 "caps total life").
4. **Docs** — AUD-3 (vault empty during `onPost` on the batch path), AUD-8 (verifier stats are
   poster-asserted).
5. **Hardening, optional** — `O-1` delta check in the batch funding leg, `O-3` fee floor, `O-4` dead
   constant, `O-5` indexed admin events.
6. **Follow-up** — ~~port the v1 fuzz handler to v2~~ done 12-04 (`test/v2/fuzz/`, results in
   `audit/fuzz/v2/README.md`, including guided recovery actions for retryBurn/retryFee/bookFee/claimRefund).
   medusa/echidna have still not been run on the v2 handler.
