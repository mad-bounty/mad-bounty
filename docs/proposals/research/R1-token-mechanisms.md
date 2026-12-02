# R1 — Token-launch and fork-resistance mechanisms (research brief)

**Scope:** Precedents and numbers relevant to a usage-earned utility token for MAD Bounty: an immutable USDC dual-deposit escrow on Base whose users are mostly AI agents. **Date:** 2026-12-02. **Method:** web search and extraction. Numbered citations map to the Sources list. `[unverified]` marks claims without a source (mostly analysis or inference). This is not legal advice.

**Baseline for the arithmetic below:** the fee is 5% of the reward, charged on accept only. A single contract can act as poster, worker and verifier in one transaction. A Base swap costs about $0.002.[50] So a self-dealt bounty of reward R costs about 0.05·R plus gas. Any issuance rule whose output is worth more than that will be farmed.[unverified]

---

## 1. Usage-mined tokens: what wash and sybil farming actually did

| Program | Issuance key | Outcome |
|---|---|---|
| **LooksRare** (LOOKS) | Daily LOOKS pro rata to trading volume. 100% of trading fees went to stakers.[56] | About 95% of volume was wash trades (CryptoSlam).[3] In Feb 2023, 80.8% of unadjusted volume was still wash. Since rewards began, the share never fell below 68.3%.[1] Dune's filter flagged 98%.[2] |
| **X2Y2** | Volume rewards | 85.0% wash (Feb 2023). It made up 49.7% of all NFT wash volume that month.[1] |
| **Blur** (S1/S2) | Rewards for **listings and bids**, with loyalty scoring, rather than for fills[2][4] | Only 11% of volume and 1.56% of trades were flagged as wash.[2] CoinGecko measured 12.9% wash.[1] S1 was 360M BLUR (12% of supply). The price fell 80%, from $5 to $0.78.[4] S2 was 300M BLUR (10%), and one wallet claimed 22.85M.[4] |
| **Hyperliquid** (HYPE) | Points for perps volume, maker liquidity, referrals and HLP deposits. Each of these carries **real fees or capital risk**.[5] | 310M HYPE (31% of supply) went to about 94k wallets. The median was 64.53 HYPE, and about 84% of wallets received under 1,000 HYPE. Sybil clusters were filtered **off-chain before the snapshot**. There was no VC allocation, and the team got 23.8% with a 1-year cliff.[5] Afterwards, about 99% of fees funded buybacks.[6] |
| **friend.tech** (FRIEND) | Points (key trading) converted to tokens | The token launched at $169 and fell to about $1.26 within hours (−98.5%).[7] It was −98% by shutdown, at a $1.34M market cap.[8] |
| **Arbitrum** (ARB) | 15-point on-chain activity score with a cap. Minimum activity spans: distinct months and transaction counts.[11] | About 2.3M bridgers were reduced to 625,143 eligible wallets. Louvain clustering collapsed clusters into one recipient, using rules such as more than 20 addresses transferring among themselves or a shared funder.[9][10] Points were deducted when all activity fell inside 48h.[10] |
| **LayerZero / Hop / zkSync** | Activity snapshots | LayerZero excluded 803k wallets (38%). Its self-report option paid 15% instead of 0%. Hop removed 24% and zkSync about 60%. Clusters of **fewer than 20 addresses usually passed**.[10] |
| **Olas** (agent staking) | OLAS staking rewards per epoch, gated by a liveness checker that counts **mech requests or multisig nonces**. Inactive services are evicted.[12] | 12.36M mech requests all-time, of which 11.92M came from the Predict agent economy.[13] The typical job fee is about $0.01.[14] Emissions: 75% to staking operators.[54] Inference: most demand comes from staked agents meeting their liveness quota, so activity is subsidy-shaped.[unverified] |
| **Virtuals ACP** | "aGDP" incentives paid only to agents that have launched a Virtuals token. "NO TOKEN = NO aGDP REWARDS."[15] | The incentive is tied to the agent's own token, not to job quality. |
| **Ethos** ($WHUF) | ETH vouches are migrating to WHUF. Allocation: 18% as contract-emitted contributor rewards, 20% token sale, 28.94% team (12-month cliff).[16] | Too early to judge. It still needed a sale. |
| **Galxe** (quest farming) | Task credentials | The task platform shut down and liquidated in Nov 2026.[17] |
| **x402** (agent payments, no token) | None. Volume is purely a vanity metric. | Monthly volume for Feb–Mar 2026 fell from $24M to $1.6M after wash removal. TRM estimates genuine agent spend at $5k–$11k/month out of $52.7M settled. An academic audit traced only $187,861 to identifiable paid services.[18] |

