# MAD Bounty v2 — build log

Canonical authority: `docs/V2-SPEC.md`. No mainnet transactions, publishing, or spending in this build.

## Phase log
- Baseline (pre-v2, forge 1.5.1, `forge test --no-match-path 'test/Fork*'`): 16 suites, 121 passed / 0 failed / 0 skipped.
- **Phase 1 (fc6ec66):** MADBountyCoreV2 scaffold + 65 core tests. Compile green, 188 root + 155 periphery pass.
- **Phase 2 (fc6ec66):** v2 adapters (OnchainCheckV2, HashRevealV2, PanelV2 m-of-n + ladder), MADReceiptsV2. 72 adapter tests. 
- **Phase 3 (fc6ec66):** Cross-check #1 against spec (independent reviewer). **1 Medium, 5 Low/Info.** All fixed.
- **Phase 4 (2984088 → review fixes):** Integration e2e (core+router+adapters+receipts; launch+sunset). Review-1 fixes in 5aeb712.
- **Verified at 38a954f (commands re-run):** root `forge test --no-match-path 'test/Fork*'` = 20 suites, 208 passed / 0 failed; periphery (`FOUNDRY_TEST=periphery/test`) = 12 suites, 155 passed / 0 failed; total 363. The "212/212" in the 5aeb712 commit message was written before the run finished and is WRONG; 208 + 155 is the real count. Fork suites not included in this run.
- Phases 5–8: pending.

## Decisions made without Stephen
- D-1 (revised by F-5): An Open bounty that was submitted in a previous claim cannot be cancelled. After `openUntil`, permissionless expiry burns the remaining reward rather than returning it to the funder. When a submitted bounty reopens after a walk-away, `openUntil` is extended by one `workWindow` if that would otherwise have already passed, so the walk-away alone doesn't force the burn (review-1 F-5).
- D-2 (revised by F-1): For funder-signed posts use `postFor` / `postBatchFor` wrappers; `FundPost` binds the funder, the caller, the hash of Params with funder zeroed, the funder's nonce and deadline (review-1 F-1 added the funder binding). This avoids signature fields in `Params`.
- D-3: MAD bounty minimum reward = 500 MAD (equal to the USDC $1 floor only at genesis price). This is denominated solely in token units, with no oracle. Revisit against spec language before deploying.
- D-4 (revised by F-3/F-4): Parent identifiers use a separate namespace; `parentId` in a child is a label, not escrow. No parent-level cancellation. Parents can ONLY be created by `postBatch`; later `post(parentId)` is refused (review-1 F-3). Parents track `paidCount` and `paidReward` separately (gate leg C reads those; review-1 F-4). Batch children carry the parent id and referrer in storage AND in the `Posted` event.
- D-5 (revised by F-2): `claim` resets `extended` but NOT `round`. Every claim gets one review extension; total revisions per bounty still capped at 3 because `round` is in the verdict signature (review-1 F-2). `hardDeadline` is per claim. Test `test_D5_extendedResetPerClaim_roundMonotonic`.
- D-6: `post` refuses a contract verifier that reports `core() == this` with empty `verifierInit` (an unconfigured adapter can never reject, so silence would pay any worker). Tests `test_C8_adapterOfThisCoreNeedsVerifierInit`, adapter `*_postReverts`.
- D-7 (C11 gas cap, revised by F-6): measured cold `onFee` with a referrer = ~220k gas > spec's 200k cap. Kept the 200k cap as written; instead the core records a failed hook in `unbookedFee[id]`, `FeeRouter.sync()` excludes `core.unbookedFeeTotal()` from its sweep, and permissionless `bookFee(id)` books it uncapped. `launch()` and `sunset()` revert if `unbookedFeeTotal > 0`, so a pending fee must be booked under the phase it was paid in (review-1 F-6). Fund-conservation and allocation are never lost. Test `test_C11_realRouter_coldBooking_recoverableViaBookFee`.
- D-8 (C9 size): a 150-child `postBatch` measures ~36M gas. If the target chain enforces a per-tx gas cap of 2^24 (EIP-7825), the practical ceiling is ~60 children. `MAX_BATCH` stays at the spec's 150; the real per-tx limit is measured on Base Sepolia in Phase 6 and the SDK chunks accordingly.
