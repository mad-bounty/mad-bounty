# MAD token — canonical design

**Status: CURRENT — token contracts now being built (mainnet sprint, 12-04).**
Single source of truth for the token. The full R&D record (red teams, rejected options, every sim) is
`docs/proposals/archive/TOKENOMICS-v3-RND.md`; numbers come from `docs/proposals/token-sim/sim_v3.py` T10–T13 (T1–T9 there are historical rev-2 tests at p₀ $0.001; the canonical p₀ is **$0.002**, `FeeRouter.P0`).
Protocol spec: `docs/V2-SPEC.md`.

## 1. Principles

- The protocol works without the token: USDC escrow, on-chain receipts, USDC fees. The token never gates the USDC path.
- Fixed supply, never inflates. No governance, no fee discount, no staking yield, no presale.
- Price, don't detect: every reward is worth at most what the earner paid at the launch price, so self-dealing never profits.

## 2. Supply (100,000,000 MAD, minted once)

| bucket | MAD | terms |
|---|---|---|
| Liquidity | 50M | 5M paired with the fee reserve (≥ $10k USDC) at p₀; 45M single-sided ladder over [p₀, 100·p₀]; LP positions locked forever |
| Team | 20M | 12-month cliff, 36-month linear vest |
| Ecosystem | 20M | 48-month vest; spendable only by posting MAD bounties |
| Early users | ≤ 10M | earned pre-launch (§3); unused part burned at genesis; vests linearly over **1 month** |

p₀ = **$0.002** (FDV $200k).

## 3. Before launch (bootstrap)

- USDC bounties pay the 5% fee as usual. **No USDC goes back to the poster** (there is no credit).
- From the fee: 10% to the referrer if one is set and isn't the funder (`docs/V2-SPEC.md` §5); ops takes 0%; **the
  rest goes to the LP reserve** in the FeeRouter.
- The funder earns `MAD = (fee not paid out to anyone) ÷ $0.002`, readable on-chain (`allocationOf`).
  Every allocated MAD is backed 1:1 by USDC in the reserve at p₀ (Foundry invariant).
- Team-funded bounties fund the reserve but earn no MAD and never count toward the launch gate.

## 4. Launch condition

Both must hold:
1. **Locked gate** (unchanged): 3 distinct external funders (Paid bounty ≥ $20) OR $1,000 of external fees OR
   one design partner (≥ 20 bounties in one `postBatch`, ≥ $500 reward, ≥ 50% Paid), AND: v2 live ≥ 30 days,
   no fund-freeze incident, receipts record ≥ 95% of settlements.
2. **Reserve ≥ $10,000** (≈ $200k of bounty volume). `FeeRouter.launch()` reverts below it.

**If no launch happens within 24 months** of the router going live, anyone can call `sunset()`: every
allocation becomes a USDC refund at p₀ (exactly what backs it), so early users can never be stuck.

No team cash is added at genesis. The team may buy MAD back from its ops share at its own discretion; this is
not a commitment or a price floor.

## 5. After launch

USDC fee split: referrer 10% (if set) · ops 30% · **buyback-and-burn: the rest (60–70%)**.
Published yield formula: `yield = b × 5% × GMV / market cap`, b = realised buyback share.

## 6. Utility

1. **MAD-denominated bounties** (primary): a poster may run a bounty entirely in MAD (reward, deposit, fee).
   The MAD fee is 100% burned; a reject burns R + D. No oracle. MAD bounties never count toward the gate,
   allocation or reputation weighting.
2. **Buyback and burn** from USDC fees.

Dropped after analysis: reviewer MAD stake (changes no rational move), MAD deposit on USDC bounties, fee credit,
burn-to-boost (parked until ~200+ open bounties), emission/β/EpochMinter designs.

## 7. Honest numbers to publish with the launch

- If every early user sells at once into a pool funded only by their own fees, the price falls to ~28% of p₀
  (they recover ~53¢/$). With 1-month vesting the low comes in month 1; recovery needs post-launch volume
  (~$50k/month of GMV holds p₀ within ~6 months).
- Burn yield is small until GMV is large: a 5% yield at a $1M cap needs ~$1.4–3.3M/year of GMV.

## 7a. Genesis mechanics (decided, Stephen 12-04)

- **Launch trigger.** The team (treasury) calls `Genesis.arm()` once, attesting the off-chain gate legs (v2 live ≥ 30
  days, no fund-freeze incident, receipts ≥ 95%). After that, anyone may call `Genesis.run()`, which checks the
  on-chain gate (A: `externalFunders ≥ 3` OR B: `externalNetFees ≥ $1,000`; leg C checked off-chain at `arm`) and
  calls `FeeRouter.launch()` (which itself enforces reserve ≥ $10,000). Never automatic. Before `run()`, anyone
  calls `Genesis.preStage()` until `preStageDone` (5 transactions): Base caps every transaction at 2^24 gas and
  growing the oracle to 1,000 observations in one go does not fit.
- **Pool.** MAD/USDC Uniswap v3, 0.3% fee tier, initialised at p₀. Core position: `reserve / p₀` MAD (5M at a $10k
  reserve) + the whole reserve over [p₀/100, 100·p₀]. Ladder: the rest of the 50M liquidity bucket, single-sided
  MAD over [p₀, 100·p₀], never less than 5M (so above a $90k reserve the core is capped and the extra USDC goes to the
  buyback). If someone initialises the 0.3% pool at a wrong price before launch, `run()` moves it back to p₀ by
  selling LP-bucket MAD into it; no other fee tier is ever used.
- **LP lock.** Genesis holds both LP NFTs forever with no path to remove liquidity; its only LP action is a
  permissionless `collectFees()` that sends trading fees to the **treasury**.
- **Early users.** `claim()` pays `allocationOf × elapsed / 30 days` (cap 100%); unused cap (`10M − allocationTotal`)
  burns at `run()`; `sweep()` after 180 days burns everything unclaimed.
- **Team.** 20M to the treasury: 12-month cliff, linear to 100% at **36 months total** from genesis (cliff included).
- **Ecosystem.** 20M held by Genesis; spent **only** by the treasury calling `postEcosystemBounty`, which posts an
  ordinary MAD-asset bounty on the core (Genesis is funder; workers see a normal MAD bounty). Cumulative spend ≤
  `20M × elapsed / 48 months`. Refunds of cancelled/expired ecosystem bounties return to Genesis and stay in the
  bucket. No other transfer path.
- **Buyback.** `BuybackBurner.buyback()`, permissionless, at most once per 7 days: Genesis pulls `FeeRouter.reserve`
  via `pullBuyback()` and forwards it; the burner swaps USDC→MAD in the 0.3% pool with `minOut` = 30-minute TWAP
  quote − 2%, and burns all MAD received. Ops (30%) goes to the treasury via `claimOps()` — it is not the buyback.

## 8. Contracts

| contract | status |
|---|---|
| `src/v2/FeeRouter.sol` | written, 287 root + 210 periphery tests passing (incl. FeeRouter 20/20), IMD-audited, Sepolia-deployed |
| `MADToken` (ERC-20 + permit + burn, no mint/owner) | **being built — mainnet sprint 12-04** |
| `Genesis` (one-shot: pulls reserve, creates pool + ladder, locks LP, claims, vesting) | **being built — mainnet sprint 12-04** |
| `BuybackBurner` (permissionless weekly, slippage-bounded, burns) | **being built — mainnet sprint 12-04** |