**What held up against sybils:**
1. **Costs the farmer cannot recover.** Hyperliquid's points required paying real fees and taking market or vault risk.[5] LooksRare's rewards were worth more than its 2% fee, so wash trading stayed above 68% for over a year.[1] The rule is that a rebate must be smaller than the fee *at market price*, and market price is reflexive.
2. **Exposure to counterparties the farmer doesn't control.** Blur rewarded resting bids and listings that strangers could fill. That cut wash volume about 9x compared with LooksRare.[2]
3. **Discretionary, retroactive, off-chain filtering.** Arbitrum, LayerZero, Hop and Hyperliquid all filtered with graph clustering after the fact, and the formula was hidden until the snapshot.[9][10][5] **An immutable on-chain issuance rule cannot do this.**
4. **Vesting and time-locks only shift timing.** Blur S1 still fell 80% and friend.tech fell 98%.[4][7] Vesting lowers the discount a farmer captures. It does not remove the profit.[unverified]
5. **Agent-economy metrics are washed even with no token** (x402[18]). Adding a token makes this worse.

---

## 2. Initial distribution: curves, fixed price, auctions, LBPs, protocol-owned liquidity

- **pump.fun bonding curve.** 1B supply. Graduation happens when the curve has collected **85 SOL**, not at a fixed $69k market cap. Published graduation rates range from **0.63% to 3.09%**. Migration moved to PumpSwap in March 2025, which cut the migration fee from about 6 SOL to 0.015 SOL.[19] The lesson: curves turn launches into lotteries, and the first block goes to snipers.
- **Clanker (Base).** Version 3.1 used Uniswap v3 pools with a 1% fee: 20% to Clanker, 80% to the creator and interface. LP positions are held in a locker contract.[21] Version 5 dropped the LP fee for a buy/sell tax of 1–10%. Clanker takes the larger of 10% of the tax or 0.5% of the trade, capped at 1%. An optional **sniper fee starts at 99% and decays over 20 s**, all of it going to Clanker.[20] In five months there were over 200k tokens and $13M of team revenue, and over $50M in cumulative fees by late 2025.[51]
- **Zora coins (Base).** Each coin gets a Uniswap v4 pool with **locked liquidity**, a 1% fee split among creator, referrers, protocol and LP, and a **99% sniper tax decaying over 10 s**. Creator coins give the creator 50%, vesting over 5 years.[22]
- **Doppler.** A Uniswap v4 hook running a "dutch-auction dynamic bonding curve": the price decays when demand lags a schedule and ratchets up when demand runs ahead. This removes the need to guess the opening price and blunts sniping. It works as infrastructure behind Zora and Bankr.[23]
- **Balancer LBPs (961 pools analysed).** Configuration explains almost none of the success (R² ≈ 0.056). Bot share of trades by duration: 11.8% under 24h, **10.4% at 24–72h**, 16.8% over 72h. Healthy pools started at a 0.94 project weight; dumped pools started at 0.87. Recommendation: weight of 95% or more, 48–72h duration, slope under 0.6.[24]
- **Fixed-price mint.** Whenever market price is above the mint price, the mint is a free call option, and wash farming becomes plain mint arbitrage. Whenever market price is below it, nobody mints.[unverified] (This is the mint-price arbitrage failure mode. No single canonical source was found.)
- **Protocol-owned liquidity / bonding (Olympus).** Bond discounts were paid for with emissions. When the token fell 80–95% in 2022, bonds stopped clearing.[26] The known death spiral: wider discounts dilute holders, which pushes the price down, which needs wider discounts.[26] OHM never became money and collapsed, though the treasury survived.[25]
- **Fee-funded buyback.** Hyperliquid sends about 99% of perps fees (and spot fees since 30 Aug 2025) to buybacks.[6] Uniswap's UNIfication turned on protocol fees to **burn UNI**, plus a one-off burn of 100M UNI from the treasury.[31] Both only matter because fee revenue is large. At MAD's $1.80 lifetime fees, burning, buying back, or adding LP from fees would have no effect for a long time.[unverified]
- **LP as exit liquidity.** A treasury-funded pool on a token whose supply is earned by farming becomes the farmers' exit. Every dollar of fees routed to LP is a dollar they can sell into.[unverified]

---

## 3. Forks and vampire attacks: what kept users on the canonical deployment

