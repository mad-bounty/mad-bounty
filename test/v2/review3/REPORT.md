# Cross-check #3: MAD Bounty v2, Base Sepolia (84532)

Read-only. HEAD 847ee38. RPC https://sepolia.base.org. `forge build --force` succeeded (Solc 0.8.34). The tree was dirty. The first 10 `git status` lines showed only docs/ and site/ files, and I did not inspect the rest. No transactions, keys or commits.

## 1. Runtime bytecode vs fresh build
Command: scratch script (`cast code <addr>` vs `out/*.json` deployedBytecode; mask the 53-byte CBOR metadata and every immutableReferences span).
```
MADTestToken: local=2017 chain=2017 normalized_equal=True
GenesisSink: local=156 chain=156 normalized_equal=True
FeeRouter: local=4673 chain=4673 normalized_equal=True
MADBountyCoreV2: local=24420 chain=24420 normalized_equal=True
PanelVerifierV2: local=8719 chain=8719 normalized_equal=True
OnchainCheckVerifierV2: local=4498 chain=4498 normalized_equal=True
HashRevealVerifierV2: local=3386 chain=3386 normalized_equal=True
MADReceiptsV2: local=6846 chain=6846 normalized_equal=True
BountyVaultV2Impl: local=773 chain=773 normalized_equal=True
```
Unmasked comparison: MADTestToken is byte-identical. The other 8 differ only inside immutable spans (`other_diff 0`, `metadata_diff 0` for all 9). For example, MADBountyCoreV2 has diff_total 602, immutable_diff 602.
Finding: all 9 deployed runtimes match the fresh build. The metadata hash is identical even unmasked. Severity: none (pass).
Limits: the immutable values were checked through getters (section 2), not decoded from code bytes. GenesisSink and BountyVaultV2Impl have no `<name>.sol` artifact, so I used `out/DeployV2.s.sol/SepoliaGenesisStub.json` and `out/MADBountyCoreV2.sol/BountyVaultV2.json`.

## 2. On-chain readback vs V2-SPEC.md and DeployV2.s.sol
Command: `cast call` for each getter. Output matches the script's own asserts and the spec:
```
MADBountyCoreV2: feeBps 500, MAX_FEE_BPS 500, MIN_DEPOSIT_BPS 1000, MIN_REWARD 1e6, MAX_REWARD 1e9,
  MIN_REWARD_MAD 5e20, MAX_REWARD_MAD 5e23, MAX_REVISIONS 3, MAX_BATCH 150, ROUTER_GAS 200000,
  NAME MAD Bounty, VERSION 2.0.0, usdc 0x036C...F7e, router 0x2D74...22F6, mad 0xa0eb...8bB3,
  feeAdmin 0x4a1447FC0466cECFCa2966E1116204E7906B5aF7, deployer 0xdb04...d720, vaultImpl 0xdF75...8e59
FeeRouter: usdc 0x036C...F7e, ops 0x4a14...5aF7, sink 0xBB38...f0EC, core 0xaC38...E099, deployer 0xdb04...d720,
  REF_BPS 1000, OPS_BPS 3000, P0 2000, LP_TARGET 1e10, ALLOC_CAP 1e25, SUNSET_DELAY 63072000 (=730d),
  launched false, sunsetted false, payablesTotal 0, isTeam(0x4a14...5aF7) true
GenesisSink.token() = 0xa0ebA62fD14F575682254Fa76DbB281F00eb8bB3 (= core.mad)
Panel/OnchainCheck/HashReveal/MADReceiptsV2/BountyVaultV2Impl .core() = 0xaC380f82D8adB26271C50E37e5271da4602eE099
manualHash 0x66fe71c2...976bba; sha256(git show 43bd730:docs/V2-SPEC.md) = same; sha256(HEAD docs/V2-SPEC.md) = same
```
Finding: all pass. feeAdmin (EOA) != router, so the router does not hold the fee role. The sink is the CREATE2 stub, and its `token()` equals `core.mad`. Severity: none.
Notes:
- N1 (Info): `BountyVaultV2Impl.asset()` reverts. `BountyVaultV2` exposes only `core` (immutable), `send` and `burn`, so this is my probe's mistake, not a defect.
- N2 (Info/known): manualURI pins V2-SPEC.md at 43bd730, not a frozen `site/manual/v2.txt`. `DeployV2.s.sol` says mainnet must re-pin.
- N3 (Info): `reserve()` reads 850000 (0.85 USDC). I did not reconcile it against the individual paid bounties.
- N4 (Info): `deployments/base-sepolia-v2.json` `commit` is eb2c66b and I did not diff src between eb2c66b and HEAD. The bytecode match in section 1 covers this for the deployed contracts.
- N5 (Info): the router `SUNSET_AT` value was read (1859412380) but I did not compute it against the deploy timestamp. The only on-chain check is the script's own assert.

