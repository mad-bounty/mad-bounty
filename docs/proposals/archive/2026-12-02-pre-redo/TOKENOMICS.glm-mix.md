# MAD Bounty Tokenomics — Full Design (v1, 2026-12-02)

Author: Hermes (RAPTOR/Codex), for Stephen. Inputs: `TOKEN-ATTACK-MEMO.md` (attack analysis, Foundry-proven farm costs), `~/mad-token-prior-art-memo.md` (20-source prior-art study), `market/VERDICT.md` (11-26).

## 0. Executive summary — the honest verdict first

The proposal as stated **does not survive game theory**, and the failure is not hypothetical — it's measured against our own live contracts:

- **Issuance keyed to escrow $ or bounties posted/settled is free to farm.** `cancel()` charges no fee (proven: 5 × $1,000 post→cancel cycles, treasury balance still 0), and one contract can be poster+worker+verifier in a single tx, settling a no-work bounty for $0.05 of fee at the $1 floor. Gas-only cost ≈ $0.004 per $1,000 of fake "volume".
- **A permissionless mint + treasury-funded USDC LP is a cash-out machine.** Profit-maximizing drain pulls ~96% of the pool ($9.8k of $10k for ~$196 of cost). Mint cost is a hard *ceiling* on price; an unpriced emission sets that ceiling ≈ $0.000004.
- **Token as trust collateral fails structurally.** v1 core hardcodes USDC and posters can set `claimAuthorizer = 0`; deposit ≤ reward means a token bond can't be over-collateralized; and collateral value is anti-correlated with fraud incentive (reflexive death spiral). MAD symmetry itself breaks in token terms — burning a token pays short-sellers.
- **Today's honest airdrop budget is $1.80** (lifetime fees). Every token-dollar distributed above collected fees is a 100% bot subsidy at current volume (46 bounties, $46, 1 poster).

**What we build instead:** the same intent — participants-only acquisition, treasury-funded liquidity, token-denominated economic activity — expressed in the one design that survives: **a non-transferable points season keyed to fees paid → an LBP sale that funds the LP from proceeds (not treasury dumps) → a risk-bearing staking token that earns real fee flow, with USDC forever the escrow unit and the token an optional over-collateralized bond in a future v2.** The token's endgame role is not "collateral that backs trust" (escrow is already 100% USDC-backed) — it is **the protocol's insurance/revenue layer** (UMA-DVM / GMX-GLP pattern), which is the only collateral-token shape that historically produced real demand.

---

## 1. The three laws (constraints every parameter below satisfies)

1. **Mint cost ≥ market price, or no market.** Farming is profitable iff `c_mint < p_token`. So any acquisition path during bootstrap is either *paid* (a sale) or *unpriced but non-transferable* (points with no pool to exit into).
2. **Distribution budget ≤ fee revenue** (`V/F ≲ 1`). Anything above is a bot subsidy; the subsidy's exit is our own LP.
3. **Value only where work demand ≥ token supply.** Keep/Lyra/BOND prove stake-to-work tokens die when throughput lags float. Every utility role phases in *behind* volume, never ahead of it.

## 2. Phase architecture

```
Phase 0  NOW→gate        USDC-only escrow (current live v1.1). No token exists.
                          Points ledger accrues silently (retroactive from mainnet deploy).
Phase 1  POINTS SEASON   Non-transferable points keyed to fees paid. No pool, no price.
                          Gate: exit when trailing-90d distinct-counterparty fee revenue F90
                          crosses a published threshold (suggest $10k).
Phase 2  LBP SALE        Declining-price LBP (Balancer-style, on Base). Curve IS the only
                          venue. Proceeds (USDC) + accumulated fees seed the LP in the same
                          closing transaction. No treasury-token dumps. Points convert at
                          the LBP clearing price with a budget ≤ F90.
Phase 3  STAKING         Token stakes into a dispute backstop pool; earns share of the 5%
                          fee + reject-burn stream. Risk-bearing (slashable). USDC stays
                          the escrow asset.
Phase 4  (v2, optional)  Token bond as OPTIONAL worker collateral path: ≥200% haircut,
                          mark-to-market top-up, USDC slash, per-address cap, never
                          described as backing. Only after sustained volume.
```

