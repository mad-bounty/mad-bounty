# Attack memo: token design for MAD Bounty

**Scope.** Adversarial review of a proposed token layer on MADBountyCore v1 (Base mainnet, `0xa2Be…f850`, immutable, no owner). Proposal under review:

- **(a) Bootstrap.** Tokens minted only by doing work (workers) or posting bounties (posters) — e.g. 1 token per $ escrowed, or 1 per settled bounty.
- **(b) Treasury LP.** A large fraction of bootstrap mint goes to the protocol treasury to seed an LP pool; price set by fixed-rate mint or bonding curve.
- **(c) Post-bootstrap collateral.** Workers must post collateral in the token (or USDC); the token becomes the trust collateral for agent-to-agent escrow.

**Method.** Every "cost to farm" figure below is measured, not estimated: `test/TokenFarmAttacks.t.sol` runs the attack paths against the **unmodified** live core at commit `c02a910`. Baseline network facts are read from `site/explorer/data.json` (mainnet, 2026-12-02). Severity is about the token layer; the escrow itself is not affected by any attack here unless stated.

## 0. Verdict in one table

| Proposal element | Survives? | Why, in one line |
|---|---|---|
| (a) bootstrap issuance keyed to *escrowed dollars* or *posted bounties* | **No** | Both units are reversible and self-certifiable; measured cost ≈ $0.005 of gas per 1,000 tokens. |
| (a) bootstrap issuance keyed to *fees actually paid* on allowlisted-verifier settlements | **Partly** | The only non-forgeable number in the system is USDC that left the farmer's wallet. Still needs caps and non-transferability. |
| (b) treasury-minted float paired with a treasury-funded USDC LP | **No** | Any permissionless mint with cost < pool price is a cash-out machine; profit-maximising drain extracts ~96% of the pool. |
| (b) fixed-rate mint *alongside* an AMM pool | **No** | Two prices for one asset = unbounded arbitrage; the mint price is the ceiling and the pool price the floor. |
| (b) paid mint in USDC where the curve *is* the only venue | **Yes** | It is a sale, not a subsidy; no second price to arb against. |
| (c) token as principal collateral for escrow | **No** | Not expressible on the immutable core (USDC is hardcoded), and economically procyclical/wrong-way risk. |
| (c) token as an optional over-collateralised, haircut bond in a v2 core | **Yes, narrowly** | Only as a screening bond, never as backing, never marketed as "trust collateral". |
| The existing 5% fee + USDC + burn model | **Yes — it is the asset** | It is the only anchor that cannot be manufactured. It should be the unit of any future issuance. |

**Headline:** the proposal's (a) and (b) are in direct conflict. Emission-based distribution puts a hard ceiling on the token's price equal to the cost of fabricating the minted unit; a treasury-funded USDC pool then becomes the exit liquidity for that arbitrage. You can have a permissionless emission **or** a USDC-denominated token price. Not both.

---

## 1. The accounting anchor: what is real and what is self-certified

Any mint rule must be keyed to something an attacker cannot manufacture more cheaply than the token is worth. What the live core offers:

| Quantity | Forgeable? | Measured cost to forge |
|---|---|---|
| "A bounty was posted" | **Fully.** `cancel()` refunds the reward with **zero fee**. | 234,453 gas per $1,000 of "escrow volume" — $0.004 at Base's 0.006 gwei. **Zero USDC.** |
| "$X was escrowed" | Same as above (post→cancel is free). | ~$0.000004 per $1 of fake escrow. |
| "A bounty settled / a worker was paid" | **Fully.** Poster picks the verifier; a contract verifier that says ACCEPT is legal by design (proven, `Attacks.t.sol::test_A3`). Poster, worker and verifier can be one contract. | 293,504 gas per complete no-work settlement, all in **one atomic transaction** (post → claim → submit → settle). Plus the 5% fee: **$0.05** at the $1 reward floor, $50 at the $1,000 ceiling. |
| "Work was done" | **Fully.** `submit()` takes any `bytes32`. Nothing checks it. | Free. |
| "The verifier was silent, so payment released" (`payOnTimeout`) | **Fully** — the farmer simply is the verifier and waits 12h. Core flags it (`Paid.byTimeout == true`). | Same as above, cheaper (no verifier tx). |
| **USDC that left the attacker and did not come back** (the 5% fee) | **No.** It goes to `treasury`, a fixed immutable address. | **$0.05 per $1 of reward**, and it is destroyed from the attacker's perspective *unless the attacker also owns the treasury*. |

