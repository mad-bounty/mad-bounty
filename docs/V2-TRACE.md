# V2 spec traceability

A row is **done** only when its named regression tests pass in a full-suite run. `partial` means the code
exists and is tested but at least one clause of the spec item is not yet satisfied; `todo` means no code or
no test. Every test name below was confirmed twice: it exists exactly once in the tree, and it printed
`[PASS]` in the runs recorded at the bottom of this file (2026-12-04, commit `54cc14a` + working tree).

| Item | Code location | Regression test(s) | Status |
|---|---|---|---|
| C1 — no REFUND | `MADBountyCoreV2.finalizeReject`, `Bounty` (no `rejectMode`) | `test_C1_reject_coolingThenBurnsRandD_noFee_noRefund`<br>`test_selfDescriptionKept` (TERMS carries no "REFUND") | done |
| C2 — down-only locked fee | `lowerFee`, `_postOne`, `feeBpsOf` | `test_C2_lowerFee_onlyAdmin_strictlyDown_lockedPerBounty`<br>`test_C2_feeZero_paysFullReward_noRouterBooking` | done |
| C3 — 10% deposit | `minDeposit`, `_checkParams` | `test_C3_depositFloor10pct_noDollarFloor_ceilRounding` | done |
| C4 — three revisions | `_revise`, `requestRevisionWithSig`, `hardDeadline` | `test_C4_maxThreeRevisions`<br>`test_C4_revisionGuards`<br>`test_C4_revision_freshWorkWindow_roundStored_resubmit`<br>`test_C4_hardDeadline_capsSchedule`<br>`test_C4_requestRevisionWithSig_roundBound`<br>`test_REG_M5_threeRevisionsMax` | done |
| C5 — everSubmitted / abandon | `reclaimAbandoned`, `cancel`, `refundExpired` | `test_C5_cancel_onlyOpen_neverSubmitted_paysFunder`<br>`test_C5_refundExpired_paysFunderOnlyIfNeverSubmitted`<br>`test_C5_abandonFirstRound_burnsD_reopens_cancelStillAllowed`<br>`test_C5_abandonRevision_burnsD_reopens_funderCannotRecoverR`<br>`test_REG_H1_noCancelOrRefundAfterSubmit`<br>`test_REG_S1_walkAwayBurnsDReopens` | done |
| C6 — stored facts | `Bounty`, `submit`, `_accept`, `_reverse` | `test_C6_storedFacts`<br>`test_REG_H2_submittedAtStoredAcrossExtension`<br>`test_REG_S2_resolvedBy`<br>`test_REG_L2_roundInTypehash`<br>`test_sig_verdictBindsWorkerEvidenceAcceptNote` | done |
| C7 — funder authorisation | `postFor`, `postBatchFor`, `_useFunderSig`, `fundPostDigest` | `test_C7_postFor_funderPays_posterIsAgent_allocationAndRefundToFunder`<br>`test_C7_postFor_sigGuards`<br>`test_C7_postFor_erc1271Funder`<br>`test_F1_FIXED_fundPostSigBoundToFunder`<br>`test_teamFunder_noAllocation` | done |
| C8 — verifier core check | `_checkVerifierCore`, `_postOne` | `test_C8_foreignCoreAdapter_reverts_ownAdapterGetsHook`<br>`test_C8_adapterOfThisCoreNeedsVerifierInit`<br>`test_C8_v1AdapterRefused` (periphery)<br>AUD-2 fail-closed: `test/v2/audit/AUD2FixV2.t.sol` (12 cases), `test_AUD2_FIXED_contractVerifierWithoutCore_isRefused`; tooling guard `verifierKindV2.test.ts`, MCP `AUD-2: verifier check…`, ai-sdk `prepareClaimV2 refuses an inert contract verifier (AUD-2)` | done |
| C9 — batch / parent | `_postBatch`, `postBatch`, `postBatchFor`, `childrenOf` | `test_C9_postBatch_oneTransferFrom_eachChildVaulted`<br>`test_C9_batchLimits_andMaxBatchGas`<br>`test_C9_batchHomogeneity`<br>`test_C9_childrenSettleIndependently`<br>`test_C9_batchChildPostedEventCarriesParentId`<br>`test_C9_attachChildViaPost_refused`<br>`test_C9_postBatchFor_funderSigned`<br>`test_F2_4_FIXED_groupedViewEnumeratesBatchChildren` | done |
| C10 — USDC or MAD | `setMad`, `assetToken`, `BountyVaultV2`, `_accept`/`_burnRaw` | `test_C10_madAccept_feeBurned_noRouterCall`<br>`test_C10_madReject_burnsRandD_abandonBurnsD`<br>`test_C10_madBurnFails_owedThenRetryBurn`<br>`test_G2_setMad_onlyDeployer_once_mustMatchGenesis`<br>`test_madBounty_separateBucket_noUsdcFeeWeight` (periphery) | done |
| C11 — router hook | `_routeFee`, `bookFee`, `retryFee` | `test_C11_settlementOrder_and_gasCap`<br>`test_C11_routerRevert_or_gasBomb_neverBlocksSettlement`<br>`test_C11_routerBlacklisted_feeOwed_retryFee_books`<br>`test_C11_realRouter_coldBooking_recoverableViaBookFee`<br>`test_C11_bookFee_revertingRouterStaysRetryable`<br>`test_C11_H4_callerGasCannotSkipBooking_noReferrer`<br>`test_C11_H4_callerGasCannotSkipBooking_withReferrer` | done |
| C12 — referral | `_accept`, `FeeRouter.onFee`, `claimReferral` | `test_C12_referral10pct_onlyIfNotFunder_onlyOnPaid`<br>`test_C12_postFor_funderAsReferrer_earnsNothing`<br>`test_referral_paysOnce_andExcludesCash`<br>`test_selfReferral_paysNothing`<br>`test_E2E_allPaths_routerAndReceipts` | done |
| G-1 — sunset | `FeeRouter.sunset`, `claimRefund`, `SUNSET_AT` | `test_sunset_tooEarly_thenRefundsAtP0`<br>`test_sunset_afterwards_feesGoToOps_noAllocation`<br>`test_noSunsetAfterLaunch`<br>`test_E2E_sunsetPath`<br>`test_OK_coldFeePendingBlocksSunsetAndSyncPreservesBacking`<br>`invariant_balanceEqualsObligations`<br>`invariant_reserveBacksAllocation`<br>`invariant_campaignNotVacuous` | done |
| G-2 — admin and sink | `FeeRouter` immutables (`sink`, `ops`, `usdc`), `setCore` once, `setMad`, `lowerFee` | `test_setOnce_and_access`<br>`test_onFee_requiresBacking`<br>`test_C2_lowerFee_onlyAdmin_strictlyDown_lockedPerBounty`<br>`test_G2_setMad_onlyDeployer_once_mustMatchGenesis`<br>`test_deploy_deployerHasNoPowerLeft`<br>`test_deploy_addressesAndWiring` | done |
| G-3 — MAD caps | `_checkParams`, `MAX_REWARD_MAD` | `test_G3_madCaps_andNoReferrer`<br>`test_OK_madCapsReferrerAndMixedBatch` | done |
| §12.1 — Params | `MADBountyCoreV2.Params` | `test_params_bounds`<br>`test_post_storesEverything`<br>`test_C9_batchHomogeneity` | done |
| §12.2 — funder | `postFor`, `postBatchFor`, `_checkParams` | `test_C7_postFor_funderPays_posterIsAgent_allocationAndRefundToFunder`<br>`test_C7_postFor_sigGuards`<br>`test_C9_postBatchFor_funderSigned`<br>`test_postFor_statsKeyOnFunder` (periphery)<br>`test_OK_receiptsWeightActualFunderNotPosterOrVerifier` | done |
| §12.3 — batch | `_postBatch`, `parents`, `childrenOf` | `test_C9_postBatch_oneTransferFrom_eachChildVaulted`<br>`test_C9_batchHomogeneity`<br>`test_C9_batchLimits_andMaxBatchGas`<br>`test_batchChildren_recordIndependently` (periphery)<br>`test_postBatch_configuresEachChild` (periphery)<br>`test_F4_FIXED_parentGateReadsPaidNotPosted` | done |
| §12.4 — revision types | `_revise`, `PanelVerifierV2.requestRevision`, adapters v2 | `test_C4_revisionGuards`<br>`test_C4_maxThreeRevisions`<br>`test_revise_byQuorum_roundBindsSignatures` (periphery)<br>`test_revise_maxThreeRounds_thenVerdict` (periphery)<br>`test_backup_cannotRevise` (periphery)<br>`test_backupLadder_restartsEachRound` (periphery) | done |
| §12.5 — settlement order | `_accept`, `_routeFee` | `test_C11_settlementOrder_and_gasCap`<br>`test_accept_bySig_paysWorker_routesFeeToRouter_booked`<br>`test_C11_routerRevert_or_gasBomb_neverBlocksSettlement`<br>`test_C10_madAccept_feeBurned_noRouterCall` | done |
| §12.6 — receipts | `periphery/src/v2/MADReceiptsV2.sol` | `test_paid_verdict`<br>`test_burned_rejectStood`<br>`test_cancelled_posterOnly`<br>`test_expired_unsubmitted_isCancelled`<br>`test_abandon_recordedWhileLive_thenNotDoubleCounted`<br>`test_paid_reverse_countsReversedNotAccepted`<br>`test_paid_timeout_isSilentNotJudged`<br>`test_distinctWorkers_perAsset`<br>`testFuzz_countsConserve`<br>`test_OK_mixedConservation_and_receiptsNoDoubleCount` (all periphery) | done |
| §12.7 — Genesis claims | token contracts explicitly out of scope (spec-only) | n/a | todo — out of scope, not built |
| §12.8 — self-description | `NAME`, `VERSION`, `TERMS`, `manualHash`, `manualURI` | `test_selfDescription_and_constants`<br>`test_selfDescriptionKept`<br>`test_domainSeparator_nameMADBounty_version2` | partial (manual pin) |
| §12.9 — coexistence | SDK/MCP/app/explorer | SDK `getBounty reads from v2 core and decodes Asset/ResolvedBy/round` (JS, dual-core view)<br>MCP `madbounty MCP v2 tools over stdio` (JS, 7 tests incl. `v2 tools refuse to run without an explicit MADB_CORE_V2 (v1 stays the default)`)<br>app `version helpers: badge label, routes keep v1 links, v2 gets its own path` (JS) | partial (explorer) |