**Why not a rising bonding curve (Pump.fun-style) or fixed price:** rising curves price early speculators ~14.7× better than late workers — inverts worker-first into speculator-first; fixed mints + AMM pool = unbounded arbitrage (mint is the ceiling, pool the floor); fixed mints alone get sniped (~67% day-1 deviation). The **LBP is the best-fit**: starts expensive and falls, mathematically punishes snipers, single-sided (token-only) treasury contribution, treasury *accumulates* USDC for the LP seed instead of spending it. Successful precedent on Base specifically.

## 3. Supply & allocation (Phase 2 genesis, 1,000,000,000 MAD)

| Bucket | % | Notes |
|---|---|---|
| Points conversion (workers/posters) | 35% | Claimed pro-rata to points; 12-mo linear vest on unclaimed; unclaimed after 18mo → treasury-buyback |
| Community sale (the LBP itself) | 20% | Sold for USDC at declining price; proceeds fund LP |
| Protocol treasury (LP + incentives) | 20% | LP tokens locked in timelock ≥ 2y; residual only for liquidity incentives, never OTC sales |
| Team & contributors | 15% | 3-y linear vest, 12-mo cliff, on-chain schedule published before mint |
| Dispute-backstop seeding (staking rewards) | 7% | Emissions to stakers, decaying 4-y schedule, only while staking is live |
| Future v2 bond incentives | 3% | Unminted until v2 bond exists; hard-capped in code |

Hard rules on the treasury bucket: multisig (≥3-of-5) + timelock, treasury ≠ deployer ≠ any team EOA, mint authority renounced at genesis (fixed cap in the token contract itself, not policy), allocation + vesting published on-chain before the LBP. No token governance over anything holding money — treasury spend is multisig+timelock, the verifier registry stays curated/revocable, governance at most signalling-only.

## 4. Points mechanics (Phase 1) — the anti-sybil core

- **Unit = fees actually paid, not volume.** 100 points per $1 of fee (i.e., per $20 of reward on an accepted bounty at 5%). The fee is the *only* non-manufacturable number in the system: it leaves the participant's wallet irreversibly to the treasury.
- **Qualifying events only:** `Paid` where `byTimeout == false` AND `verifier ∈ independent-adapter registry` AND `agent ≠ worker` (cluster-filtered: same funding-source addresses collapse). Reject burns earn the *worker* nothing but the *poster* half-credit only for the burned deposit (their skin was real); post→cancel earns zero; `payOnTimeout` earns zero.
- **Both sides earn:** poster and worker each accrue on the same qualifying event (fee comes out of the reward → poster's cost, worker's at-risk deposit justifies their share). Weighting: worker gets fee×1.2 multiplier, poster ×1.0 (workers are the scarcer side; RentAHuman fill rate 0.8%).
- **Caps:** per-address per-epoch (30d) cap at 3× the epoch median of the top-50 qualifiers — no single wallet can dominate a season. Idempotent per `(bountyId, role)`; single canonical chain (Base) for the ledger.
- **Non-transferable, expiring, no price.** Points cannot be sold, so there is no exit liquidity to drain, no LP surface, no mercenary sell-at-unlock (the entire A4/A5/A11 attack class is void). 24-mo expiry with 6-mo grace, published up front.
- **Intensity over breadth (HYPE lesson):** conversion is convex in per-address points (square-root weighting), so 10 settled $200 bounties beat 200 settled $1 seeds. Median recipient should out-earn a breadth-farmer.

