# Review 1: independent cross-check of MAD Bounty v2 (commit fc6ec66) against docs/V2-SPEC.md

Scope: `src/v2/MADBountyCoreV2.sol` (core + BountyVaultV2), `src/v2/FeeRouter.sol`, `periphery/src/v2/*.sol`.
PoCs: `test/v2/review1/CrossCheck1.t.sol`. Run with `forge test --match-path 'test/v2/review1/*'`.

Test labels:
- **EXPLOIT (passes)**: the test passes on the current code, which demonstrates the loss or the deviation.
- **SPEC (fails)**: the test asserts the spec-correct behaviour and fails on the current code.
- **REG (passes)**: a prior finding is still fixed.
- **OK (passes)**: an area I checked and found correct.

**Overall: no Critical or High findings.** Funds are conserved per vault and per asset in every path I exercised, and every state has a permissionless exit. Every prior finding listed in the brief still holds as fixed. One Medium (a signature-binding gap) and five Low/Info findings follow.

## Findings

| id | sev | spec clause | code location | test | observed vs expected |
|---|---|---|---|---|---|
| F-1 | **Medium** | §12.2 FundPost (C7) | `paramsHash` zeroes `funder`; `fundPostDigest(poster, ph, nonce, deadline)`; `_useFunderSig` | `test_F1_EXPLOIT_fundPostSigReplaysAcrossFunderWallets` (EXPLOIT, passes) | The signed digest never commits to the funder address. One signature from key K therefore authorises a post from **every** address that validates K's raw-digest signature: the EOA, plus any ERC-1271 wallet owned by K that does not domain-wrap the hash (LightAccount-v1 style; the repo's own `Wallet1271` mock works this way). Each funder's nonce starts at 0, so the replay is valid on first use. In the PoC the poster (also the verifier) replays the principal's EOA signature against the principal's smart wallet, pulls 100 USDC it never approved for this purpose, and drains 95 USDC through a sybil worker. The same gap applies to `postBatchFor` (`batchHash` uses `paramsHash`). Code matches the spec literally, but the spec typehash is unsafe. **Fix:** add `address funder` to `FundPost`, or stop zeroing it in `paramsHash`. Rated Medium because it needs a naive 1271 wallet (or a second contract funder sharing the key) with a standing allowance to the core. |
| F-2 | Low | C6 "`round` inside the verdict signatures" / RT2 L-2; D-5 | `claim()` sets `b.round = 0` | `test_F2_EXPLOIT_staleAcceptSigRevivedByRoundReset` (EXPLOIT, passes) | D-5 resets `round` on every claim, although the struct comment says it is "monotonic". A round-0 `Verdict`/`Revise`/`Reverse` signature that a revision killed becomes valid again. The path: the same worker abandons (burns D), re-claims, resubmits the same evidence, then anyone relays the old accept. Work the verifier sent back for revision gets paid. This is bounded by the D burn, and only the same worker can use it. The same applies to Panel adapter signatures. **Fix:** keep a monotonic per-bounty `round` (or a claim nonce) inside the typehash and reset only a separate `roundsThisClaim` counter. |
| F-3 | Low | §12.3 "all children same asset, same funder, same **referrer**" | `_postOne` attach branch checks only `par.funder` and `par.asset` (D-4) | `test_F3_SPEC_attachChildMustMatchParentReferrer` (SPEC, **fails**) | A child attached through `post(parentId)` can carry a different referrer from the batch. Expected: `BadParam`. Observed: the post succeeds. **Fix:** store `referrer` in `Parent` and check it on attach. |
| F-4 | Low | §12.3 gate leg C "`parents[id].count ≥ 20` and Σ child rewards ≥ $500"; TOKENOMICS §4 "≥ 20 bounties in one `postBatch`" | `Parent.count/totalReward` only ever grow; `cancel` never decrements; D-4 attach increments | `test_F4_EXPLOIT_gateLegC_countersSurviveCancel_andAttach` (EXPLOIT, passes) | Posting 20 × $25 and cancelling all 20 costs gas only, and the parent still reads count=20 and totalReward=$500. Separately, 1-child `postBatch` + 19 attached `post`s also reads count=20. Any gate reader of these counters is gameable. TOKENOMICS' "≥50% Paid" must be computed from children's final states, not from `Parent`. **Fix:** make the gate read children's terminal states, or track `paidCount`/`paidReward` per parent. Disallow attach if leg C means "one postBatch". |
| F-5 | Low (spec conflict) | C5 "`everSubmitted` blocks `cancel`/`refundExpired`" vs Holistic S-1 "the poster's R is never destroyed by worker inaction"; D-1 | `refundExpired` burns R when `everSubmitted` | `test_F5_EXPLOIT_revisionWalkAwayAfterOpenUntilBurnsPostersR` (EXPLOIT, passes); `test_F5_SPEC_C5_refundExpiredBlockedAfterSubmission` (SPEC, **fails**) | When a revision walk-away lands after `openUntil`, the bounty "reopens" but can never be claimed (`claim` → TooLate). `refundExpired` then burns the poster's full R, caused purely by worker inaction. The literal C5 reading (revert) would instead freeze R forever, so D-1's burn is the fund-safe choice of the two. The spec still contradicts itself, and the code contradicts S-1. **Fix (spec decision):** let a reopened, ever-submitted bounty stay claimable for at least one `workWindow` past `openUntil` (or extend `openUntil` on reopen). Then write the burn-at-expiry rule into the spec. |
| F-6 | Low | G-1 / C11 + D-7 | `bookFee` books at the router's *current* phase; `FeeRouter.onFee` uses `sunsetted`/`launched` at booking time | `test_F6_EXPLOIT_unbookedFeeBookedAfterSunsetLosesFundersRefund` (EXPLOIT, passes) | A fee whose capped hook failed (D-7 cold path) and that is booked after `sunset()` goes to ops (45 of 50 USDC, the rest to the referrer). The funder gets no allocation and no USDC refund. The same thing happens after `launch()` (30% ops, no allocation). Anyone can delay booking (it is permissionless and unrewarded), so in practice nobody books until it matters. Today only the very first cold bookings exceed 200k (`test_INFO_routerOnFeeGas`). **Fix:** have `bookFee` pass the settlement time and book with the pre-launch rule; or have `sunset`/`launch` revert while `core.unbookedFeeTotal() > 0`; or raise `ROUTER_GAS` above the measured cold cost (~220k) and drop the D-7 path. |
| F-7 | Info | C4 "`hardDeadline` … caps total life" | `extendReview` is not bounded by `hardDeadline` | `test_F7_INFO_extendReviewOutrunsHardDeadline` (passes) | With last-second submits and revisions plus one extension, the final review deadline lands `2 × reviewWindow` after `hardDeadline` (measured 172,800 s with 1-day windows). The life is still bounded, just not by the stated formula. Document the true bound, `hardDeadline + 2·reviewWindow`, or cap `extendReview` at `hardDeadline + reviewWindow`. |