## Notes on individual rows

- **C1** — the assertion lives in one test (`test_C1_reject_coolingThenBurnsRandD_noFee_noRefund`: reject →
  24h cooling → `finalizeReject` burns R+D, poster gets nothing, router untouched, `feePaid == 0`) plus the
  TERMS check in `test_selfDescriptionKept`. There is no separate "REFUND enum is gone" test: `Params` has no
  `rejectMode` field at all (`src/v2/MADBountyCoreV2.sol`, struct `Params`), so the mode cannot be selected.
- **C6** — `abandonedBy` is stored as the `_abandonedBy` list; it is asserted by
  `test_C5_abandonFirstRound_burnsD_reopens_cancelStillAllowed` (`abandonCount`/`abandonedBy`) rather than by
  `test_C6_storedFacts`, which covers `submittedAt`, `round`, `resolvedBy`, `reversed`, `feePaid`.
- **G-1** — the earlier "integration pending" caveat is gone: `test_E2E_sunsetPath` drives core → router →
  `claimRefund` → post-sunset fees on one deployed graph.
- **§12.4** — the rule-check half of the spec ("no revisions: the adapter never calls it") is true by
  construction: `OnchainCheckVerifierV2` and `HashRevealVerifierV2` expose no `requestRevision` entrypoint.
  There is nothing to test and no test claims otherwise; `OnchainCheckVerifierV2.t.sol` only notes that a
  resubmission still uses the latest stored `submittedAt`.