## 3. Spec flows vs deployments/e2e-v2.log and e2e-v2-state.json
Basis: I read the whole log. I did not grep it for each flow, and I did not diff it against the test suite.
PASS in the log (representative): deposit 10% with no $1 floor; lowerFee by non-admin reverts NotAllowed; lowerFee raise reverts BadParam; setMad and setCore are one-shot; cancel and refundExpired (#1, #2, #12 refunds the funder); accept with referral and reserve and allocation booking (#3); settleWithSig (#4); reject and reverse (#6); reject and reverseWithSig (#7); extendReview (#8); revisions 1-3, a 4th revision reverts, and a stale sig reverts (#9); postFor with a funder sig, plus wrong-key and replay reverts; postBatch (#15-17); MAD asset with fee burn (#13); Panel 2-of-3 revise and accept (#14); HashReveal accept (#18); OnchainCheck accept (#19).

Pending, with timed actions in e2e-v2-state.json (none due yet as of ~2026-12-03 23:59 UTC; due times converted from the log's own 'next due 00:32 UTC'):
- #10 abandon_then_cancel (2026-12-04 ~00:32:59Z)
- #11 walkaway_reclaim (~00:33:05Z)
- #20 reject_unmet (~00:41:09Z)
- #5 finalize_burn (~2026-12-04 23:32:53Z)
- #8 timeout payout (~23:33:29Z)
The state file has `rebuilt_from_log: true`, so it was reconstructed, not the original.

Spec-required flows with no PASS and no pending entry:
1. Successful `lowerFee` by feeAdmin, and the per-bounty fee lock after a cut. Only the two negative cases appear. Medium.
2. MADReceiptsV2 (spec 12.6): no `record` or `recordMany` line at all, so no live evidence. Medium.
3. HashReveal `rejectUnrevealed` success: only the early TooEarly revert appears (#18 was revealed and paid). Medium.
4. C8 foreign-core verifier rejection at post. Medium.
5. C5 `cancel`/`refundExpired` blocked after `everSubmitted`. Medium.
6. Post-launch fee split (30% ops), `launch`, `sunset` success and `claimRefund`. Only 'sunset before SUNSET_AT reverts' appears. The stub sink never launches, and sunset is 730 days out, so these cannot be shown live on this deploy. Low (testnet limitation).
7. Referrer == funder paying nothing, and the router `Unbacked` revert. Low.
8. Batch limits: more than 150 children, mixed asset or funder or referrer. Low.
9. Panel backup ladder, and a Panel or Poster-judged reject by silence-pays (timeout #8 is pending). Low.
10. MAD bounty cancel, timeout or reject paths; only MAD accept is shown. Low.

## 4. FAIL lines vs later PASS
13 FAIL lines, all in the first run (23:31:28 to 23:32:14). Cause: `ERC20: transfer amount exceeds balance` on `postBatch` (estimateGas) and on HashReveal post. The 11 other FAILs are fallout, with reverts BadState or NotAllowed on ids that never existed.
Later runs at 23:38 and 23:39 (CONTINUATION, after a worker->agent USDC top-up) cover each one. Child ids shifted from the assumed 13-15 to 15-17, because MAD (#13) and Panel (#14) took those ids:
- `postBatch parent 1 x3`, `parent 1 count 3, firstId, totalReward`, `childrenOf(1)` -> PASS (tx 0x375f...3b1757; childrenOf [15,16,17])
- `#13 parentId stored`, claim, submit, accept child, `parent 1 paidCount 1` -> PASS as `#15 ...` and `parent 1 paidCount 1`
- `#14/#15 cancel child` and `state Cancelled` -> PASS as `#16/#17 ...`
- `HashReveal: post #15` -> PASS as `HashReveal: post #18` (then claim, submit, reveal, Paid)
Continuation totals: 23 pass / 0 fail, then OnchainCheck 11 pass / 0 fail. The OnchainCheck zero-work flow (#20) stops after submit and is pending (`reject_unmet`).
Finding: every FAIL has a later PASS of the same flow under the shifted ids. Severity: none (pass). The re-run PASS lines use different labels from the FAIL lines, so they do not match by name.

## Not done
Sourcify status (already reported exact_match), `forge test`, mainnet. No repo files were edited apart from this report.