Consequence: **every unit except "fee paid" is available at gas cost.** At 0.006 gwei on Base, gas is ~1,000× cheaper than the fee. Any mint rule keyed to escrow, posts, settlements or work is therefore farmed at ~0.1% of the "designed" cost within the first block of the mint opening.

Real network baseline, for scale (mainnet, 46 bounties to date):

| Metric | Value |
|---|---|
| Lifetime escrow volume | **$46** |
| Lifetime fees to treasury | **$1.80** |
| Distinct posters / workers / verifiers | **1 / 2 / 5** |
| Maximum at-risk per bounty (P + D) | $2,000 (reward cap $1,000, deposit ≤ reward) |

So today the entire protocol has one economic actor. Any airdrop-sized distribution is, at this volume, ~100% farmer-captured by construction — there is no organic volume to reward.

**What the existing protections actually buy.** They were designed against *counterparty* attacks, and they work there; they are not priced against *self-dealing*, which is the token layer's threat model.

| Existing protection | Binds against | Effect on the token attack class |
|---|---|---|
| Dual deposit burn on reject (P + D → `0x…dEaD`) | Poster refuses to pay; worker abandons | **Zero**, because the attacker never rejects himself. Also weakened if the burnt asset is the token (A9). |
| 5% fee locked at post (`feeBpsOf`) | Farming cost floor | **This is the only real anti-sybil price** — $0.05 at the $1 floor. It is a transfer to the treasury, so it is not a cost at all to a treasury-adjacent farmer. |
| $1,000 reward cap | Single-bounty damage | **No effect** — caps iteration size, not iteration count (T1: 10 in one tx). |
| Deposit floor `max($1, 2% of P)` | Claim-lock griefing | Preserves the round trip; makes the loop capital-free. |
| Permissionless `finalizeReject` / `payOnTimeout` / `reclaimAbandoned` | Stuck funds | **No effect on minting**, but it means "settled" can arise from verifier *silence*, so a mint keyed to `Paid` must exclude `byTimeout == true`. |
| USDC-only, immutable asset | Token weirdness | The one property that must not be traded away (see A13). |

## 2. Attacker classes

1. **Gas-only farmer.** No capital. Loops post→cancel, or the one-tx settle loop. Captures the bootstrap allocation in blocks 1–N.
2. **Treasury-adjacent insider.** Owns the treasury key (which also receives the fee and holds the LP). For this actor the 5% fee is a transfer to itself, so its minted tokens are **free**, and it can also sell them into the treasury-funded pool. This is the worst case and it is pure trust.
3. **MEV searcher.** Front-runs the LP-seed transaction and every emission event; arbitrages the fixed mint price against the pool price.
4. **Post-listing whale.** Accumulated cheap tokens; manipulates the collateral market (squeeze, dump-and-liquidate) once the token is a required input.
5. **Captured-governance bloc.** Buys farmed tokens cheap, votes the treasury to itself.

## 3. Attack catalogue

Legend — **Severity:** S0 drains the treasury / ends the project; S1 breaks the token's economic premise; S2 material but bounded; S3 nuisance.
**Feasibility:** `NOW` = works against the deployed core as-is; `MARKET` = needs a liquid/perp market; `V2` = needs a new core or periphery contract.

Index: sybil self-dealing **A1**; wash volume **A3**; whale squeeze **A6**; curve/pump front-running **A5**; treasury trust **A7**; collateral crash/reflexivity **A8**; fee & collateral arb **A10**; mercenary exit at LP unlock **A11**; governance capture **A12**. Added beyond the brief: free mint via reversible actions **A2**, LP drain maths **A4**, token-denominated burn **A9**, (c) is unimplementable on v1 **A13**, mint plumbing **A14**.

### A1 — Sybil self-dealing: circular bounties to farm the mint
**S1 · NOW**
One address (or one contract) is poster, worker and verifier. Pose a bounty, claim it, submit a dummy hash, accept it as the verifier — all in a single transaction (`T1` proves it; 10 "settled bounties", zero work). Existing protections price this at exactly **5% of reward**, which is the *only* defence: the deposit round-trips, the burn never triggers because the attacker accepts himself, the $1k cap only limits per-iteration size (iterations are unbounded), and permissionless finalisation is irrelevant since nothing is ever rejected.

