# audit/fuzz/v2 — stateful fuzz campaign for v2 (MADBountyCoreV2 + FeeRouter)

Target: `src/` and `periphery/src/` byte-identical to commit **54cc14a** (checked with
`git diff --quiet 54cc14a -- src periphery/src`).
- `src/v2/MADBountyCoreV2.sol` sha256 `6e84214471ec2c8ed0db240eb5fcd95458c27be2c394c334103a94acc1e2460a`
- `src/v2/FeeRouter.sol` sha256 `a2bfce6fb8689396dd5f11cfc20f175bf950b8511725d472c43c9b610367db2c`

## Files
- `test/v2/fuzz/MADFuzzHandlerV2.sol` — stateful handler, ported from the v1 handler
  (`audit/fuzz/harness/MADFuzzHandler.sol`). Real `MADBountyCoreV2` + real `FeeRouter`, mock USDC/MAD,
  an ERC-1271 wallet verifier, an adapter stub of this core and a foreign-core adapter.
- `test/v2/fuzz/FuzzInvariantV2.t.sol` — Foundry driver: `invariant_all()` plus coverage counters.
- `logs/` — campaign output.

## Run
```bash
export PATH="$HOME/.foundry/bin:$PATH"
forge test --match-path 'test/v2/fuzz/*' -vv          # 16 x 200 smoke (inline cap; also runs in plain `forge test`)
audit/fuzz/v2/run_campaign.sh 256 300                 # long campaign -> logs/campaign-256x300.log (renamed -guided after the run)
```
The driver pins `runs=16 depth=200` inline so the plain `forge test` gate stays fast (~35 s) without
touching foundry.toml, which would also shrink the other invariant suites. Inline keys beat
`FOUNDRY_INVARIANT_*`, so `run_campaign.sh` copies the repo to a scratch dir, deletes those two lines there
and runs with the env values. Checked: `run_campaign.sh 20 210` reported `runs: 20`.

## Invariants (`invariant_all`)
1. The handler raised no spec-violation flag (`violated()`; per-call checks in `_checkCall` / `_checkRouter`).
2. `checkConservation`: per asset, tracked balances + all vaults + core + handler == total minted.
3. `checkVaults`: each vault balance == outstanding escrow + owed for that bounty.
4. `checkFees`: feeBps <= 500 and never above the lowest value seen; each fee == reward x locked feeBps.
5. `checkRouter`: router USDC == opsOwed + payablesTotal + reserve + unbooked fees.
6. `checkParents`: each parent's paidCount / paidReward match its paid children.
7. The funder receives nothing after `everSubmitted`.
8. A 63/64 gas-grief call never diverts a push into `owed`.

## Counters
COVK = core calls that succeeded, by kind:
0 Cancel, 1 Expire, 2 Claim, 3 Submit, 4 Reclaim, 5 AcceptV, 6 RejectV, 7 AcceptSig, 8 RejectSig,
9 ReviseV, 10 ReviseSig, 11 Timeout, 12 ReverseV, 13 ReverseSig, 14 Final, 15 Extend, 16 Withdraw,
17 RetryBurn, 18 RetryFee, 19 BookFee.

COVP = other operations: 0 Post, 1 PostFor, 2 PostBatch, 3 PostBatchFor, 4 LowerFee, 5 ClaimReferral,
6 ClaimOps, 7 Sunset, 8 ClaimRefund, 9 InvalidPostRefused, 10 GriefRefused, 11 FundSigReplayRefused,
12 Unbooked, 13 OwedCredited, 14 GasGriefCalls, 15 ReopenExtended.

## Results (each line is a command actually run)
- `forge test --match-path 'test/v2/fuzz/*'` with the old inline pin (8 x 150): PASS, 1,200 calls, 0 reverts.
  COVK nonzero only for 0-4. COVP 7, 8, 12, 13, 15 were 0.
- 16 x 200 (the current smoke): PASS, 3,200 calls,
  2 reverts. COVK `0=24 1=24 2=23 3=10 4=6 5=4 6=0 7=0 8=1 9=0 10=0 11=0 12=0 13=0 14=1 15=4 16-19=0`.
  COVP `0=42 1=35 2=32 3=21 4=64 5=86 6=107 7=0 8=0 9=120 10=14 11=76 12=0 13=6 14=115 15=0`.
- 256 x 300 **unguided**, inline pin removed (2026-12-04 17:12–17:27 HKT, 891 s, exit 0,
  `logs/campaign-256x300-unguided.log`): **PASS, 76,800 calls, 8 reverts, 0 invariant failures.**
  COVK `0=468 1=595 2=404 3=169 4=123 5=29 6=15 7=14 8=11 9=13 10=10 11=43 12=9 13=3 14=9 15=55 16=2 17=0 18=0 19=0`.
  COVP `0=703 1=749 2=634 3=254 4=1065 5=2278 6=2276 7=6 8=0 9=2731 10=336 11=2221 12=0 13=151 14=2681 15=5`.
  RetryBurn, RetryFee, BookFee, ClaimRefund and Unbooked were never reached.
- 256 x 300 **with guided recovery actions**, `run_campaign.sh 256 300` (2026-12-04 18:30–18:45 HKT, 825 s,
  exit 0, `logs/campaign-256x300-guided.log`): **PASS, 76,800 calls, 8 reverts, 0 invariant failures.**
  COVK `0=402 1=448 2=329 3=106 4=110 5=9 6=14 7=8 8=8 9=6 10=1 11=48 12=3 13=3 14=13 15=27 16=2 17=5 18=18 19=18`.
  COVP `0=723 1=700 2=566 3=246 4=937 5=1991 6=2008 7=257 8=4 9=2370 10=325 11=1999 12=18 13=142 14=2283 15=4`.
  COVX `execCalls=23364`. Every K and P slot is now nonzero.

## Guided recovery actions
Random sequences almost never line up "an outbound push fails, then the recovery call succeeds". Four handler
actions force one failure, lift it, then fire the recovery call, all through the same checked `_exec`:
- `guidedRetryBurn`: blacklist the burn sink during `finalizeReject`, unblock, `retryBurn`.
- `guidedRetryFee`: blacklist the router during `payOnTimeout`, unblock, `retryFee` (delivers and books).
- `guidedBookFee`: `vm.mockCallRevert` on `router.onFee` during `payOnTimeout`, clear the mock, `bookFee`.
- `guidedSunsetRefund`: book pending fees, warp to `SUNSET_AT`, `sunset`, then `claimRefund` for the
  non-team funders.

`test/v2/fuzz/GuidedProbeV2.t.sol` proves each one reaches its recovery call in a fixed sequence, so the
campaign counts are not luck. `guidedBookFee` uses Foundry-only cheatcodes (medusa/echidna lack
`mockCallRevert`).

## Known coverage gaps (honest limits)
Thinnest paths in the guided campaign (single digits): ReviseSig (K10=1), Withdraw (K16=2), ReverseV/
ReverseSig (K12=3, K13=3), ClaimRefund (P8=4), ReopenExtended (P15=4). They are reached, so the invariants
did judge them, but on few sequences. Unit evidence for the same paths:
`test_C11_realRouter_coldBooking_recoverableViaBookFee`,
`test_AUD5_failedOutboundPays_becomeOwed_thenComplete`, `test_E2E_sunsetPath`.

medusa and echidna were not run against this handler.
