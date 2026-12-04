# Final gate (12-05, main @ 2807f07+)

All commands run on main after merging B1–B6. Real output; nothing copied from a subagent.

| suite | command | result |
|---|---|---|
| forge root | `forge test --no-match-path 'test/Fork*'` | 358 passed, 0 failed (baseline 287) |
| forge periphery | `FOUNDRY_TEST=periphery/test forge test` | 210 passed, 0 failed (unchanged) |
| fork: launch e2e | `forge test --match-path 'test/ForkGenesis*' --fork-url https://mainnet.base.org` | 26 passed, 0 failed (both token orders) |
| fork: R1 regressions | `forge test --match-path 'test/ForkRegressionR1*'` (pinned block 66121445) | 7 passed, 0 failed |
| deploy dry-run | `forge test --match-path 'test/v2/DeployV2Mainnet*'` | 8 passed, 0 failed (incl. real-Genesis CREATE2 prediction) |
| sdk | `npm test` | 90 passed (baseline 81) |
| mcp | `npm --prefix mcp test` | 26 passed |
| ai-sdk | `npm --prefix integrations/ai-sdk test` | 50 passed |
| app | `npm test` | 151 passed, 0 failed |
| explorer | `pytest explorer/tests` | 25 passed (baseline 13) |

Invariants: 5 Genesis invariants, 256 runs each, 0 failures.

## Audited code
- `git diff 7a5c93b HEAD -- src/v2/MADBountyCoreV2.sol src/v2/FeeRouter.sol periphery/src/v2` is empty.
- Core runtime vs deployed Sepolia core 0xc0366200…566B: 24,495 B both; 0 differing bytes outside the
  960 immutable-reference bytes; CBOR metadata identical. EIP-170 headroom 81 B.

## Manual
- `release/manual/v2.txt` sha256 = 0x8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464
  = `MANUAL_HASH` in script/DeployV2Mainnet.s.sol. Render is deterministic (two runs, no diff).

## Mainnet gas (Base fork, per-tx cap 2^24 = 16,777,216)
- preStage(): 5 calls; first 9.1M, then 4.46M each.
- run() after preStage: 1.20M (clean) / 1.36M (all three tiers poisoned, realigned).
- run() without preStage: ~28M; does not fit; reverts with no state change (tested).

## Sizes
Genesis runtime 17,098 B / initcode 20,520 B (EIP-3860 limit 49,152). BuybackBurner 4,604 B. MADToken 3,345 B.
