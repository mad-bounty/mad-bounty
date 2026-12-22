# Protocol v3 — opt-in Base USDC fork evidence

Status: **test evidence on a pinned public fork only.** No v3 contract is deployed; nothing here is a deployment claim, audit, or guarantee. The rules being checked are in `docs/V3-ARCHITECTURE.md`, sections "What destroy means in the candidate code" and "Value flows as implemented".

## How to run

```sh
BASE_V3_RPC=https://mainnet.base.org forge test --match-contract ForkV3Delivery -vv
```

- Fork: Base mainnet, chain id `8453`, block `73672461` (block timestamp `1797924867`).
- Token: Base USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`. At the pinned block `totalSupply()` is `4178915447351794` (4,178,915,447.351794 USDC) and the dead address `0x000000000000000000000000000000000000dEaD` already holds `26282838137` (26,282.838137 USDC). Tests therefore assert **deltas** against the dead address, not an absolute balance.
- No RPC env var means every test skips; nothing runs by default in CI or offline checks.
- The fork is read-only: tests deploy a fresh core, mint via `deal` to test actors only, and never broadcast or touch external state.

## What is covered

`test/ForkV3Delivery.t.sol` keeps the original contract `ForkV3Delivery` (four pre-existing tests, unchanged: `test_mad`, `test_rule`, `test_judge`, `test_mad_timeout`) and adds `ForkV3DeliverySink`. Both names match `--match-contract ForkV3Delivery`. The split exists only because the original file's `_run` exceeds the compiler's stack budget once more code shares the contract; the original contract's source is byte-identical apart from the closing brace.

| Test in `ForkV3DeliverySink` | What it shows |
| --- | --- |
| `test_mad_dead_address_withdrawal_exact` | MAD reject opens 24h cooling only: `sunkOf` 0, no credit, no token call. After cooling `finalizeReject` allocates R + D = 200e6 to the BURN credit and T = 5e6 to the finalizer; core balance stays 205e6. Closing sends no tokens. A separate `withdrawFor(id, BURN)` from a third party moves **exactly 200e6** to `0xdEaD`, leaves `totalSupply` unchanged, clears the BURN credit and `withdrawnOf` 200e6. `withdrawFor(id, sweeper)` and a second `withdrawFor(id, BURN)` revert `no credit`: nobody can redirect it. Poster credit is 0. |
| `test_judge_reject_dead_address_withdrawal_exact` | VerifiedJudge rejection sinks R + D at once with no cooling (`coolingUntil == 0`), returns T to the poster, and `finalizeReject`/`reverse` both revert `state`. Burn credit 200e6, exact transfer to BURN, supply unchanged. |
| `test_judge_silence_unresolved` | Judge silence: before the deadline `expireReview` reverts `not expired`; after it the outcome is `Unresolved`, R = 100e6 sinks, D = 100e6 returns to the worker, fee credit is 0, T = 5e6 goes to the caller. Worker receives exactly the stake refund and is not paid as verified. Exact withdrawals, core ends at 0, supply unchanged. |
| `test_cooling_reverse_inclusive` | At exactly `coolingUntil` (inclusive) a non-poster cannot reverse (`poster`), the poster can, and the result is `ReversedAccepted`: worker 195e6, fee 5e6, poster 5e6 (T), BURN credit 0. |
| `test_cooling_finalize_strict` | At exactly `coolingUntil`, `finalizeReject` reverts `cooling`. One second later `reverse` reverts `cooled`, and `finalizeReject` sinks 200e6 to the BURN credit. Withdraw to BURN is exact, supply unchanged. |
| `test_gas_finalize_and_withdraw` | Logs finalizer gas for one close and one dead-address withdrawal (below). |

Supply assertions: `totalSupply()` is compared to its value at the start of each test across reject, finalize, dead-address withdraw and tip withdraw. A transfer to the dead address reduces the contract balance and increases the dead balance; it does not change supply.

## Finalizer gas (measured)

From `forge test --match-contract ForkV3Delivery -vv`, fork block `73672461`:

| Caller action | Gas (units) |
| --- | --- |
| `finalizeReject(id)` (close after expired cooling) | 130,140 |
| `withdrawFor(id, BURN)` (dead-address withdrawal) | 43,596 |

Assumptions behind those numbers:

- Measured with `gasleft()` around the external call inside the Forge EVM at the pinned block. Each call is its own test transaction, so its storage slots are cold (EIP-2929): the numbers include cold account access and zero-to-nonzero slot writes, as a first finalizer would see them. Repeats in the same transaction (batching several finalizations in a multicall or a smart-account bundle) should be cheaper per item; that case is not measured.
- Excludes the 21,000 intrinsic transaction cost, calldata beyond the selector (`finalizeReject` is selector-only; `withdrawFor` adds one 32-byte argument), signature/validation overhead of any relayer or bundler, and any access list.
- Excludes the Base L1 data fee (the separate L1 component of an L2 transaction), which depends on the L1 base fee, calldata compression and blob conditions at execution time; it is not knowable at fork time.
- Cost illustration only, not a quote: at a Base L2 gas price of 0.006 gwei observed on 2026-12-22, close is about 151,140 × 0.006 gwei ≈ 9.07e-7 ETH including intrinsic gas, and withdraw is about 64,596 × 0.006 gwei ≈ 3.88e-7 ETH. No ETH price is assumed here.
- Liveness reading: T is poster-declared, 0 < T ≤ floor(R/20), so on the tested R = 100e6 (100 USDC) tip is 5 USDC and dwarfs both numbers at any plausible gas price. Underpriced tips remain a liveness risk exactly as the architecture says; these measurements do not remove it, they only show the cost is small and third-party callable.
- Gas is compiler- and layout-dependent (solc 0.8.34, `via_ir`, default runs). Any source change to the core invalidates the units and they must be re-measured; the test asserts only loose ceilings (close < 250,000, withdraw < 200,000) and logs the exact figures.

## Not claimed

- Not a mainnet deployment, audit or economic review; the pilot stays suspended.
- Not a guarantee that `0xdEaD` stays transferable under every future USDC policy — it transferred successfully at this pinned block, which is all this evidence covers.
- Nothing here assumes or tests v2 router compatibility.
