# Token build — review findings disposition (internal, 12-05)

Sources: adversarial reviews R1 (economic/Uniswap), R2 (access/accounting/vesting), R3 (deploy/integration),
fork suite B3. All findings triaged; every Critical/High/Medium is either fixed with a regression test or
listed below as accepted with its reason.

## Fixed (commit references)

| # | Finding | Fix commit |
|---|---|---|
| R1-C1 / R1-M1 | Pool-poison permanent launch DoS; forced fee-tier downgrade | B6 lane (realignment; 0.3% tier only) |
| R1-C2 | Buyback always reverts (wrong SwapRouter02 ABI) | B6 lane (7-field struct) |
| R1-H1 / R1-L1 | minOut ignores own price impact; dust never swapped | B6 lane (sqrtPriceLimitX96 + whole-balance spend) |
| R1-H2 | run() dead at reserve > $100k | B6 lane (coreMAD capped, excess to burner) |
| B3-P1 | run() gas > Base per-tx cap | B6 lane (preStage()) |
| R2-F1 / R1-M2 | No way to cancel an eco bounty | 5376fda |
| R2-F2 | lastBuyback written after external calls | 5376fda |
| R2-F4 | No IERC721Receiver on Genesis | this commit |
| R3-M1 | Stale "not yet on npm" in frozen manual | 03519e1 (manual re-hashed) |
| R3-L1 | MCP write results lack core_version | 03519e1 |
| R3-H1 | Dry-run used Genesis stub | real-artifact prediction test added (test_realGenesis_predictMatchesDeployed, PASS) |

## Accepted by design

- **R1-L2 (buyback sandwich, < 2%).** Bounded by the TWAP-2% execution limit. Moving a 30-minute TWAP on
  Base requires holding the price against arbitrageurs for 30 minutes. Accepted.
- **R1-INFO (TWAP tick rounding, ~0.01%).** Truncation vs rounding on the average tick. Accepted.
- **R1-INFO (lpDust).** Wei-level. Excluded from the eco budget; cannot widen the cap. Accepted.
- **R2-F3 (eco cap = 1440 days, not calendar 48 months).** Code and tests agree on 30-day months; the spec
  does not define month length. The bucket fully opens 21 days earlier than calendar reckoning. Accepted;
  30-day months are the definition.
- **R3-L2 (TREASURY is an EOA).** Custody decision outside code. Stephen holds the key; a multisig migration
  can replace the EOA only before deploy (it is an immutable constructor arg). Flagged in the sign-off report.
- **R3-L3 (--v2-json path outside --out).** The cron invocation uses a pinned path; not attacker-reachable.
  Accepted.
- **R3-I2 (checklist evidence fields).** Bookkeeping; filled as steps complete.

## Open (none blocking after R2 fixes)

- External security review of `src/v2/token/` remains recommended before broadcast; declined by Stephen 12-04.

---

## R2 — Second review (12-05, Slither + manual read + 63-test regression)

### Fixed

| # | Finding | Severity | Fix |
|---|---|---|---|
| R2-B1 | `BuybackBurner.lastBuyback` written after `forwardBuyback()` — zero-USDC early return left cooldown unset, allowing repeated empty calls | Med-Low | Move `lastBuyback = block.timestamp` to before the external call (CEI). Test updated to assert cooldown advances on zero-USDC path and that an immediate retry reverts. |
| R2-B2 | `BuybackBurner._quote()` dead code — no internal or external caller | Low | Deleted. |

### Slither result after fixes
40 findings (down from 42). All remaining items are false positives or informational — full triage in the R2 review message. No Critical, High, or Medium items remain.

### Swarm audit (auditcode, 12-05)
Scope: `src/v2/token/` (MADToken, Genesis, BuybackBurner, interfaces). Zero confirmed findings.

One HIGH raised by the swarm: "TWAP tick passed to getSqrtRatioAtTick is wrong." **False positive.**
`TickMath.getSqrtRatioAtTick(tick)` already computes `sqrt(1.0001^tick)·2^96` — the correct sqrtPriceX96 for a pool at that tick. At tickAvg=338473 (launch price) the contract produces 1.7716e36, matching `SQRT_P0_USDC0`. The 2% limit is 1.789e36, exactly 100995/100000 of the TWAP spot. The swarm's PoC compared the contract's correct output against `getSqrtRatioAtTick(169236)` (the sqrt price of a pool at *half* the tick, 4775× from true spot), declared the difference a bug, and produced three tests that PASS against the wrong baseline. The swarm's own fourth sanity test FAILS. Dismissed.

All other findings in the engagement journal are from prior sessions (kuro.sol, MADBountyCore v1, INTEGRA); not in scope.
