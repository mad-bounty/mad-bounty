# MAD Bounty v2: token contracts + mainnet readiness (orchestrator prompt)

You are the orchestrator: a senior Solidity engineer who also writes and reviews prompts for subagents. Build the MAD
token contracts, deploy tooling, explorer and SDK updates, verify everything, and loop until the tree is ready for
Stephen's mainnet sign-off. **You do not deploy, broadcast, push, publish or spend.** Stop at the sign-off report.

## 0. Ground rules (binding)

- Repo `~/projects/mad-bounty`, branch `main`. Start from the HEAD after commit `1927811`. Never create files at the repo root.
- Load `skill_view('mad-bounty')` and its `references/token-build-decisions.md`, plus `parallel-agent-code-integration` and
  `subagent-orchestration`, before you start.
- **Sources, in priority order:** the code in `src/v2/` → `docs/TOKENOMICS.md` (§7a is the binding Genesis spec) →
  `docs/V2-SPEC.md`. **Never build from** `docs/proposals/archive/*`, `sim_v3.py` T1–T9, or any earlier sprint prompt.
  Where this prompt and TOKENOMICS §7a disagree, stop and ask.
- **Audited code is frozen.** `src/v2/MADBountyCoreV2.sol`, `src/v2/FeeRouter.sol` and `periphery/src/v2/*`: no edits,
  not even comments. Changing them changes the metadata hash and breaks the Sepolia Sourcify match. If a new finding
  needs one of them changed, stop and report it.
- **Subagents:** always `delegate_task(option="deep")`. A result that carries a "Model fallback" notice is discarded
  and the task is redone on opus. Each code subagent works in its own git worktree on its own branch
  (`git worktree add ../madb-wt-<lane> -b sprint/<lane>`). Only the orchestrator merges into `main`, staging explicit
  paths. Pass every subagent the context it needs: it knows nothing about this conversation.
- **Never:** run a mainnet transaction, `--broadcast`, `git push`, `npm publish`, or start a paid audit job; print,
  log or commit anything under `~/.secrets/`; touch `site/explorer/` (written by cron) or write `site/manual/v2.txt`
  before sign-off (§5). Read-only Base mainnet RPC reads for fork tests are allowed (`https://mainnet.base.org`).
- **Verification:** every claim in a report needs real command output behind it. Measure test counts; don't copy them.
  A subagent's "all green" doesn't count until you re-run it.
- Toolchain: `export PATH=$HOME/.foundry/bin:$PATH`. OpenZeppelin 5.1.0 is in `lib/`. Uniswap v3 is **not** vendored.

## 1. Facts the design depends on (verified 12-04, do not re-derive differently)

- FeeRouter has no `ISink` and no `onLaunch`. `launch()` and `pullBuyback()` accept calls only from `sink` (Genesis).
  `launch()` sends the whole reserve to Genesis, once, and reverts below $10k (`BelowTarget`), while fees are still
  pending (`PendingFees`) or after `sunset()`. `pullBuyback()` sends the post-launch reserve to Genesis. `claimOps()`
  pays the immutable `ops` (the treasury) only. Gate getters: `externalFunders()` and `externalNetFees()`.
  Allocations: `allocationOf(a)` and `allocationTotal()`, frozen once launched. `ALLOC_CAP = 10M`, `P0 = 2000`.
- Core: `setMad(mad_)` is deployer-only and set-once. It requires `IGenesisToken(router.sink()).token() == mad_`.
  `post(Params)` pulls the reward from `msg.sender`. When the funder field is zero, refunds go to the poster.
  `MIN_REWARD_MAD = 500e18` and `MAX_REWARD_MAD = 500_000e18`. A MAD bounty must have `referrer == 0`.
