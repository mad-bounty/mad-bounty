# External AI audit — scope

Repository: https://github.com/mad-bounty/mad-bounty
Pinned commit: `ef62e32` (Base mainnet deploy, 2026-11-27). The in-scope files are byte-identical at every later
commit to date (`git diff ef62e32 HEAD -- src/MADBountyCore.sol periphery/src/` is empty), so a report on
`ef62e32` describes the bytecode that is live. All 8 contracts are Sourcify exact_match.

## In scope (10 files, 1,470 lines, ~1,087 non-blank non-comment)

| File | Lines | Live address (Base 8453) |
|---|---|---|
| src/MADBountyCore.sol (+ BountyVault clone) | 414 | 0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850 |
| periphery/src/AdapterBase.sol | 115 | (base of the 5 adapters) |
| periphery/src/BytesSearch.sol | 32 | (library) |
| periphery/src/FallbackVerifier.sol | 125 | deployments/base-mainnet.json |
| periphery/src/OnchainCheckVerifier.sol | 106 | deployments/base-mainnet.json |
| periphery/src/HashRevealVerifier.sol | 80 | deployments/base-mainnet.json |
| periphery/src/TeeMLVerifier.sol | 274 | deployments/base-mainnet.json |
| periphery/src/MultiVerifier.sol | 107 | deployments/base-mainnet.json |
| periphery/src/MADReceipts.sol | 131 | deployments/base-mainnet.json |
| periphery/src/MADAttest.sol | 86 | deployments/base-mainnet.json |

## Out of scope

- `src/MADBounty.sol` — superseded v0 prototype, never deployed.
- `test/redo/judge/ReExecJudge.sol` and everything under `docs/proposals/` — v2 design work, not deployed. v2 gets
  its own audit when its code is final.
- SDK / MCP / ai-sdk / app (TypeScript). The SDK safety gate (`sdk/src/safety.ts`) is context only.

## Known issues (internal rounds; vendors should not re-report these as new)

| Round | ID | Sev | Disposition |
|---|---|---|---|
| r1 | L-01 claimAuthorizer replay | Low | Fixed in core before deploy (`claimAuthUsed`) |
| r1 | L-02 burn ignores return | Low | Fixed in core before deploy (`owed[id][BURN]`, retryable) |
| r1 | L-03 verifier-with-code ECDSA | Low | Fixed in core before deploy (`_validSig`: ECDSA then ERC-1271) |
| periphery | C-01 accept-only adapters | Critical | Fixed before deploy: `rejectUnmet` / `rejectUnrevealed` (e8f4138) |
| periphery | C-02 TeeML worker-blockable reject | Critical | Fixed before deploy: `rejectUnproven`, evidence ≤8 KB (e8f4138) |
| periphery | H-01 post/configure race | High | Fixed before deploy: `Params.verifierInit` + `onPost` (e8f4138) |
| periphery | M-01 TeeML verdict parsing | Medium | Fixed before deploy: exactly one `VERDICT:` token (e8f4138) |
| r2 | M-01/L-01..L-07, I-01..I-03 | ≤Low | See audit/r2/TRIAGE.md (fixed, refuted, or accepted by design) |
| r3 | F-1 REFUND gate trusts adapter address | High | Off-chain: SDK/MCP gate reads per-bounty config (9b330b6); docs corrected (4aa01d4). By design on-chain: the agent chooses the config |
| r3 | F-1c HashReveal junk commitment | High | Fixed before deploy: REFUND reject must open the commitment |
| r3 | F-2 rejectUnmet 63/64 gas starvation | Medium | Fixed before deploy: `LowGas` guard |
| r3 | F-3 outsider-falsifiable check | Low | Docs: use monotonic checks |
| r3 | I-1 `\u0056ERDICT` escape | Info | Fixed before deploy |
| r3 | I-2 low-entropy HashReveal | Info | Docs: ≥64 bits of entropy |

Design choices that are intended (not findings): verifier silence pays the worker; reject burns reward+deposit (BURN)
or refunds the reward and burns the deposit (REFUND); no owner, pause, or upgrade; fee can only be lowered.

## Disposition of external findings

The contracts are immutable. Every external finding is answered with one of: **periphery fix** (new adapter
deployment), **v2** (core change, next version), **docs/SDK** (off-chain gate), **accepted-by-design**, or
**refuted** (with a PoC test). Reports go in `audit/external/<vendor>/`; the site lists each finding with its
disposition and fix commit.
