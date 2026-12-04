# External AI audit — MAD Bounty v2 scope

Repository: https://github.com/mad-bounty/mad-bounty
**Pinned commit: `7d43eae6c018e93d395fd1c3a5fe4213c1823231`** (AUD-2 fail-closed fix + gas clarification)
Audit that commit only. A different commit means a different contract.

## In scope (7 files, ~1,730 lines)

| File | What it is | Sepolia (84532) |
|---|---|---|
| `src/v2/MADBountyCoreV2.sol` | Core escrow, `BountyVaultV2` (per-bounty clone), EIP-712 signatures | `deployments/base-sepolia-v2.json` |
| `src/v2/FeeRouter.sol` | Fee booking, referral, MAD allocation ledger, launch gate, sunset refund | same |
| `periphery/src/v2/AdapterBaseV2.sol` | Base for verifier adapters (`core()`, `onPost`) | — |
| `periphery/src/v2/PanelVerifierV2.sol` | N-of-M judge panel with backup ladder | same |
| `periphery/src/v2/OnchainCheckVerifierV2.sol` | Verdict from an on-chain staticcall | same |
| `periphery/src/v2/HashRevealVerifierV2.sol` | Commit-reveal verdict | same |
| `periphery/src/v2/MADReceiptsV2.sol` | On-chain reputation counters | same |

Compiler: solc 0.8.34, `via_ir = true`, optimizer on, `optimizer_runs = 50` for all seven files (core
24,395 B, under the 24,576 B EIP-170 limit; 24,662 B at 200 runs). Set by a `compilation_restrictions`
entry on the core in `foundry.toml`, which also covers everything that imports it; artifacts carry a
`.corev2` suffix.

Spec: `docs/V2-SPEC.md` (normative). Clause-to-test map: `docs/V2-TRACE.md`.

## Out of scope

- v1 (`src/MADBountyCore.sol`, `periphery/src/*.sol` outside `v2/`): live and immutable on Base mainnet; audited
  separately (`audit/external/SCOPE.md`, `audit/r2/`, `audit/r3/`).
- TypeScript (sdk/, mcp/, integrations/, app/, explorer/). `sdk/src/safetyV2.ts` is context: it is the
  worker-side gate that classifies a bounty's verifier before a claim.
- Test-only contracts: `MADTestToken` and `GenesisSink` in `script/DeployV2.s.sol` (Sepolia stand-ins for the
  Genesis MAD token and sink); everything under `test/`.
- Token / Genesis contracts (spec §12.7): not written yet.

## Already known — please do not re-report

From `audit/v2-internal/REPORT.md` (internal pass, 0 open Critical/High/Medium):

| ID | Sev | Summary | Status |
|---|---|---|---|
| AUD-2 | Low | C8 was fail-open: a contract verifier with no `core()` was accepted, leaving a bounty only timeout/expiry could end | **Fixed**: `_checkVerifierCore` now refuses any contract that is neither an adapter of this core nor ERC-1271-shaped; EIP-7702 accounts pass. Tests: `test/v2/audit/AUD2FixV2.t.sol` |
| IMD-1..6 | Med/Low | First external AI audit (IMD job 998c1b48, at 7d43eae) | 4 fixed, IMD-4/5 accepted with reasons: `audit/external/v2-imd/DISPOSITION.md` |
| AUD-9 | Info | After any submission the funder can never recover R, even if the worker abandons (griefer cost: D = 10% of R, gain 0) | **Accepted by design**: posting commits R |
| AUD-1/3/4/8 | Info | batch gas ceiling; batch `onPost` sees an unfunded vault; `hardDeadline` bounds revisions not total life; `silent` stats are poster-asserted | Docs |
| O-1 | Obs | `_postBatch` does not check the received delta (`_pull` does) | Accepted: `mad` is deployer-gated to the Genesis token |
| O-2 | Obs | Launch-gate counters can be fed by self-posted bounties (~5% fee) | Accepted: gate is advisory, not proof of demand |
| O-3..O-6 | Obs | `lowerFee(0)` allowed; dead `N_ASSETS`; unindexed admin events; `uint64 parentId` | Optional hardening |

