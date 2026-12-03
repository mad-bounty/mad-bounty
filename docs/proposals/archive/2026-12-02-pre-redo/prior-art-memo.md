# Prior-Art Research: Fair-Launch Work-to-Earn Token for MAD Bounty

Scope: what historically worked vs failed across launch mechanics, work-to-earn distributions, utility-collateral tokens, and treasury-bootstrap patterns — and what transfers to a dual-deposit USDC escrow bounty protocol on Base.

## 1. Bonding-curve launches vs fixed-price mint

**Pump.fun (constant-product virtual-reserve curve → graduation).** The clear winner at retail scale: every coin is tradable from second zero via virtual reserves, and on graduation the collected SOL plus ~20.7% of supply migrates to a real pool, so liquidity is *earned by demand* rather than seeded by the team.[1] It worked because it removed the seed-capital and sniper problems entirely — but it's a *memecoin casino* mechanism: the curve punishes late buyers steeply (last quarter of curve supply costs more than everything before it, ~14.7x the starting price at the end) and 99%+ of tokens never find real utility.[1] **Lesson for MAD: curve-to-graduation solves cold-start liquidity, but a work-to-earn token with real collateral utility shouldn't price early buyers 14x better than late workers — that inverts into speculator-first, worker-second.**

**Virtuals Protocol IAO (bonding curve paired against $VIRTUAL, Base).** Applied Pump-style mechanics to AI-agent tokens with an anti-sniper/anti-rug wrapper (creator bonds capital, curve proceeds seed the pool), and it briefly created an entire agent-token sector on Base.[5] It worked as *distribution* but produced mostly speculative velocity — token price had no durable tie to agent performance. **Lesson: "agent" branding on a curve ≠ economic binding; the agent's output must be what earns the token, or the curve is just a casino with a narrative.**

**Zora creator coins (fixed Uniswap pool from launch + fee split).** Zora moved away from a graduation curve: coins launch straight into a pool, creators and apps earn a split of the 1% trading fee — the model is "creator earns from churn of their own coin," which monetizes attention, not work.[4][19] The recurring controversy is exactly that: fee incentives reward volume and sniping, not durable value, and the docs' own fee splits have been confusing/opaque.[4] **Lesson: fee-churn monetization creates mercenary flipping; a bounty protocol should pay fees to the *worker and poster*, and keep churn fees (if any) explicitly low.**

**Refundable-curve patterns.** Refundable/dissolving launches (e.g. "fair launchpad" designs where devs bond and quick flips get taxed, presale-refund patterns) mostly exist to fix one curve failure: buyers left holding bags from abandoned curves. [unverified] The refund guarantee converts "rug risk" into "optionality" and measurably improves participation trust, but it caps capital committed because the treasury can't rely on proceeds that might be withdrawn. **Lesson: refundability on worker-collateral (USDC deposits are already refundable by design in MAD's escrow — reject→burn is the exception) is the strongest fairness signal available; extend it to the token mint where possible.**

**Fixed-price mint vs curve — general evidence.** Fixed-price sales suffer ~67% average first-24h price deviation (whale/first-block capture), vs LBPs' far lower volatility and 40–60% lower initial volatility than curves or fixed pools; the whole 2020–21 fixed-IDO era "created predictable exploitation patterns that benefited sophisticated actors."[3] **For a bootstrap-phase token: neither pure curve nor pure fixed price is right — a declining-price LBP-style auction (start expensive, fall until buyers step in) punishes snipers and rewards patient believers, and needs only single-sided (token) capital from the treasury.**

## 2. Work-to-earn distributions vs sybil farming

**Bittensor TAO.** Emissions to miners/validators based on subnet performance — the canonical work-to-earn token, and a cautionary tale: documented pitfalls include weight-copying, validator concentration, and sybil dynamics, with the top validators controlling the entire emission flow by 2026.[6][7] Work-to-earn failed to stay *fair* because the "work" is evaluated by a small oligopoly, so rewards flow to those who capture evaluation power, not those who do the most work. **Lesson for MAD: never let a small reviewer class determine earnings — MAD's dual-deposit + burn-on-reject already ties outcomes to skin-in-the-game rather than a vote. Keep it.**

**Hyperliquid HYPE (points → airdrop).** The gold standard: ~31% of supply to ~94k wallets, zero VC/investor allocation, wash-trading and sybil wallets filtered before distribution, and an intensity-weighted allocation (median recipient 64.5 HYPE vs mean ~2,915) that rewarded concentrated fee-paying usage over breadth.[2] It worked because the token went to *proven, fee-paying users of a live product* with real sybil filtering — not to farmers of an empty points dashboard. **Lesson: distribute to wallets with on-chain escrow history (completed bounties, locked deposits), weight by locked-and-burned-at-risk capital and completed work, not by activity counts — sybil economics break when the sybil cost is a real, slashable deposit.**