## Rows that are not done — exact gaps

- **§12.7 — Genesis claims: out of scope, not built.** The token contracts (MADToken / Genesis /
  BuybackBurner) are excluded from v2 by `docs/V2-BUILD-PROMPT.md` §1 ("token contracts … stay spec-only").
  No claim/vest/sweep code exists and no test exists. The Sepolia deploy carries `MADTestToken` and
  `SepoliaGenesisStub` only to exercise `setMad` and `FeeRouter`'s `sink`; they are test scaffolding, not the
  spec item. This row stays todo and should only change if the token build is approved.
- **§12.8 — self-description: contract side done, manual pin missing.** `NAME`/`VERSION`/`TERMS`/`manualURI`
  are tested and the deploy script asserts them. What §12.8 also requires — "frozen `site/manual/v2.txt`,
  sha256 pinned as `manualHash`" — is **not** in place: `site/manual/v2.txt` is not committed (it appeared untracked mid-session and was gone again
  at the end — another agent is working on it), `docs/llms.txt` describes it as a freeze candidate whose sha256 (`0xf6b2f7ac…4cbf60`) is
  not pinned on-chain, and `script/DeployV2.s.sol` pins `docs/V2-SPEC.md`@`43bd730`
  (`0x66fe71c2…976bba`) with an explicit "MAINNET MUST re-pin" comment. `test_selfDescription_and_constants`
  compares against the harness constant `MANUAL_HASH = keccak256("manual-v2")`, so it proves the plumbing,
  not the pin. To close: freeze the manual, pin its sha256 in the deploy, re-run.