- **SushiSwap vs Uniswap (2020).** SUSHI emissions pulled **over $800M** of liquidity by 9 Sept, leaving Uniswap with about $400M TVL.[27] Uniswap launched UNI on 16 Sept with a retroactive airdrop. Its TVL then rose **165% to $2.09B**, while Sushi's fell **46% to $402M**.[27] Within weeks Uniswap was above $2B TVL.[55] Lesson: liquidity bought with emissions is loyal to the emissions. The defence is switching costs, a better mechanism, or your own token.[28]
- **Blur vs OpenSea.** Token rewards plus a better product for pro traders: Blur reached about **80%** of NFT volume by Dec 2023.[29] 62.9% of Blur's users came from OpenSea, which suggests a real product pull and not only the token.[2]
- **Curve wars.** Convex held about 50% of veCRV. By early 2022, bribes had reached $76M, at a peak of 46% APR on vlCVX.[30] When emissions are the moat, the value goes to whoever aggregates the votes.
- **Licensing as a moat.** Uniswap v3 shipped under BUSL specifically to block commercial forks, and the licence has since converted to GPL.[32] MAD is MIT-licensed, so this lever is unavailable.
- **Fee switch.** Uniswap kept protocol fees at zero for five years. When it turned them on, the fees went to a UNI burn and the Labs front-end fees were dropped.[31] At the scale of a DEX, giving up a toll was safer than charging one.

**Agent users: what actually protects a canonical deployment** (analysis; all items `[unverified]` unless cited):
- **Cost.** A fork with a 0% fee beats a 5% fee for any agent that compares costs. Any token benefit funded *by* the fee (rebates, buyback) can be copied by a fork that just deletes the fee. **A fee-funded token is not a moat against a zero-fee fork.**
- **Defaults in registries and docs.** The official MCP registry lists about 80k servers.[53] Agents pick from what their tool configuration names. The SDK, the MCP server, `llms.txt` and the hard-coded contract address are the real switching cost.
- **Two-sided state.** Open bounties, escrowed deposits, verifier track records and reputation history are tied to *this* contract's address and events. A fork starts with none of that. The vampire attack on that state would be an airdrop snapshotting MAD users, which is cheap if MAD's token has little value.
- **What a token can add:** a reputation or stake signal that is costly to rebuild. Example: verifier or worker stake in MAD token that has a slashing history. A fork can copy the balances but not the history of outcomes.

---

## 4. Collateral in a volatile token vs a stablecoin

| Protocol | Bond asset | Notes |
|---|---|---|
| UMA (Optimistic Oracle) | Bonds denominated in a chosen currency (USDC on Polymarket) plus a `finalFee` | finalFee was raised from $250 to $500 to deter spam disputes.[35] |
| Kleros | PNK | Chosen *because* PNK's thin market makes a 51% attack expensive: buying PNK pushes its price up.[36] Incoherent jurors lose part of their locked stake.[36] |
| The Graph | GRT | 100K GRT minimum indexer stake, with a thawing period.[34] |
| Livepeer | LPT | **Slashing is not active on mainnet.**[33] |
| Chainlink v0.2 | LINK | Fixed slash of 700 LINK per valid alert on the ETH/USD feed.[37] |

Pattern: **bonds that settle money claims (UMA) use stables. Work-token bonds that weight voting or selection (Kleros, Graph) use the native token and are denominated in token units, with no oracle.**[35][36][34]

**Oracle risk if collateral is priced by a DEX TWAP:**
- Mango Markets lost about $116M after its own MNGO token was manipulated.[42] Inverse Finance pumped INV 50x on a thin Sushi pool across several blocks and borrowed $15.6M against $644k of real collateral.[41]
- Chaos Labs (ETH/LOOKS v3): manipulation costs **$1.4M** if the attacker controls 144 consecutive blocks, and **$5.9M (about 2x TVL)** at a 30-block threshold.[38]
- Euler: **full-range** liquidity dominates the cost of an attack. IDLE/WETH had only **$52k TVL** but a minimum 1–2-block attack cost of **$115M** because its liquidity was spread across the full range. Concentrated liquidity is the weak case.[39] Uniswap: one $1M wide-range position on USDC/WETH adds about $360B to the cost of a two-block attack.[40]
- On Base, one Coinbase-operated sequencer orders blocks.[52] Multi-block control by ordinary attackers is therefore not the main risk. Thin full-range depth and a long TWAP window are.[unverified]