This converts MAD's existing dual-deposit escrow into the sybil filter itself: **qualification = capital you can lose.** That's the Hyperliquid pattern — 31% of supply to proven fee-paying users, sybil-filtered, intensity-weighted — adapted to a protocol whose every settlement already carries slashable skin.

## 5. LBP sale (Phase 2) — mechanics

- Base-native LBP (e.g., Balancer or a minimal custom implementation audited with the token), token-only from treasury (20% bucket), weights 95/5 → 25/75 over 7 days, floor price = max(2× total fees collected to date / genesis float... simply: a published reserve price) so the sale cannot clear below a defensible fee-multiple.
- **Curve is the only venue** during the sale window — no side pool, no OTC, no CEX listing before close. Mint authority already renounced; nothing else mints.
- LP seeding at close: **points-conversion claims are NOT sellable until the LP exists, and points convert at the LBP clearing price** — meaning the community allocation enters the pool at the same price the public paid. No insider discount, no sniper discount; the design that punished snipers rewards the patient.
- LP tokens → timelock (2y min, then fee-flow-funded buybacks only, per published policy).
- Conversion budget check at close: points-claimed value ≤ trailing-90d fee revenue. If the season over-accrued, conversion ratio scales down pro-rata (published rule, applied mechanically).

## 6. Phase 3 — staking: making the token risk-bearing with real fee flow

The only utility-collateral models that produced durable demand (GMX GLP, UMA DVM at dispute peak) share two properties: the token is **risk-bearing** and paid from **real fees**. MAD has both inputs already:

- **Stake MAD into a Dispute Backstop Pool** (periphery contract, not core). Stakers earn a pro-rata share of a **fee split**: suggest routing 2% of the 5% fee (i.e., 40% of protocol revenue) + 25% of reject-burn value (the burn converts to a staker-stream via treasury-purchased USDC — burned USDC value is re-directed, on the record, as "burn proceeds", keeping MAD's burn deterrent intact in USDC terms).
- **Risk:** backstop stakers are slashed when a covered verdict is later proven fraudulent (reversal events after a slash-claim window). Slashed stake burns. This makes the token the protocol's insurance layer — demand = f(escrow throughput + dispute rate), exactly the UMA coupling.
- Emissions to stakers (7% bucket) decay on a 4-y schedule and are only a bridge until fee flow self-funds; publish the target: staking yield ≥ 80% from real fees by end of year 2, else emissions halve (mechanical rule, on-chain readable).
- Fee payment in token: **never.** Collateral-at-par: **never.** The 5% fee stays USDC, from the reward, exactly as the immutable core already enforces.

## 7. Phase 4 — the v2 bond (the honest version of "collateral in the token")

What Stephen asked for (workers post collateral in MAD or USDC) becomes viable only as an **optional alternative path** on a future v2 core, and only as a *screening bond*, never backing:

- Optional: a worker may post a MAD bond **instead of / in addition to** the USDC deposit to gain claim priority on high-value bounties (queue priority, not permission — a whale cannot gate the protocol, mitigating the squeeze vector).
- Valued at `min(TWAP-7d, spot) × 0.5` (≥200% haircut), locked at claim, non-transferable and non-borrowable while posted (kills the short-the-burn attack), slash converts to USDC value against the bond.
- Requires mark-to-market top-up (miss top-up → claim voids) — impossible on immutable v1, which is itself a reason v2 waits.
- USDC remains the required principal collateral for everyone, always. Copy discipline: "a participation token; escrow is always USDC-backed in per-bounty vaults." Never "trust collateral", never "backed by the token", never "secures the protocol" (A8 — it would be weakest exactly when trust matters most).

## 8. Why this satisfies the original ask (point by point)

| Original ask | This design |
|---|---|
| Tokens only obtainable by miners or posters | Phase 1: points accrue only to fee-paying posters and at-risk workers — nothing else mints, and mint authority is renounced at genesis |
| Drive economic activity, not gameable | The mint unit is the fee — the one input that costs real money and cannot round-trip; per-epoch caps + cluster filters + convexity price work over churn |
| Large treasury share during bootstrap funds LP | Treasury holds 20%, but the LP is funded by **LBP proceeds + accumulated fees**, never by dumping treasury tokens — the pattern that worked (GMX-adjacent) vs the one that gets drained (A4) |
| Fixed price or bonding curve | Neither: declining-price LBP — the only mechanism among the three that punishes snipers and needs no treasury USDC up front |
| Team/project allocation for development | 15% team (3y vest, 1y cliff), 20% treasury (LP-locked, timelocked, multisig), 10% future incentives — all published on-chain before mint |
| Collateral priced in token or USDC post-bootstrap | Phased: v2 optional bond, ≥200% haircut, top-up, USDC slash, never a requirement — USDC stays the trust primitive |
| Base layer for agent-to-agent economic trust | The trust layer stays the USDC escrow + burn-on-reject (the actual differentiated asset). The token's role is the *insurance and revenue* layer on top — the shape that historically scaled (GLP/DVM) |

## 9. Gate & go/no-go criteria (published before Phase 1)

1. Phase 1 → 2 gate: trailing-90d **distinct-counterparty fee revenue ≥ $10k** (≈ $200k honest settled GMV at 5%). Until then, points accrue silently — zero cost, zero attack surface.
2. Phase 2 → 3 gate: LP live 90 days without a drain event and fee flow ≥ staking emissions.
3. Phase 4 gate: ≥ 30 distinct posters, ≥ 100 distinct workers, ≥ $50k/mo qualifying volume for two consecutive months.
4. Hard stop: if `V/F > 3` at any conversion, the season voids and restarts (mechanical, published).
5. Legal review before the LBP: token + treasury allocation + LP + revenue-share narrative is an investment-contract fact pattern in most jurisdictions; it converts unowned infrastructure into an issuer. Budget for counsel before Phase 2, not after.

## 10. Attack-surface ledger (how each S0/S1 dies in this design)

- A1 self-dealing settle loop → costs the real 5% fee per event, earns points at 100/$1 → farmer pays $1 to earn 100 points ≈ the same as an honest poster; no edge. Caps + convexity make breadth-farming strictly worse than depth.
- A2 post→cancel free mint → cancel earns zero points (non-terminal, no fee).
- A4/A5/A11 LP drain / curve arb / mercenary exit → no pool during accrual; sale proceeds fund the LP in the close tx; points convert at clearing price (no discount to dump); mint renounced.
- A6 whale squeeze → token is never a participation gate; USDC is. Bond is priority-only, per-address capped.
- A7 treasury centralization → multisig+timelock, renounced mint, on-chain vesting, treasury ≠ deployer.
- A8 reflexivity → collateral is USDC; token bond at 200% haircut is screening, not backing.
- A9 short-the-burn → burns stay USDC; token bonds non-borrowable while posted.
- A12 governance capture → no token governance over money; registry curated, disclosed, revocable.

## 11. Sequence of concrete next steps (if Stephen approves direction)

1. Write `PointsLedger.sol` (periphery, permissionless reads, idempotent mint keyed to qualifying `Paid` events) + registry of independent adapters. Auditable, no treasury power.
2. Backfill points from mainnet deploy block (11-27) using qualifying-event filters — announces retroactive fairness without spending anything.
3. Publish the gate thresholds + treasury policy + this doc (public) *before* any points announcement.
4. Decide token name/symbol, legal review, LBP implementation choice.
5. Phase 2 execution only after the F90 gate clears — which, per the market study, is itself gated on real adoption work (GTM, registry integrations), not token machinery.

---

*Companion docs: `TOKEN-ATTACK-MEMO.md` (attack catalogue A1–A14, Foundry proofs in `test/TokenFarmAttacks.t.sol`), `~/mad-token-prior-art-memo.md` (20-source prior-art study). All farm-cost figures in this doc are measured against the live core, not estimated.*