Intended design (not findings): no owner, pause or upgrade; fee can only go down and is locked per bounty;
verifier silence pays the worker; reject burns R and D (no REFUND mode); 10% deposit with no dollar floor;
`setMad` once, deployer-only, must match the Genesis token.

## Where to look hardest

1. **Fund conservation.** Per vault: `balance == live escrow + owedTotal[id]`. Router:
   `usdc.balanceOf(router) == opsOwed + payablesTotal + reserve`. REPORT.md §5.
2. **Failed pushes.** A blacklisted / reverting recipient turns a payout into `owed`; `withdraw`, `retryBurn`,
   `retryFee`, `bookFee` must each deliver exactly once. `owed[id][router]` and `unbookedFee[id]` must stay
   mutually exclusive.
3. **Router hook isolation.** `onFee` runs with `ROUTER_GAS = 200_000` inside try/catch, guarded by
   `LowGas` (`gasleft() < ROUTER_GAS*64/63 + 20_000`). A hostile router or caller gas choice must not skip or
   double-book a fee.
4. **Signatures.** EIP-712 domain pins chainId and the core. Verdict/revise/reverse bind
   `id, worker, evidenceHash, round, noteHash`. `FundPost` binds `funder, poster, paramsHash, nonce, deadline`
   with a per-funder `fundNonce`. Claim authorisations are single-use per `(id, worker)` (`claimAuthUsed`).
   `_validSig` tries ECDSA, then ERC-1271.
5. **C8 / AUD-2 fix.** `_checkVerifierCore` is inline assembly to fit the size limit. Check the EIP-7702
   designator test, the two 50k-gas probes, and that no shape of contract can pass without being able to
   call `settle` or sign.
6. **Batches.** `postBatch` / `postBatchFor`: one `transferFrom`, homogeneous children, `parentId` linkage,
   independent settlement.
7. **Sunset.** `sunset()` only before launch; `claimRefund` pays allocation at P0 and cannot exceed `reserve`.

## Evidence already in the repo

- Unit/integration: `forge test --no-match-path 'test/Fork*'` (root) and `FOUNDRY_TEST=periphery/test forge test`.
- Stateful fuzz: `test/v2/fuzz/` (handler + invariants), two 256×300 campaigns, 0 invariant failures, all
  recovery paths reached: `audit/fuzz/v2/README.md`.
- Slither: `audit/v2-internal/slither-v2.json` (core+router, 44 results) and `slither-periphery.json`
  (adapters, 57), all dispositioned in REPORT.md §3. A root `slither .` skips `periphery/src/v2`.
- Mutation: 5/5 killed (REPORT.md §4).
- Live testnet (deployed from the pinned commit, block 67327572): core `0xd3A95F016C1f29574CE66ea5fB772E834bBeA1eD`,
  all 9 contracts Sourcify exact match (runtime + creation), `deployments/base-sepolia-v2-sourcify.json`.
  e2e `deployments/e2e-v2.log`: 176 pass, 0 fail on the immediate paths; 5 timed paths (expiry, abandon,
  walk-away, 24h timeout, 24h reject-burn) finish on chain time. Full local run with time warp: 225/225.
  OnchainCheck was skipped on the live run (fixture not redeployed); it ran live against the previous core
  and is covered by the periphery suite. The previous core `0xaC38…E099` (pre-fix) is kept for reference in
  `deployments/base-sepolia-v2-r1-pre-aud2.json`.

## Reproduce

```bash
git clone https://github.com/mad-bounty/mad-bounty.git && cd mad-bounty
git checkout <pinned commit>
git submodule update --init --recursive
forge test --no-match-path 'test/Fork*'
FOUNDRY_TEST=periphery/test forge test
audit/fuzz/v2/run_campaign.sh 256 300        # ~14 min
```

## Reporting

Open an issue on https://github.com/mad-bounty/mad-bounty/issues with the label `external-audit-v2`.
Put the report in `audit/external/v2-<vendor>/`. Each finding gets one disposition: **fixed before mainnet**
(core is not yet on mainnet, so core fixes are still possible), **periphery fix**, **docs/SDK**,
**accepted-by-design**, or **refuted** (with a PoC test).