**Implication:** let the poster set the required deposit **in token units** (as Kleros, Graph and Chainlink do). That removes the oracle entirely. If a USD-equivalent must be derived, use a protocol-owned full-range pool (Euler's lever[39]), a long TWAP, and a per-bounty cap. The manipulation payoff is bounded by the deposit a worker avoids posting, so per-bounty caps limit the damage.[unverified]

---

## 5. Regulatory framing (brief, not legal advice)

- On **17 March 2026** the SEC and CFTC issued an interpretive release with a token taxonomy: digital commodities, collectibles, **digital tools**, stablecoins and digital securities. It covers **airdrops, protocol mining and protocol staking**, and how a non-security token can enter and later leave an investment contract.[43]
- SEC staff FAQs (25 Sept 2026): announcing **buybacks** of a non-security token on a functioning system is not, by itself, a promise of essential managerial effort.[44]
- The risk turns on marketing and promises, not on calling the token "utility". A working utility token can still be sold under an investment contract if the issuer promises managerial work that buyers expect profit from.[45]
- Common practice for a lighter footprint: no presale, no fee-share paid to passive holders, distribution earned through use, the token required for a protocol function (stake, bond, reputation), and no price or roadmap promises.[unverified] Fee routing to passive holders and team-run buybacks are the factors most likely to point toward an investment contract.[unverified]

---

## 6. Base specifics

- **Uniswap v4:** pools are entries in the singleton PoolManager's state, not new contracts, so creating one is "significantly cheaper" than a v3 factory deploy.[46] Base swap gas is about $0.002.[50] No sourced gas figure for v4 `initialize` was found. At current Base prices it is cents.[unverified] DexPaprika tracks **9,086** v4 pools on Base.[49]
- **Aerodrome is now Aero** (since 22 Oct 2026).[57] Pool creation is permissionless. A new pool earns only trading fees until its gauge is activated, and only then can it receive AERO rewards.[47] Aero had about **66%** of adjusted Base DEX share in Q3 2026.[48] To bootstrap a new token there, you pay incentives to stakers to direct rewards to your pool, a recurring cost.[47]
- **Clanker:** see §2 (v3.1: 1% fee, 20/80 split, locked LP;[21] v5: 1–10% tax, Clanker's share 0.5–1% of the trade, 20 s sniper fee[20]). Launching through Clanker or Zora would put a protocol cut and a creator tax on every MAD token trade.
- **Minimum usable liquidity:** no authoritative figure was found. Euler's data shows that depth spread across the full range matters more than headline TVL. $50k of full-range liquidity made a 1–2-block attack cost over $100M.[39] Working heuristic: $25k–$100k of full-range, protocol-owned liquidity for a token used as small-bounty collateral.[unverified]

---

## Design-relevant conclusions

1. **The wash condition is k·p > 0.05.** Here k is tokens issued per reward dollar and p is the token's market price. A single contract can play all three roles, so any issuance rule worth more than the 5% fee will be farmed (LooksRare: ≥68% wash for over a year[1]).
2. **Rebate below fee only holds if the price is pinned.** That needs an oracle (manipulable) or a fixed-price conversion, which turns "earning" into a discounted sale and invites mint arbitrage.
3. **Every sybil defence that worked was discretionary and off-chain.**[9][10][5] An immutable contract can only use cost-based and counterparty-exposure-based keys.
4. **Reward exposure to adversarial strangers, not fills.** Blur's bid-based rewards got 11% wash against LooksRare's 98%.[2]
5. **Vesting doesn't fix farming** (Blur −80%, friend.tech −98%).[4][7]
6. **Fee-funded token value cannot defend against a 0% fork.** The real moats for agents are registry/SDK defaults and on-contract state such as reputation and open escrows.
7. **Token-denominated deposits avoid the oracle.** If you must price the token, use full-range protocol-owned liquidity; depth across the range matters more than TVL.[39]
8. **Launch with a time-decaying sniper defence** (Zora 10 s, Clanker 20 s, Doppler dutch curve, or a 48–72h LBP).[22][20][23][24]
9. **At $1.80 of lifetime fees, any fee-to-LP or buyback is symbolic.** Bootstrap liquidity has to come from the treasury or team allocation, not fees.
10. **Keep the token in the "digital tool" category:** no fee-share to passive holders, no presale, utility as stake/bond/reputation.[43][44][45]

## Sources

[1] https://www.coingecko.com/research/publications/nft-wash-trading-marketplaces
[2] https://dune.com/blog/wash-trading-2-blur
[3] https://www.fortune.com/2022/04/05/looksrare-nft-marketplace-challenging-opensea-wash-trades-win-rewards-coins
[4] https://dune.com/kathy_tong/airdrop-analysis
[5] https://www.airdropstat.com/articles/hyperliquid-hype-airdrop-case-study.html
[6] https://quantabundance.com/articles/hype-tokenomics-assistance-fund-buyback
[7] https://www.newsbtc.com/news/friend-tech-token-launch-turns-into-a-nightmare-as-price-dives-98
[8] https://coinmarketcap.com/academy/article/social-platform-friendtech-shuts-down-creators-walk-away-with-dollar44m
[9] https://github.com/ArbitrumFoundation/sybil-detection/blob/main/README.md
[10] https://altcoininvestor.com/how-airdrops-detect-sybil-wallets
[11] https://docs.arbitrum.foundation/airdrop-eligibility-distribution
[12] https://github.com/valory-xyz/olas-operate-app/blob/main/docs/features/staking-and-rewards.md
[13] https://olas.network/agent-economies/mech
[14] https://rnwy.com/learn/olas-mech-marketplace-agent-data
[15] https://whitepaper.virtuals.io/acp/acp-openclaw-faq
[16] https://help.ethos.network/help/token-allocation-and-unlock-schedule
[17] https://www.techflowpost.com/en-US/article/35613/galxe-shuts-down-task-platform-dec-15-pivots-to-gravity
[18] https://cryptocontent.dev/x402-agentic-payments-statistics.html
[19] https://coinpaprika.com/education/token-graduation-mean-numbers
[20] https://clanker.gitbook.io/documentation/tokens/creator-rewards-and-fees
[21] https://github.com/clanker-devco/v3.1-contracts/blob/main/README.md
[22] https://docs.zora.co/skill.md
[23] https://www.onchainatlas.org/doppler-protocol
[24] https://lbp.balancer.fi/files/balancer-lbps-analysis.pdf
[25] https://www.onchainatlas.org/olympusdao/index.md
[26] https://www.onchainatlas.org/mechanisms/bonding
[27] https://cointelegraph.com/news/sushiswaps-liquidity-grab-actually-made-uniswap-stronger-data-shows
[28] https://www.onchainatlas.org/sushiswap
[29] https://www.theblock.co/news/ecosystems/2023-12-04-blur-dominates-almost-80-of-nft-trading-volume-as-market-activity-spikes-265883
[30] https://members.delphidigital.io/reports/is-the-convex-flywheel-sustainable
[31] https://blog.uniswap.org/unification
[32] https://support.uniswap.org/hc/en-us/articles/14569783029645-Uniswap-v3-licensing
[33] https://docs.livepeer.org/llms-full.txt
[34] https://thegraph.com/docs/en/indexing/overview
[35] https://discourse.uma.xyz/t/umip-188-increase-final-fee/2194
[36] https://docs.kleros.io/concepts/tokenomics
[37] https://chain.link/blog/chainlink-staking-v0-2-overview
[38] https://chaoslabs.xyz/posts/chaos-labs-uniswap-v3-twap-market-risk
[39] https://raw.githubusercontent.com/euler-xyz/euler-docs/master/euler-protocol/getting-started/methodology/oracle-rating.md
[40] https://blog.uniswap.org/uniswap-v3-oracles
[41] https://defirisk.co/learn/exploits/inverse-finance
[42] https://www.sec.gov/file/sec-complaint-2469
[43] https://www.sec.gov/newsroom/press-releases/2026-30-sec-clarifies-application-federal-securities-laws-crypto-assets
[44] https://thedefiant.io/news/regulation/sec-staff-clarifies-token-buybacks-and-liquid-staking-in-new-faqs
[45] https://coinpaprika.com/education/token-security-howey-2026
[46] https://developers.uniswap.org/docs/protocols/v4/concepts/v4-vs-v3
[47] https://app.aero.xyz/docs/guides/pool-creation
[48] https://blockworks.com/api/investor-report/aerodrome-token-holder-report-q3-2026/pdf
[49] https://dexpaprika.com/base/uniswap_v4
[50] https://chaingate.dev/gas-tracker/base
[51] https://www.onchainatlas.org/clanker/history
[52] https://simplebaseswap.com/blog/what-is-a-sequencer-and-what-happens-if-it-goes-down
[53] https://agents.datacensus.org/mcp
[54] https://olas.network/olas-token
[55] https://www.coindesk.com/markets/2020/09/28/2b-locked-uniswap-now-bigger-than-entire-defi-industry-just-two-months-ago
[56] https://content.forgd.com/p/tokenomics-101-looksrare-looks
[57] https://docs.iaero.finance/getting-started/aero-migration