## Build decisions D-1..D-8

| D | consistent with spec? | fund-safe? | note |
|---|---|---|---|
| D-1 burn R at expiry if ever submitted | **No.** It contradicts the literal C5 text ("blocks refundExpired") and S-1 | Yes, there is no freeze. Revert would freeze R forever | See F-5; needs a spec decision plus a reopen window |
| D-2 `postFor`/`postBatchFor` wrappers | Yes (§12.2 typehash verbatim) | **No**, see F-1 (funder not bound) | Add `funder` to the digest |
| D-3 MIN_REWARD_MAD = 500 MAD | Spec is silent (G-3 sets only MAX and the deposit floor) | Yes | Info: the $1 equivalence holds only at p₀. Acceptable since the spec says "token units, disclosed as such" |
| D-4 attach via `post(parentId)` | Partly. §12.3 says all children share the **referrer**, which attach does not check (F-3) | Yes (label only, no escrow) | Also undermines gate leg C (F-4) |
| D-5 reset `round`/`extended` per claim | Spec is silent | Yes for funds; **No** for signature freshness (F-2) | Keep a monotonic round in the signatures |
| D-6 adapter of this core needs `verifierInit` | Yes (closes a silence-pays hole) | Yes | Verified: `post` reverts `BadParam` |
| D-7 200k cap + `unbookedFee` + `bookFee` | Matches §12.5 cap | USDC is conserved; **allocation can be lost** across sunset/launch (F-6) | |
| D-8 MAX_BATCH 150 vs EIP-7825 | Spec says "~150" | Yes (an over-size batch just reverts) | Info: measured 36.0M gas for 150 children (`test_C9_batchLimits_andMaxBatchGas`). Under a 2^24 per-tx cap the real maximum is ~60, so the constant is unreachable |

## Prior findings: regression status (all PASS = still fixed)

| prior | test | status |
|---|---|---|
| RT2 H-1 free partial work via cancel after submit | `test_REG_H1_noCancelOrRefundAfterSubmit` | fixed |
| RT2 H-2 derived submittedAt | `test_REG_H2_submittedAtStoredAcrossExtension` | fixed (stored) |
| RT2 H-3 revision outruns timeout | `test_REG_H3_revisionAfterDeadlineReverts` | fixed |
| RT2 H-4 caller-gas-starved fee hook | `test_REG_H4_starvedCallerRevertsOrBooks` | fixed (LowGas guard; only the cold path stays unbooked, see F-6) |
| RT2 M-5 revision life bound | `test_REG_M5_threeRevisionsMax`; F-7 | fixed (3 max); the life bound is extension-loose (F-7) |
| RT2 L-2 round in typehashes | `test_REG_L2_roundInTypehash` | fixed within one claim; **reopened across claims by D-5 (F-2)** |
| Holistic S-1 walk-away burns D and reopens | `test_REG_S1_walkAwayBurnsDReopens` | fixed (R not burned), except after `openUntil` (F-5) |
| Holistic S-2 resolvedBy verdict/timeout/reverse | `test_REG_S2_resolvedBy` | fixed |