- **§12.9 — coexistence: SDK/MCP/app done; explorer reads v2 (JSON), published pages still v1-only.** SDK and MCP v2 tooling is built and tested against
  a real v2 graph on anvil (SDK 72/72, MCP 25/25); the app decodes v1 and v2 bounties and renders the core
  version (151/151). Explorer: `explorer/build.py --net sepolia --v2-json <file>` now reads the v2 core
  (`build_v2_data`: `getBounty` 27-field decode, all 18 v2 event topics, `STATES_V2` without Refunded) and
  emits `coreVersion: 2` per bounty. Run live 12-04: 20 bounties, 96 events, `unknownLogs=0`; state/asset of
  #2, #5, #8, #13, #20 match `cast call getBounty`. Tests: `explorer/tests/test_v2_live_fixture.py`
  (`test_decodes_live_bounty_3`, `test_every_live_v2_log_decodes` on the captured Sepolia logs). Still open:
  the published HTML pages are v1-only (the mainnet cron path is unchanged, so no v2 badge renders on
  madbounty.org yet; there is no mainnet v2 to show). "Post to v2 by default"
  is also not yet true by design — it is gated on a mainnet v2 deployment, and MCP keeps v1 the default until
  `MADB_CORE_V2` is set (asserted by `v2 tools refuse to run without an explicit MADB_CORE_V2 (v1 stays the
  default)`). Docs already keep REFUND text only under a "v1 legacy" heading (`docs/llms.txt`,
  `docs/llms-full.txt`).

## Verification log — commands actually run (2026-12-04, HKT)

| Command | Result |
|---|---|
| `forge test` (repo root) | 33 suites, **256 passed, 0 failed, 0 skipped** |
| `FOUNDRY_TEST=periphery/test forge test` | 13 suites, **180 passed, 0 failed, 0 skipped** |
| `forge test --match-path 'test/v2/**'` | 137 v2 core/router/receipts tests + 8 concurrent audit tests, all green |
| `FOUNDRY_TEST=periphery/test forge test --match-path 'periphery/test/v2/*'` | 4 suites, **72 passed** (HashReveal 9, OnchainCheck 13, Panel 26, Receipts 24) |
| `cd sdk && npm test` | 8 files, **72 passed** |
| `cd mcp && npm test` | 3 files, **25 passed** |
| `cd app && npm test` | **151 passed** |

Per-suite counts behind the rows: `CoreV2Test` 65, `CoreV2Invariant` 2, `FeeRouterTest` 17,
`FeeRouterInvariant` 3, `CrossCheck1` 17, `CrossCheck2` 13, `Completion` 4, `IntegrationV2` 3,
`DeployV2` 6, `CodeSizeV2` 3, `GameTheory` 4.

All 93 Foundry test names cited above were checked mechanically: present exactly once in `test/` or `periphery/test/`,
and each printed `[PASS]` in the runs above (75 in the root run, 18 in the periphery run); the three §12.9 JS test names printed ✓ in the SDK/MCP/app runs.

**Caveat on the counts.** Other agents are still adding tests in this tree: `test/v2/audit/` appeared during
this session (untracked, 8 tests), and an earlier full root run read 240 passed / 2 failed because two v1 fork
`setUp()`s hit a pruned block on `https://mainnet.base.org`; both fork suites passed on re-run (13/13). The row
statuses depend only on the named tests, all of which are green in the final runs recorded above. `site/` and
`deployments/` are untouched by this document.
