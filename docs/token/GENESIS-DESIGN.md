# Genesis design note (Phase A, 12-04)

Binding inputs: TOKENOMICS.md §2, §7a; V2-SPEC §4; FeeRouter.sol; MADBountyCoreV2.sol. This note resolves every
pitfall in docs/prompts/MAINNET-TOKEN-BUILD-PROMPT.md §2 and freezes the shared interfaces. Lanes build against it.

## p₀ and tick math

p₀ = 0.002 USDC per MAD → raw price = 2000 / 1e18 (USDC 6dp, MAD 18dp). Token order is decided by
`sortTokens(mad, usdc)` at deploy; both orders must compile and test. At raw price 2000/1e18:
- MAD = token0: tick(p₀) = −338474 (floor), sqrtPriceX96 = 3543191142285914205922.
- USDC = token0: tick(p₀) = +338473 (floor), sqrtPriceX96 = 1771595571142957102961017161607260065.
MAD address sort is fixed only when Genesis deploys the token; compute the order in `run()` from the deployed
address and the USDC immutable. Rounding: snap every range bound outward to a multiple of 60 (tickSpacing of all
three candidate tiers is 60 on the 0.3%/0.05%? — no: spacing is 10 (0.05%), 60 (0.3%), 200 (1%). Read spacing from
`pool().tickSpacing()` and snap to it at runtime; never hardcode 60.

## Deployment shape (pitfalls 1–2)

Genesis is the only parent contract. Its constructor:
1. deploys `MADToken` (supply minted to Genesis — the CREATE2-factory mint trap is impossible),
2. deploys `BuybackBurner(address(this), uniV3Router, poolFeeTier)` — no fee hardcode: burner reads `genesis.pool()`,
3. stores router, treasury, uniV3 factory, position manager as immutables.

Script order (DeployV2Mainnet):
1. predict Genesis via the deterministic CREATE2 factory: salt = keccak256("MADBounty.v2.mainnet.genesis.1"),
   initcode = Genesis creation code + abi.encode(routerPredicted, treasury, uniFactory, posm, swapRouter).
   `routerPredicted = vm.computeCreateAddress(deployer, nonceAfterTwoPriorTx)` — count prior txs exactly.
2. `FeeRouter(USDC, ops=TREASURY, team=[TREASURY], sink=genesisPredicted)` (CREATE).
3. `MADBountyCoreV2(USDC, router, TREASURY, MANUAL_URI, MANUAL_HASH)` (CREATE, optimizer_runs=50).
4. `router.setCore(core)`.
5. Genesis via the CREATE2 factory; assert address == prediction.
6. `core.setMad(genesis.token())` — deployer's one core power; checked via `IGenesisToken(router.sink()).token()`.
7. Periphery (CREATE): Panel, OnchainCheck, HashReveal, MADReceipts.
Initcode risk: Genesis creation code embeds MADToken + burner creation code. Budget: MADToken init ≈ 5–6 KB,
burner ≈ 3–4 KB, Genesis ≈ 10–14 KB → may approach the 49,152 B EIP-3860 limit. Measure with
`forge inspect Genesis bytecode` early (lane B1 first deliverable). Fallback if over: MADToken and burner are
deployed by the script through the CREATE2 factory at predicted addresses and passed to the Genesis constructor,
which requires `mad.totalSupply() == 100M && mad.balanceOf(address(this)) == 100M` (funder = Genesis predicted
before the router exists: mint-to needs Genesis to exist first, so in the fallback the script moves the mint —
MADToken constructor takes `genesis_` and mints to it, verified by an immutable check in Genesis).

## Pool front-run (pitfall 3) — tier scan

Fee tiers tried in order [3000, 500, 10000]. For each tier, factory pool state:
- not created → `createPool` + `initialize` at p₀, use it;
- created but not initialized → `initialize` at p₀, use it;
- initialized, in-range liquidity == 0 → the first position mints at the initialized price, which an attacker set
  arbitrarily → treat as hostile UNLESS observed spot == p₀ ± 1 tick; else skip tier;
- initialized with in-range liquidity > dust (10 USDC) → hostile, skip tier.
All tiers hostile → `run()` reverts `PoolHostile`; the team waits and retries later (permissionless `run()` is
retryable — the one-shot flag sets only on success). `run()` must be re-enterable after revert (no state changes
before the pool is secured). Genesis exposes `pool()`; the burner and the ladder use it. Cardinality:
`increaseObservationCardinalityNext(1000)` immediately after the pool is secured.

## Positions

- Core: whole reserve USDC + `reserve / p₀` MAD over [p₀/100, 100·p₀] (bounds snapped outward to the pool's
  spacing grid). Minted via POSM; NFT held by Genesis; `decreaseLiquidity`/`collect` to anyone but treasury is
  unreachable — Genesis implements no path that transfers the NFT or burns liquidity. Leftover MAD from the core
  mint goes into the ladder; leftover USDC (dust) is forwarded to the burner at `run()`.
- Ladder: single-sided MAD, [p₀, 100·p₀] snapped inward (lower bound = grid ≥ tick(p₀) when MAD is token0;
  mirror for the other order), amount = 50M − coreMAD. NFT held by Genesis, same lock.
- `collectFees()`: collects both positions to TREASURY. Anyone.

## Accounting (pitfalls 6–8)

Book-keeping in Genesis (all uint256):
- `userLiability` = `router.allocationTotal()` frozen at run; decremented on each `claim()`.
- `teamClaimed`; team unclaimed = 20M − teamClaimed. Vesting: 0 before 365 d; else `20M × elapsed / (3 × 365 d)`
  (36 months total, cliff inside).
- Ecosystem: `ecoNet = 20M − (madBalance − userLiability − (20M − teamClaimed) − ladder/coreLeftovers)`.
  Compute at call time; refunds (cancel/expiry of an eco bounty pays the poster = Genesis) raise the balance and
  automatically restore headroom. `postEcosystemBounty` requires:
  `ecoNetAfter ≤ 20M × elapsed / (48 × 30 d)` AND `madBalance ≥ userLiability + teamUnclaimed + reward`.
  Invariant: user and team MAD are never spendable by the eco path (test by exhaustive bucket drain).
- `sweep()` burns `userLiability` only, after 180 d.

## Ecosystem bounty call

Treasury-only. Params forced: `asset = MAD`, `funder = 0` (poster = Genesis, refunds return), `referrer = 0`.
Approve exact reward, `core.post(p)`, decrement nothing (accounting is balance-derived). Cap per above.

## BuybackBurner

`buyback()` ≥ 7 d apart: `genesis.forwardBuyback()` (Genesis calls `router.pullBuyback()`, forwards USDC plus any
run-time USDC dust), quote the pool 30-min TWAP for the whole USDC amount, `minOut = quote × 98 / 100`, swap
exactInputSingle through SwapRouter02 on `genesis.pool()`'s tier, `mad.burn(mad.balanceOf(this))`. Reverts
`TwapNotReady` if the oracle window is short. Leftover USDC stays for the next round.

## Invariants (B1 must prove)

1. Supply: `Σ user claimed + teamClaimed + eco spent (net) + burned (all causes) + LP MAD + Genesis MAD balance
   == 100M` at every step.
2. User and team buckets unreachable by `postEcosystemBounty` under any balance state.
3. LP NFTs never transferable; no liquidity-decrease path exists.
4. Every USDC pulled by `launch()` lands in the pool or the burner.
5. `run()` reverts leave no state mutated (retryable).

## Interfaces (frozen in src/v2/token/interfaces/)

See `src/v2/token/interfaces/`. Lanes import from there only; changing an interface requires orchestrator sign-off.

## As built after review (12-05) — supersedes the tier-scan and position notes above

- **Pool (C-1, M-1):** only the 0.3% tier is used. If it is initialised off p0, `run()` realigns it: Genesis swaps
  its own LP-bucket MAD with `sqrtPriceLimitX96 = sqrtP0` (`zeroForOne = tick > t0` for both orders). Pre-launch only
  Genesis holds MAD, so any liquidity in the way is USDC-only and the attacker sells USDC at prices >= p0.
  The swap callback pays only the pool being realigned, only during that swap. MAD sold is `realignMadSpent`, taken
  out of the LP bucket. No fallback tiers.
- **Gas (B3-P1):** `preStage()` (anyone, after arm) creates/initialises the pool and grows cardinality by 200 per
  call; 5 calls reach 1000. `run()` then costs ~1.2M. Base caps every tx at 2^24 gas.
- **Positions (H-2):** core MAD capped so the ladder always gets >= MIN_LADDER = 5M; USDC above what the core can
  pair goes to the burner.
- **Buyback (C-2, H-1, L-1):** SwapRouter02 7-field ABI; execution bounded by `sqrtPriceLimitX96` at the 30-min TWAP
  price ±2% (price terms), partial fills allowed, whole USDC balance spent, remainder kept for the next round.