*Mitigation.* Mint denominator = **fee paid**, not dollars escrowed and not bounties settled. Add three on-chain filters in the mint contract (all readable from core events): `byTimeout == false`, `verifier ∈ registry of independent adapters`, `agent != worker`. Cap per address per epoch. Accept that the registry is a narrow trust point — it is auditable and revocable, unlike a treasury.

### A2 — Free mint via reversible actions (post → cancel)
**S0 · NOW**
`cancel()` returns the reward with no fee (`T2`: five $1,000 post→cancel cycles, treasury balance still 0, poster balance unchanged). If minting is keyed to "dollars escrowed" or "bounties posted", the loop mints **1,000 tokens per $0.004 of gas**, forever, with no counterparty and no capital at risk. This alone makes rule (a)-as-written a free-money faucet and, combined with (b), an unlimited claim on the treasury's USDC pool.

*Mitigation.* Never key issuance to a state the participant can exit for free. Only terminal, value-destroying events (`Paid` with a real fee, or `Burned`) are admissible denominators.

### A3 — Wash volume to buy credibility rather than tokens
**S1 · NOW (for metrics)**
Distinct from A1: the purpose is a public dashboard and a raise. Cost per "economic" bounty is $0.05; cost per "$1,000 of volume" is $0.004. Any metric computed from core events alone is purchasable at 0.5% of face value. The current dataset already illustrates the failure mode: 46 bounties, 1 distinct agent. Referencing such numbers to outside capital without a distinct-counterparty filter is a misrepresentation risk, not just a game-theory one.

*Mitigation.* Publish **fees collected** and **distinct-counterparty volume** (graph-filtered: drop bounties whose agent, worker and verifier are in one cluster). Never headline escrow volume.

### A4 — LP drain: the emission is a standing bid against the treasury's USDC
**S0 · NOW (at launch)**
For a constant-product pool with token reserve `T` and USDC reserve `U` (price `p = U/T`), a farmer minting `N` tokens at unit cost `c` earns `U·N/(T+N) − c·N`. Profit is maximised at `N* = √(U·T/c) − T`.

Worked numbers for a modest seed of `U = $10,000`, `T = 1,000,000` (p = $0.01):
- per-dollar-escrow mint (c ≈ $0.000004): `N* ≈ 49M` tokens, cost **≈ $196**, extraction **≈ $9,800** (96% of the pool). Gas is noise.
- per-settled-bounty mint at the $1 floor (c ≈ $0.06): `N*` is negative — no profitable drain, **because the mint costs 6× the pool price**.

That single inequality is the whole design: **minting is profitable iff mint cost < pool price**, and the mint cost therefore sets a hard *ceiling* on the token's price. Emission distribution does not create value; it caps it at the price of fake volume.

*Mitigation.* Do not pair treasury USDC with a permissionlessly mintable token. Either (i) the mint is paid in USDC at the pool price (mint = sale, no second price), or (ii) no USDC pool exists during bootstrap, or (iii) mint cost is provably ≥ pool price at all times, which requires the mint to be priced — i.e. (i) again.

### A5 — Bonding-curve / fixed-rate mint front-running and pump
**S1 · NOW at launch**
A fixed mint price plus an AMM pool is an unbounded arbitrage: mint at `p_mint`, sell at `p_pool` while `p_mint < p_pool`, until the pool is empty. If `p_mint > p_pool`, nobody mints and the curve is dead. A bonding curve that buys back at a deterministic price is a free put written by the treasury. Add classic MEV: front-run the LP-seed tx, buy on the curve, dump into the seeded pool in the same block; sandwich every emission event.

*Mitigation.* One venue only — the curve *is* the market, no external pool. If a pool must exist, price the mint off the pool (TWAP) instead of a constant, or use a batch/auction mint (uniform-price, per-epoch) so there is no price to front-run.

