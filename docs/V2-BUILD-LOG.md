# MAD Bounty v2 — build log

Canonical authority: `docs/V2-SPEC.md`. No mainnet transactions, publishing, or spending in this build.

## Phase log
- Baseline (pre-v2, forge 1.5.1, `forge test --no-match-path 'test/Fork*'`): 16 suites, 121 passed / 0 failed / 0 skipped.
- Phase 1: scaffold created, core draft compiles. **Not green** until the tests and traceability gate pass.
- Phases 2–8: pending.

## Decisions made without Stephen
- D-1: An Open bounty that was submitted in a previous claim cannot be cancelled. After `openUntil`, permissionless expiry burns the remaining reward rather than returning it to the funder. This preserves an exit and prevents free use of submitted work; a new worker may still claim before expiry. Needs adversarial review.
- D-2: For funder-signed posts use `postFor` / `postBatchFor` wrappers; `FundPost` binds the caller and the hash of Params with funder zeroed, the funder's nonce and deadline. This avoids signature fields in `Params`.
- D-3: MAD bounty minimum reward = 500 MAD (equal to the USDC $1 floor only at genesis price). This is denominated solely in token units, with no oracle. Revisit against spec language before deploying.
- D-4: Parent identifiers use a separate namespace; `parentId` in a child is a label, not escrow. No parent-level cancellation. A later single `post` by the same funder with matching asset may attach to an existing parent (count/totalReward grow); batch children carry the parent id in storage AND in the `Posted` event.
- D-5: `claim` resets `round` and `extended`, so every new worker after an abandonment gets the full 3-revision and one-extension budget; `hardDeadline` is per claim. Spec silent; chosen so a worker never inherits a budget it cannot see at claim time. Test `test_D5_roundAndExtendedResetPerClaim`.
- D-6: `post` refuses a contract verifier that reports `core() == this` with empty `verifierInit` (an unconfigured adapter can never reject, so silence would pay any worker). Tests `test_C8_adapterOfThisCoreNeedsVerifierInit`, adapter `*_postReverts`.
- D-7 (C11 gas cap): measured cold `onFee` with a referrer = ~220k gas > spec's 200k cap. Kept the 200k cap as written; instead the core records a failed hook in `unbookedFee[id]`, `FeeRouter.sync()` excludes `core.unbookedFeeTotal()` from its sweep, and permissionless `bookFee(id)` books it uncapped. Fund-conservation and allocation are never lost. Test `test_C11_realRouter_coldBooking_recoverableViaBookFee`.
- D-8 (C9 size): a 150-child `postBatch` measures ~36M gas. If the target chain enforces a per-tx gas cap of 2^24 (EIP-7825), the practical ceiling is ~60 children. `MAX_BATCH` stays at the spec's 150; the real per-tx limit is measured on Base Sepolia in Phase 6 and the SDK chunks accordingly.