- Base mainnet: USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`, treasury `0x4a1447FC0466cECFCa2966E1116204E7906B5aF7`,
  CREATE2 factory `0x4e59b44847b379578588920cA78FbF26c0B4956C`, UniV3 factory `0x33128a8fC17869897dcE68Ed026d694621f6FDfD`,
  NonfungiblePositionManager `0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1`, SwapRouter02 `0x2626664c2603336E57B271c5C0b26F421741e481`.
  Confirm each address has code on a fork before it is used.
- p₀ = 0.002 USDC per MAD, so the raw price is 2000 / 1e18. The token order depends on the MAD address. If MAD is
  token0: sqrtPriceX96 ≈ 3543191142285914205922, tick ≈ −338474. If USDC is token0: tick ≈ +338473. Both branches
  must work and be tested, or the deploy must pin the order deterministically and assert it.

## 2. Pitfalls already found (your design must handle each one, with a test that names it)

1. **CREATE2 mint trap.** If MADToken mints to `msg.sender` and is deployed through the CREATE2 factory, the factory
   receives the 100M and they are lost. Required design: **the Genesis constructor deploys MADToken** (the full supply
   is minted to Genesis, and `token()` returns it). Prefer that Genesis also deploys BuybackBurner, so no setters
   exist. If the initcode exceeds EIP-3860 (49,152 B), fall back to deploying them from the script at predicted
   addresses, guarded by immutable checks.
2. **Address prediction.** The router needs `sink` = Genesis's address before Genesis exists, and Genesis's
   constructor takes the router as an argument. Predict the router with CREATE (deployer nonce), predict Genesis with
   CREATE2 using initcode that includes the router address, then deploy the router, then Genesis, then assert both
   predictions.
3. **Pool front-run / DoS.** MAD's address is public for months before launch. Anyone can create and initialise the
   MAD/USDC 0.3% pool at a wrong price, or add USDC liquidity to it. `run()` must still launch at p₀, lose no funds,
   and not be permanently blockable. Specify the resolution yourself (for example: realign with a bounded swap when
   in-range liquidity is zero, and fall back to the 1% or 0.05% tier otherwise; BuybackBurner reads `pool()` from
   Genesis instead of hardcoding a fee). Write it up in the design note and fork-test every branch.
4. **Single-sided ladder side.** MAD-only liquidity is valid only when the whole range is on the correct side of the
   current tick. Choose tickLower and tickUpper after rounding to a multiple of 60 so this holds for either token order.
5. **TWAP availability.** Raise the observation cardinality at pool creation. `buyback()` must revert with a clear
   error, not misbehave, until a 30-minute window exists.
6. **Ecosystem accounting.** Refunds of cancelled or expired ecosystem bounties land in Genesis as plain transfers.
   Keep explicit liabilities: `userLiability = Σ unclaimed user allocation` and `teamLiability = 20M − teamClaimed`.
   Define `ecoAvailable = balance − userLiability − teamLiability`. A post is allowed only if
   `ecoPostedGross + amount ≤ ecoCap(t) + ecoReturned`, where `ecoReturned = ecoAvailable − (20M − ecoPostedGross)`.
   Prove by invariant that user and team MAD can never be spent on bounties.
7. **Leftovers from the core position.** The position manager mints the liquidity-limited amount. Leftover MAD stays
   in the liquidity bucket and goes into the ladder. Leftover USDC goes to BuybackBurner. Nothing gets stranded.
8. **Sweep vs. team and ecosystem funds.** `sweep()` burns only the remaining user liability, never anything else.

## 3. Contract spec (TOKENOMICS §7a, made concrete)

All under `src/v2/token/`. Pragma `^0.8.24`. MIT license. They must not import `MADBountyCoreV2.sol` (use minimal
interfaces) so they stay out of the 50-run compilation restriction. Uniswap: write minimal interfaces. For math
(TickMath, FullMath, LiquidityAmounts, the oracle consult), vendor 0.8-compatible sources with license headers kept;
GPL-2.0-or-later Uniswap sources are acceptable (Stephen 12-04). Place them under `src/v2/token/vendor/`.

- **MADToken**: OZ `ERC20` + `ERC20Permit` + `ERC20Burnable`. Name "MAD", symbol "MAD", 18 decimals. The constructor
  mints exactly 100,000,000e18 to the deployer (Genesis). No owner, no other mint.
- **Genesis**: `token()`, `pool()`, `burner()`, plus immutables router, treasury, factory and position manager.
  - `arm(bool legC)`: treasury only, callable once. It attests the off-chain gate legs, and design-partner leg C if
    true.
  - `run()`: anyone, once, after `arm`. It requires `externalFunders ≥ 3 || externalNetFees ≥ 1000e6 || armedLegC`,
    then:
    1. calls `router.launch()`;
    2. creates or aligns the pool and raises its observation cardinality;
    3. mints the core position (USDC reserve + reserve/p₀ MAD over [p₀/100, 100·p₀]);
    4. mints the ladder (rest of the 50M, single-sided over [p₀, 100·p₀]);
    5. burns `10M − allocationTotal`;
    6. sets `genesisAt`.
  - `claim()`: pays `allocationOf × min(elapsed, 30d) / 30d − claimed`.
  - `sweep()`: after 180 days, burns the remaining user liability.
  - `teamClaim()`: pays the treasury. Nothing vests before 365 days; from the cliff, the vested amount is
    `20M × elapsed / (3 × 365 days)`, reaching 100% at 3 × 365 days.
  - `postEcosystemBounty(Params)`: treasury only. It forces `asset = MAD`, `funder = 0`, `referrer = 0`, approves the
    exact reward and calls `core.post` (core read from `router.core()`). The cap is per pitfall 6.
  - `collectFees()`: anyone. It collects both positions' trading fees to the treasury.
  - `forwardBuyback()`: callable only by `burner`. It calls `router.pullBuyback()` and sends the USDC to the burner.
  - Liquidity can never be removed, and nothing can transfer either position NFT.
- **BuybackBurner**: `buyback()`, anyone, at most once per 7 days. It calls `genesis.forwardBuyback()`, takes the
  30-minute TWAP quote, sets `minOut = quote × 98%`, swaps exact-input through SwapRouter02 on `genesis.pool()`'s fee
  tier, and burns all MAD it holds. It emits USDC in and MAD burned. No owner, no setters.
- **Events** for every state change. **NatSpec** on every external function.

## 4. Execution plan (lanes run in parallel where marked ∥)

**Phase A (orchestrator, sequential, about 30 min).**
1. Baseline: record the real counts of:
   - `forge test --no-match-path 'test/Fork*'`
   - `FOUNDRY_TEST=periphery/test forge test`
   - `forge build --sizes` (core size)
   - the sdk, mcp, ai-sdk, app and explorer suites.
2. Write `docs/token/GENESIS-DESIGN.md` (≤ 2 pages): your resolution of every §2 pitfall, the exact function
   signatures, the tick constants for both token orders, the invariants list, and the gas and initcode-size budget.
3. Write `src/v2/token/interfaces/*.sol` (Genesis, Burner, Uniswap minimal, router and core minimal) and commit them.
   Every lane builds against these frozen interfaces.

**Phase B (∥, 5 subagents, separate worktrees).**
- **B1 Token + Genesis**:
  - Contracts per §3.
  - `test/v2/token/Genesis.t.sol`, unit tests with mocks: claim at t=0/15d/30d/31d, sweep at 180d±1, team at
    cliff−1/cliff/mid/full, ecosystem cap at multiple t and after refunds, arm/run access and the gate legs, the
    `run` revert paths, double-run.
  - `test/v2/token/GenesisInvariant.t.sol`: supply conservation (Σ buckets + burned == 100M), user and team MAD
    never reachable by `postEcosystemBounty`, LP never removable, and the USDC from `launch()` fully placed
    (pool + leftover to burner).
- **B2 BuybackBurner + oracle lib**: the contract, unit tests (7-day cooldown, TWAP-not-ready revert, slippage revert,
  happy path burns everything, nothing left in the contract).
- **B3 Fork suite**, after B1 and B2 merge: `test/ForkGenesis.t.sol` on a Base mainnet fork covering:
  - the full `DeployV2Mainnet` flow (no broadcast);
  - fake fees through the real core until the reserve passes $10k;
  - arm, run, with real Uniswap pool and positions;
  - assert price == p₀ ± 1 tick and both NFTs owned by Genesis;
  - claims, a real swap, `collectFees` going to the treasury;
  - warp 30 min, then buyback burns;
  - each pitfall-3 front-run variant;
  - both token orders (force with salts).
- **B4 Manual + deploy script**:
  1. Make V2-SPEC timeless: status lines say what *is*, with no "being built" and no dates of status.
  2. Move the mainnet checklist into a new `docs/MAINNET-CHECKLIST.md` rather than spec §13, so the frozen manual
     doesn't carry a status list.
  3. Render V2-SPEC to plain text at `release/manual/v2.txt` (unpublished path): headers in caps with underlines,
     tables as aligned columns, links as bare URLs, nothing dropped. Add a script to re-render deterministically.
  4. Record `sha256`.
  5. Write `script/DeployV2Mainnet.s.sol`, modelled on `script/DeployV2.s.sol`:
     - chain guard 8453 and code-existence guards;
     - all constants pinned, `MANUAL_URI = "https://madbounty.org/manual/v2.txt"`, `MANUAL_HASH` = that sha256;
     - order per pitfalls 1–2: router (CREATE, sink predicted) → core → Genesis (CREATE2, deploys MAD + burner) →
       `router.setCore` → `core.setMad(genesis.token())` → the 4 periphery contracts;
     - post-deploy asserts on every wiring, `totalSupply == 100M` held by Genesis, the deployer holding no power,
       and core ≤ 24,576 B;
     - `test/v2/DeployV2Mainnet.t.sol` that dry-runs it the way `DeployV2.t.sol` does.
- **B5 Explorer + SDK/MCP + docs**:
  - Explorer v2 cards in `explorer/*.py` only:
    - core version and asset on each card;
    - v2 state names from the core enum: Open, Claimed, Submitted, Rejected, Paid, Burned, Cancelled;
    - `--net` selects `deployments/base-<net>-v2.json`, falling back when the mainnet file is absent;
    - tests, and a manual build to a temporary output directory.
  - SDK/MCP: every bounty result carries `coreVersion`. Post to v2 by default **only when a v2 core is configured
    for that chain**; otherwise use v1. No zero-address placeholder that would break mainnet posting. Add tests.
  - `docs/WORKER.md`: a short v2 section on USDC vs MAD and `abandonedBy`. `docs/USE-CASES.md`: one sentence that v2
    supports MAD bounties.
  - Two commits: explorer, then SDK/MCP/docs.

Each lane prompt you write must contain:
- the §0 rules and the §1 facts;
- the relevant §2 pitfalls and §3 spec slice;
- its worktree path;
- its exact acceptance commands;
- "report real command output, the files changed and the commit SHAs".

**Phase C (orchestrator).** Merge in order B1 → B2 → B4 → B3 → B5, with the full gate after each merge.

**Phase D (∥, 3 adversarial reviewer subagents, read-only, fresh context, each given only the code and §3).**
- **R1, economic and Uniswap attacker:** pool front-run, price manipulation around `run` and `buyback`, sandwiching,
  TWAP games, leftover theft.
- **R2, access, accounting and vesting:** every path that moves MAD or USDC, rounding, double-claim, ecosystem cap
  bypass, sweep scope, reentrancy through token and NFT callbacks.
- **R3, deploy and integration:** predictions, CREATE2 trap, chain guards, the manual hash path, setMad wiring, SDK
  and explorer correctness.

Each reviewer must deliver PoC tests for anything Medium or above.

**Phase E (loop).** Fix every Critical, High or Medium finding with a regression test that fails first (save the
failing output). Low and Info findings: fix them, or accept them in `audit/token-internal/DISPOSITION.md`. Re-run
Phase D on the changed code until a full round finds no Medium or above, with **at most 3 rounds**; past that, stop
and report. Also run Slither on `src/v2/token` and a 256-run × 500-call invariant campaign.

**Phase F (gate).** All of the following must show 0 failures:
- root `forge test --no-match-path 'test/Fork*'`;
- the periphery suite (unchanged count);
- `forge test --match-path 'test/ForkGenesis*' --fork-url https://mainnet.base.org`;
- sdk, mcp, ai-sdk, app;
- explorer pytest via `~/.hermes/cache/scratch/pyt/bin/python`;
- `forge build --sizes`: core still ≤ 24,576 B and byte-identical to the Sepolia-deployed runtime;
- `git diff 7a5c93b -- src/v2/MADBountyCoreV2.sol src/v2/FeeRouter.sol periphery/src/v2` is empty;
- `sha256sum release/manual/v2.txt` equals `MANUAL_HASH`.

## 5. Final report to Stephen (≤ 600 words, then stop)

1. What was built, with commit SHAs. Unpushed.
2. Every suite's measured pass/fail counts, before and after.
3. Review rounds: findings by severity and their disposition.
4. The manual sha256, and the path of the frozen text for Stephen to read.
5. Open risks, stated honestly (for example: the token contracts have only had internal AI review).
   Budget: 200 orchestrator turns. If the budget runs out, stop with the report of what is verified and what is not.
6. Decision asks, each with a recommendation:
   a. confirm the treasury address;
   b. approve the manual text and hash;
   c. approve the deploy.
   (No external-audit estimate; Stephen declined 12-04.)
7. The after-sign-off runbook, not executed:
   - copy `release/manual/v2.txt` to `site/manual/v2.txt`, wait for the cron, then check that
     `curl -s https://madbounty.org/manual/v2.txt | sha256sum` matches;
   - `forge script script/DeployV2Mainnet.s.sol --rpc-url https://mainnet.base.org --account madb-mainnet-deployer --broadcast`
     (keystore; never `$(cat key)`);
   - `python3 deployments/e2e_v2.py from-broadcast`;
   - Sourcify-verify all contracts;
   - mainnet e2e;
   - set the SDK mainnet v2 core, then publish;
   - point the explorer cron at mainnet;
   - push.