### A6 — Whale accumulation → collateral squeeze / gatekeeping
**S2 · MARKET (S1 in the v2 design)**
Once the token is a *required* input for claiming, a holder of a large float can withhold it, so honest workers cannot post collateral at the moment a large bounty appears, or must pay a premium. Cheapest accumulation window is the bootstrap itself (A1/A2 make it nearly free), so the squeeze position is acquired before anyone notices. Second-order: the token becomes a prerequisite for earning, which converts a permissionless protocol into a gated one — the opposite of the product's only differentiation.

*Mitigation.* Never make a scarce, transferable asset a hard gate on participation. Keep USDC as the participation cost. If a token bond is offered, it must be an *alternative* (opt-in discount/priority), not a requirement, and capped per address.

### A7 — Treasury centralisation: the token re-introduces the owner the protocol deleted
**S1 · NOW**
The core has no owner, no proxy, no pause — that property *is* the product. A treasury that (i) receives a large mint share, (ii) holds the LP, and (iii) is a single fixed address is, in economic terms, an owner: it can mint, price, dump and seed. It also inherits key-loss and key-compromise risk (the core's own attack catalogue lists this as B14). Promises of "decentralised governance" over an immutable core are theatre; the capture target is the treasury, and it is real.

*Mitigation.* Multisig + timelock on treasury actions; mint authority renounced or hard-capped on-chain (not by policy); the LP's LP-tokens held in the timelock, vesting schedule published on-chain; treasury address ≠ deployer ≠ any team EOA; explicit written statement that the token confers no claim on escrow funds.

### A8 — Collateral price crash → reflexive under-collateralisation
**S0 if marketed as backing · V2**
The escrow is 100% USDC-backed in per-bounty vaults; a token adds **zero** solvency. If it is presented as "trust collateral", the system is under-collateralised precisely when it matters, because collateral value and fraud incentive are perfectly anti-correlated: price falls → deposits are worth less → faking/abandoning becomes cheap → rejections and burns rise → volume and fees fall → price falls. Correlation ≈ −1 between the value of the bond and the value of the thing it must deter.

The sharp version, specific to this design: `deposit ≤ reward` and `deposit ≥ max($1, 2% of reward)` are immutable, so a token bond **cannot be over-collateralised** — it is structurally capped at 100% of the reward. A token whose price can fall 90% in a work window therefore gives at most 10% of the intended deterrent, and there is no top-up mechanism in an immutable core.

*Mitigation.* Principal collateral stays USDC. Token, if used at all, is a *screening* bond (sybil cost, priority), never the asset at risk, and never described as backing. Any token bond needs a v2 with mark-to-market top-up (deadline → claim void) and a haircut (≥200%), plus a liquidation path that does not sell into the same pool.

### A9 — "Burn what you are short": the MAD symmetry breaks in token terms
**S2 · MARKET**
Burning USDC destroys value symmetrically: both parties lose, nobody gains. Burning a *token* is a transfer to remaining holders (supply down, price up), so the deterrence is not symmetric. An attacker who is short the token (perp, borrow-and-sell) can post a token deposit, dump spot, submit junk, and burn a position worth far less than the short's payoff; the burn's supply effect is negligible against a short sized much larger than a ≤$1,000 deposit. The protocol's named property — mutually assured destruction — depends on the burnt asset being exogenous to the parties. A self-referential token is not.

*Mitigation.* Burn in USDC. If a token bond exists, slash in USDC against it, or slash the token **and** require the bond to be non-borrowable (locked, non-transferable while posting a claim).

### A10 — Fee / collateral arbitrage between token and USDC
**S2 · V2**
Two concrete variants.
1. *Cheapest-to-deliver.* If the contract accepts token or USDC at a fixed or oracle-lagged par, the worker posts whichever is overvalued at claim time — an option written by the protocol, exercised once per bounty. Par valuation (1 token = $1 by fiat) is the worst case: the protocol accumulates tokens precisely when the market is below par.
2. *Fee discount in token.* If any periphery surface ever accepts the token for the 5% fee at a stale price, that is a direct discount to the fee with a free arb. The immutable core cannot do this (fee is USDC, paid from the reward) — this protection must be preserved by refusing to add a token-fee path anywhere.
Also note: a fixed mint rate creates the same class of arb against the pool price (A5).

*Mitigation.* Single collateral asset (USDC). If dual, price at `min(TWAP, spot) · haircut`, lock the choice at claim, no par acceptance, no fee payment in token.

### A11 — Mercenary exit at LP unlock
**S1 · NOW at launch**
Bootstrap emissions go to whoever manufactures the cheapest volume — gas-only bots, not users. Their optimal strategy is to sell at the first liquid moment, which is the LP-seed block. Expect ~100% of the float sold into the seeded pool within hours, which is A4 executed by many small actors instead of one whale. Any "alignment" claim about worker-held tokens is false at bootstrap; workers' only rational use of a transferable token with no cash flow is to sell it.

*Mitigation.* Plan the budget as marketing spend with a defined cost, not as alignment. Stream accrual, no cliff aligned with LP go-live, seed liquidity **after** the emission window closes, and size the pool as a fraction of what you can afford to lose. Non-transferable points during bootstrap removes this vector entirely.

### A12 — Governance capture
**S2 · NOW (if governance exists)**
Token-weighted votes over an immutable core are decorative, so the real prize is the treasury, the LP and the periphery (verifier registry, front-end, indexer, future v2). Farmers hold most of the float at bootstrap and will sell to the highest bidder — a governance whale buys votes at the mint cost, i.e. ~$0.06/vote or less. A captured verifier registry does not touch core funds but redirects which verifiers are used, and a verifier *is* the verdict.

*Mitigation.* No token governance over anything that holds money. Treasury spend = multisig + timelock, not a vote. Verifier registry = curated, disclosed, revocable by multisig. If governance must exist, scope it to signalling and non-custodial parameters only.

### A13 — Post-bootstrap collateral is not implementable on the live core
**S1 · V2 (structural finding)**
Proposal element (c) assumes the protocol can require token collateral. It cannot:
- `IERC20 public immutable usdc` is the only asset the core moves; `claim()` pulls `b.deposit` in USDC.
- The only extension point is `claimAuthorizer`, and it is **chosen per bounty by the poster** (`Params.claimAuthorizer`) — a poster can set `address(0)` and bypass any gating.
- Therefore on v1 a "worker must post token collateral" rule is, at best, a periphery wrapper that posters opt into. Making it universal requires a **new core**, which forfeits the immutable/no-owner property that is the current product differentiation — and, per `market/VERDICT.md`, must be justified by volume that does not exist yet (46 bounties, $46, one poster).

*Mitigation.* Treat (c) as a v2 design item, gated on real volume. Until then the honest description is "a token that prices participation", not "trust collateral".

### A14 — Implementation-level mint plumbing
**S3 · NOW**
Four small ways to lose the float, all avoidable: (i) duplicate claims — key the mint idempotently by `(bountyId, role)`; (ii) five terminal states (`Paid`, `Burned`, `Refunded`, `Cancelled`, plus `Rejected`-awaiting-`finalizeReject`, which anyone can call after 24h) — decide explicitly which qualify; (iii) the `owed`/`retryBurn` path means a settlement can emit `Owed` instead of a transfer — mint on the verdict event, not on a balance delta; (iv) same CREATE2 core on multiple chains → a global mint ledger or an explicit single canonical chain, or the same farms count twice.

---

## 4. Three inequalities the design must satisfy

1. **Mint cost vs market price.** Farming is profitable iff `c_mint < p_token`. Since `p_token` is what the design is trying to create, the mint must be priced (`c = p`) or capped hard. Unpriced emissions set `p_token ≤ c_mint` — a permanent ceiling equal to the cost of fake volume. For rule (a) as written, `c_mint ≈ $0.000004`, i.e. the ceiling is zero.
2. **Distribution budget vs fee revenue.** Let `V` = market value distributed to participants and `F` = fees actually collected. Honest distribution requires `V/F ≲ 1`; anything above that is a subsidy whose marginal recipient is a bot (its cost is ≤5% of volume, ~0% by A2). Lifetime `F` to date is **$1.80**. That is the entire honest airdrop budget.
3. **Concentration vs capacity.** The system's maximum single-bounty at-risk amount is $2,000. A token float capitalised at 25–50× that is priced entirely on speculation about a market (agent-to-agent escrow) that does not exist yet. That mismatch is the attack surface: outside capital prices the token off manufactured volume, and the treasury's USDC is the exit.

## 5. What survives scrutiny

**Survives, and is the actual asset:**
- USDC settlement, per-bounty vaults, the 5% fee, dual-deposit burn on reject, $1k cap, permissionless finalisation. This is a trust-minimised accounting system; every unit in it (fee, burn, at-risk deposit) is real and non-manufacturable.
- The **intent** of (a): distributing to participants rather than to VCs. Keep the intent, change the unit.

**Survives conditionally:**
- A **paid** mint (USDC, curve or fixed price) where the curve is the *only* venue and proceeds seed liquidity proportionally. It is a sale, not a subsidy; no arb against a second price; no drain, because `c = p`.
- Non-transferable **points** accruing at 1 point per **$1 of fee paid**, on allowlisted-verifier settlements with `agent != worker`, capped per address per epoch, expiring. No pool, no price, no mercenary exit, no LP drain surface. Convert only after sustained external fee revenue, at a ratio that keeps `V/F ≲ 1`.
- A token **bond** (not collateral) in a v2 core: optional, ≥200% haircut, mark-to-market top-up, USDC slash, per-address cap, never described as backing.

**Does not survive, redesign or drop:**
- Issuance per dollar *escrowed* or per bounty *posted* (A2: free), or per bounty *settled* without verifier/`byTimeout`/distinct-party filters (A1).
- A treasury-funded USDC LP paired with a permissionless mint (A4/A5/A11).
- Par-valued token collateral, or two collateral assets with any oracle lag (A10).
- Token-denominated burns preserving "MAD" (A9).
- Token governance over the treasury or the verifier registry (A12).
- Presenting the token, at any point, as what makes agent-to-agent escrow safe (A8). It doesn't: the escrow is already fully collateralised in USDC, and the token would be weakest exactly when trust matters most.

**One-line answer to "should we do this":** not yet. At $1.80 of lifetime fee revenue, every unit of token value distributed is 100% farmer subsidy, and the LP you seed to give the token a price is the mechanism by which that subsidy is recovered by bots. The token layer becomes defensible only when `F` is large enough that `V ≤ F` is a distribution worth doing — and by then it will also be worth doing as a *sale*, which needs none of this machinery.

## 6. If the decision is "proceed anyway" — minimum viable guardrails

1. No USDC pool during the emission window. If a pool is required for price discovery, fund it with proceeds of a paid mint, in the same transaction as the mint, and lock the LP tokens in a timelock.
2. Mint unit = fee paid, on `Paid` events where `byTimeout == false`, `verifier ∈ registry`, `agent != worker`.
3. Hard on-chain caps: per address per epoch, global per epoch, total bootstrap supply. Caps must be enforced by the mint contract, not by policy.
4. Points, not tokens, until `F` (trailing 90 days, distinct-counterparty filtered) clears a stated threshold. Publish the threshold before launch.
5. Treasury: multisig + timelock, mint authority renounced or capped in code, treasury ≠ deployer, allocation and vesting published on-chain before mint.
6. Collateral stays USDC. Token bond only in a v2, only as an alternative path, only over-collateralised with a haircut and top-up.
7. Copy discipline: never say "trust collateral", "backed by the token", "secures agent-to-agent escrow", or "the token aligns workers". Say: "a participation token; escrow is always USDC-backed in the vault."
8. Legal review before mint — token + treasury allocation + LP + revenue narrative is an investment-contract fact pattern in most jurisdictions, and it converts a neutral, unowned piece of infrastructure into an issuer.

## 7. Open questions for the proposal's author

1. What is the intended `c_mint`? (Everything else follows from this number.)
2. If the mint is unpriced, what stops the price from being arbitraged down to the cost of fabricated volume — and what is that ceiling?
3. Whose USDC is in the LP, and what is the maximum you are prepared to lose to a single attacker in one block?
4. If token collateral is the trust primitive, what happens when the token is down 80% and someone is deciding whether to fake a $1,000 job?
5. What is the honest airdrop budget given $1.80 of lifetime fees — and if the answer is "more than that", who is funding it and why is that not a subsidy to bots?

---
*Proofs: `test/TokenFarmAttacks.t.sol` (T1 atomic no-work settlement loop, 293,504 gas; T2 free post→cancel escrow minting, 234,453 gas per $1,000; T3 flat-per-bounty cost gradient). Run: `~/.foundry/bin/forge test --match-path 'test/TokenFarmAttacks.t.sol' -vv`.*