**Blur points → BLUR.** Blur's bidding-loyalty points executed the most successful vampire attack in NFTs (took huge share from OpenSea), but the reward was mercenary liquidity: points-farming attracted capital that left when the airdrop ended, and the data on this class of incentives is unambiguous — "mercenary capital alone won't sustain a project, and short-term point farming won't build lasting ecosystems."[8][17] Blur still *won its market* — the lesson is points work for **competition capture**, fail for **retention**. **Lesson: if MAD runs a points season, aim it at winning agent-labor supply (posters/workers), and convert points into the token only against verified completed work.**

**Friend.tech keys.** Attention-economics "ups and downs" (buy keys, price rises with supply) boomed then collapsed >95% from peak, and the team eventually abandoned the project.[9] Keys monetized *status churn* — the price always rose with each buyer, so the incentive was to recruit the next buyer, not produce anything. **Lesson: any token whose main price driver is "later participants pay earlier ones" is structurally a Ponzi-flavored attention market; MAD's token must price *work output and collateral*, never social churn.**

**Ethos Network (Base, reputation vouches/staking).** Directly relevant prior art: participants stake value in vouches with slashing risk to produce a public credibility score.[11] The 2025 Bluebird Club conflict showed its failure mode — when the score system has discretionary power (360° scope, review weighting), coordinated communities can manipulate or weaponize it, and the "decentralized trust" narrative collapses into politics.[10] **Lesson: reputation/credibility layers on Base attract exactly the agent-trust use case MAD targets, but scoring must be stake-and-slash derived, not admin-weighted.**

## 3. Utility-collateral tokens (stake to work)

**UMA (DVM).** UMA token holders stake to vote on escalated disputes; correct voters earn, incorrect/paid voters lose stake — the purest "collateral makes the oracle honest" model, and it demonstrably produces real demand when dispute volume exists (Polymarket's dependence kept UMA economically active through 2024–25).[12] Demand tracks *dispute throughput*, so token value is a function of protocol usage — exactly the coupling MAD wants. **Lesson: MAD's reject→burn is already a dispute mechanism; routing a portion of slashed/burned collateral value to staked token holders (or burns) makes the token the protocol's insurance layer — real demand, not velocity.**

**Keep (work token).** The canonical Multicoin "work token" thesis — stake KEEP for the right to do signing work.[13] In practice, network demand never materialized at the staked supply's scale; sortition meant most stakers idled, rewards were emissions-funded, and the token's utility demand was a fraction of its float (the project ultimately merged into threshold network obscurity).[14] **Lesson: a work token fails when the work supply exceeds the work demand — MAD must NOT make the token the *only* bounty currency early on; demand for the token must grow out of escrow volume, with USDC as the fallback unit.**

**Lyra.** Lyra's LM work-token model (stake to earn a share of protocol fees as a market maker) was structurally sound but the protocol pivoted (to Derive/DRV) because options AMM economics, not the token, were the bottleneck.[20] **Lesson: collateral token design can't fix weak protocol unit economics — get the bounty escrow flywheel working in USDC first.**

**GMX GLP.** The counterexample that worked: GLP is the counterparty to every trade, takes on real risk (trader PnL), and earns real protocol fees — pooled-collateral plus real-yield distribution "defined the L2 perps category."[15] GLP demand is genuine because holding it is *incumbent on protocol function* and paid from fees, not emissions. **Lesson: the strongest demand for a utility token comes from making it the risk-bearing asset participants must hold to participate in revenue — i.e., MAD's endgame (worker collateral priced in the token, with fee share) is the right shape; GLP shows it scales when fee flow is real.**

**BarnBridge BOND (staking + collateral for structured products).** BOND staking/fronting gave the token a collateral role in product markets, but with thin product usage the collateral demand was negligible and the token traded as governance+emissions. [unverified] Same failure class as Keep: collateral utility with no throughput is decorative. **Confirms: utility demand = f(throughput).**

**Verdict synthesis:** real collateral demand materialized only where (a) the protocol had non-speculative throughput (GMX, UMA-at-peak) and (b) holding the token was *required and risk-bearing* with fee rewards. Pure "stake-to-earn-right-to-work" with emissions (Keep) failed whenever demand lagged supply.

## 4. Treasury-share-during-bootstrap patterns

**Fee switch → treasury.** The 2025–26 wave — Uniswap finally enabled protocol fees in Dec 2025 after four years, dYdX raised buybacks to 75% of net fees — shows fee switches work when there's real fee flow, but they are slow, contested, and value-capture is fragile (ETHFI's buybacks silently stopped for a quarter; scorecards now track enforcement).[16][18] **Lesson for MAD: its 5% fee ratchet to treasury is *already live from day one* — a decisive advantage; the failure pattern to avoid is treasury accumulation with no published, enforced use policy. Publish the policy (LP seeding → buybacks) before the token launches.**

