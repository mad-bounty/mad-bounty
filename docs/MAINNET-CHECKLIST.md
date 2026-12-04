# MAD Bounty v2 — Base mainnet deploy checklist

Operational tracker for the v2 + MAD token mainnet launch. Not part of the frozen manual
(`release/manual/v2.txt`, rendered from `docs/V2-SPEC.md`); update this file freely as steps complete.

| # | step | done | owner | evidence / notes |
|---|---|---|---|---|
| 1 | Manual freeze: render `docs/V2-SPEC.md` → `release/manual/v2.txt` (`release/render_manual.py`), pin sha256 as `MANUAL_HASH` in `script/DeployV2Mainnet.s.sol` | [x] | lane B4 + R3 fix | sha256 `8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464` (re-pinned after removing stale build-status text); serve at `https://madbounty.org/manual/v2.txt` byte-identical before broadcast |
| 2 | Build MADToken + Genesis + BuybackBurner (`src/v2/token/`), tests + invariants green, Genesis initcode ≤ 49,152 B | [x] | B1/B2/B6 | 358 root + 26 fork + 7 R1 regressions green; Genesis initcode 20,520 B; `audit/token-internal/receipts/01-final-gate.md` |
| 3 | Run `script/DeployV2Mainnet.s.sol` dry run against a Base mainnet fork (real Genesis artifact, real USDC/Uniswap) | [x] | orchestrator | `forge script --fork-url https://mainnet.base.org` (no broadcast): SIMULATION COMPLETE, all asserts pass; 9 txs, largest 7.81M gas (< 2^24); ~24.0M total |
| 4 | Stephen signs: approves the deploy, funds a one-time deployer key, broadcast `DeployV2Mainnet.s.sol` | [ ] | Stephen | write `deployments/base-mainnet-v2.json` from the broadcast file |
| 4b | Launch day (later, when the gate passes): treasury `arm()`; anyone calls `preStage()` until `preStageDone` (5 txs); then `run()` | [ ] | treasury | each tx < 2^24 gas (fork: 9.1M / 4.46M ×4 / run 1.2M). `run()` without preStage cannot be mined on Base |
| 5 | Mainnet e2e sweep against the deployed v2 graph | [ ] | orchestrator | real-USDC smoke: post / claim / submit / settle / fee booking / referral |
| 6 | Sourcify verify all 12 contracts (FeeRouter, MADBountyCoreV2, BountyVaultV2 impl, Genesis, MADToken, BuybackBurner, PanelVerifierV2, OnchainCheckVerifierV2, HashRevealVerifierV2, MADReceiptsV2, + any library/impl clones reported by the broadcast) | [ ] | orchestrator | exact_match ×12 |
| 7 | npm publish SDK + MCP with `DEPLOYMENTS[8453]` v2 addresses (post to v2 by default) | [ ] | orchestrator | needs explicit go; no publish from sprint lanes |
| 8 | Explorer cron switched to Base mainnet v2 core | [ ] | lane B5 | |
| 9 | Push branch(es) / merge to `main` | [ ] | orchestrator | after steps 3–6 receipts; never from lanes |