## Areas checked and found correct
- **Fund conservation, per vault and per asset**, including `owed`, `owedTotal` and `unbookedFee`. The core never holds a balance after a tx. MAD fees are true supply burns, and a failed MAD burn becomes `owed[BURN]` that `retryBurn` can recover. `BURN` cannot withdraw. Proven in `test_OK_mixedConservation_and_receiptsNoDoubleCount`, which covers a MAD abandon → re-claim → reject → finalize run and a USDC `postBatchFor` with one child accepted and one cancelled by the funder, both followed by `_conserve` and `_routerBacked`.
- **Every state has an exit.** Open → claim, cancel or refundExpired. Claimed → submit or reclaimAbandoned. Submitted → settle, revise or payOnTimeout. Rejected → reverse or finalizeReject. All the timeouts are permissionless.
- **Funder vs poster.** `cancel` and `refundExpired` pay `b.funder`. Poster or funder may cancel. `post()` refuses a foreign funder, and `postFor` refuses `funder == msg.sender`.
- **Signatures.** Domain is bound to the core (name "MADBounty", version "2", address). Id, worker, evidenceHash and round are in Verdict/Revise/Reverse. `Claim` is single-use per (id, worker). FundPost is bound to the poster, params, nonce and deadline (the funder gap is F-1). Panel signatures use their own domain.
- **postBatch accounting.** One `transferFrom` for the sum, each child is vaulted exactly, and children cannot carry a `parentId` themselves. Homogeneity holds for asset, funder and referrer within a batch (attach is F-3).
- **MAD.** `setMad` is deployer-only, set once, and must equal `Genesis.token()`. Caps: 500–500,000 MAD. No referrer is allowed on MAD bounties. There is no router call, so MAD never counts toward gate or allocation.
- **Reentrancy.** `onPost` cannot re-enter any `nonReentrant` entry (existing `test_onPostHook_cannotReenterCore`). The non-guarded `submit`/`extendReview` move no funds. The router is trusted and called with a gas cap. USDC and MAD have no transfer hooks.
- **Fee lock and `lowerFee`.** Strictly down, admin only, locked per bounty at post. The router can never be `feeAdmin` (constructor check).
- **Adapters.** Timing reads stored `submittedAt`. Rule windows are ≥1h with a 12h inclusion margin. Panel needs strictly ascending signers, `m ≤ n`, at most 7 signers and 2 backups. Backups cannot revise or reverse. OnchainCheck has the LowGas guard. HashReveal accepts reveals only from the bounty worker.
- **Receipts.** Abandon cursor plus `record` never double count (checked in the OK test). Burned is split into reject-stood vs expired-burn using `resolvedBy`.

## Raw test output (`forge test --match-path 'test/v2/review1/*' -vv`)
```
Ran 17 tests for test/v2/review1/CrossCheck1.t.sol:CrossCheck1
[PASS] test_F1_EXPLOIT_fundPostSigReplaysAcrossFunderWallets() (gas: 1263636)
[PASS] test_F2_EXPLOIT_staleAcceptSigRevivedByRoundReset() (gas: 799547)
[FAIL: next call did not revert as expected] test_F3_SPEC_attachChildMustMatchParentReferrer() (gas: 870503)
[PASS] test_F4_EXPLOIT_gateLegC_countersSurviveCancel_andAttach() (gas: 10432388)
[PASS] test_F5_EXPLOIT_revisionWalkAwayAfterOpenUntilBurnsPostersR() (gas: 529987)
[FAIL: next call did not revert as expected] test_F5_SPEC_C5_refundExpiredBlockedAfterSubmission() (gas: 450955)
[PASS] test_F6_EXPLOIT_unbookedFeeBookedAfterSunsetLosesFundersRefund() (gas: 789913)
[PASS] test_F7_INFO_extendReviewOutrunsHardDeadline() (gas: 458414)
Logs:
  deadline - hardDeadline (s) 172800
[PASS] test_OK_mixedConservation_and_receiptsNoDoubleCount() (gas: 3266833)
[PASS] test_REG_H1_noCancelOrRefundAfterSubmit() (gas: 438094)
[PASS] test_REG_H2_submittedAtStoredAcrossExtension() (gas: 369208)
[PASS] test_REG_H3_revisionAfterDeadlineReverts() (gas: 573673)
[PASS] test_REG_H4_starvedCallerRevertsOrBooks() (gas: 21881796)
[PASS] test_REG_L2_roundInTypehash() (gas: 373216)
[PASS] test_REG_M5_threeRevisionsMax() (gas: 375181)
[PASS] test_REG_S1_walkAwayBurnsDReopens() (gas: 543242)
[PASS] test_REG_S2_resolvedBy() (gas: 1312431)
Suite result: FAILED. 15 passed; 2 failed; 0 skipped
```
The 2 failures are the intended SPEC tests (F-3, F-5). Every EXPLOIT, REG and OK test passes.