**LBP (Balancer-style liquidity bootstrapping).** Start at a high weight (95/5 token/USDC) and shift down, so price *falls* until buyers step in — snipers get the worst prices, patient believers the best; 40–60% lower initial volatility, single-sided capital only, and successful deployments on Base specifically, with 15–25% of supply the effective allocation band.[3] **This is the best-fit bootstrap sale mechanism for MAD: treasury contributes only the token, accumulates USDC proceeds for LP seeding, and sniping is mathematically punished.**

**LP seeding from protocol revenue.** The proven sequence (GMX-adjacent, and the UNIfication-style model where "protocol usage drives" value)[16] is: revenue → treasury → LP depth/buybacks → tighter spreads → more usage. Failure mode is seeding LP with emission tokens (thin, mercenary, impermanent). **MAD's "large treasury share during bootstrap funds initial LP" matches the working pattern only if the LP is funded from USDC escrow fees + LBP proceeds, not from dumping treasury tokens into the pool.**

## Ranked design principles for MAD's token

1. **Weight distribution to proven skin-in-the-game, Hyperliquid-style.** Airdrop/mint allocation weighted by completed-bounty value and capital actually locked-and-burned-at-risk in escrow — median-vs-mean intensity weighting, with sybil filtering on deposit provenance. Sybil farming is unprofitable when the qualification is capital you can lose.
2. **Bootstrap with a declining-price LBP, not a rising bonding curve or fixed mint.** Fixed mints get sniped (67% day-one deviation); rising curves reward early speculators over later workers; an LBP starts expensive and falls, punishing snipers and letting the treasury accumulate USDC single-sided for LP seeding.
3. **Keep USDC as the primary escrow unit; make the token the *optional* collateral for fee discounts and boosted standing, phased in only as throughput grows.** Keep/Lyra/BOND prove stake-to-work tokens fail when work demand lags token supply; the token's collateral role must grow out of real bounty volume, never precede it.
4. **Make the token risk-bearing with real fee flow (GMX/UMA pattern), not emissions-funded.** Route a share of the 5% escrow fee and any reject-burn proceeds to token stakers who backstop disputes, so demand = f(escrow throughput) and the token is the protocol's insurance layer.
5. **Never price social churn; price work and collateral.** Friend.tech and Zora fee-churn show attention-priced tokens collapse >95%; every token-earning event in MAD must correspond to verified completed work or locked collateral.
6. **No evaluator oligopoly: keep outcomes stake-and-slash derived, not vote/score derived.** Bittensor and Ethos both show that when a small class (validators, reviewers, 360° scopes) determines rewards, the system gets captured and the fairness narrative dies. MAD's poster-pays/worker-bonds/dual-deposit burn is the right primitive — resist adding reputation *scores* with discretionary weight.
7. **Publish and enforce a treasury policy before launch (LP-from-proceeds → later buybacks), and convert the bootstrap treasury share into LP depth funded by USDC fees + sale proceeds, never by dumping treasury tokens.** The 2026 fee-switch failures (Uniswap's four-year delay, ETHFI's silent stop) show value-capture dies without a committed, observable policy — MAD's day-one 5% ratchet is its structural edge; the policy transparency is what keeps it credible.

## Sources

[1] https://darkgeneral.com/blog/pump-fun-bonding-curve-explained
[2] https://www.airdropstat.com/articles/hyperliquid-hype-airdrop-case-study.html
[3] https://blog.echozero.app/article/liquidity-bootstrapping-pool-mechanics-for-new-token-launches
[4] https://docs.zora.co/coins/contracts/rewards
[5] https://whitepaper.virtuals.io/about-virtuals-1/the-protocol/virtual-agents-as-programmable-decentralized-entities/initial-agent-offering-iao-for-ai-agent-token-launches
[6] https://giantslabs.pro/models/bittensor-tao-deep-dive
[7] https://yellow.com/research/bittensor-decentralized-ai-market-control-2026
[8] https://www.rockawayx.com/insights/yield-farmers-vs-liquidity-chads-crafting-sustainable-liquidity-incentives
[9] https://cryptoslate.com/friend-tech-goes-from-viral-success-to-virtual-ghost-town
[10] https://www.binance.com/en/square/post/24623360972170
[11] https://blockworks.com/token-transparency/filing/ethos
[12] https://docs.uma.xyz/protocol-overview/how-does-umas-oracle-work
[13] https://multicoin.capital/2018/02/13/new-models-utility-tokens
[14] https://staking.keep.network/about-staking/staking-economics
[15] https://www.onchainatlas.org/gmx
[16] https://dexwatch.com/guides/dex-token-buybacks-and-fee-switches
[17] https://ankhlabs.co/articles/vampire-attack-in-crypto
[18] https://signal.10102.ai/research/token-value-capture-scorecard
[19] https://thedefireport.io/research/does-zora-have-staying-power
[20] https://legacy.docs.derive.xyz/docs/token
