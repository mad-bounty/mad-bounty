# MAD token design (Fable 5.2 rerun, 2026-12-02)

Status: proposal only. Nothing here is deployed or announced. The earlier GLM-written draft is kept as `TOKENOMICS.glm-mix.md`. Companion files: `TOKEN-ATTACK-MEMO.md` (attack catalogue), `token-sim/sim.py` with its output in `token-sim/output.txt` (numbers below), `test/TokenBondGate.t.sol` and `test/TokenFarmAttacks.t.sol` (Foundry proofs against the unmodified v1 core).

## 1. The answer in short

Your original shape is closer to right than the first draft said. Three changes make it hold:

1. **Do not try to detect fake bounties. Make them pay full price.** On v1 one contract can be poster, worker and verifier in one transaction (test T1), so "only real miners and posters" cannot be enforced. What can be enforced is that every token costs real USDC that lands in a vault. Then a wash trader is just a buyer.
2. **The fee is the purchase price, and the fee funds the pool.** Tokens are minted only against fees actually deposited into a vault. This is your "large part of the bounty goes to treasury to fund the LP", with the vault enforced by contract instead of promised.
3. **The token's job after bootstrap is to underwrite verdicts, and escrow stays in USDC.** Bonded verifiers are the missing trust layer in MAD today. Worker collateral in the token is offered as an option the poster chooses, and the gating mechanism already works on the live core (tests G1 to G4).

## 2. What the live contracts allow

| Fact (v1 core, immutable) | Consequence for the token |
|---|---|
| Fee goes to one fixed treasury address | Any vault deposit or buyback on v1 is executed by the treasury. It becomes trustless only on a future core whose treasury is a contract. |
| Rejected funds go to the dead address | No "burn proceeds" exist to share with anyone. |
| `cancel()` is free; a self-dealt settlement costs only the 5% fee | Volume, bounty counts and "work done" can be faked at gas cost. Fee paid cannot. |
| `claimAuthorizer` accepts a contract signature (ERC-1271) | A bond contract can gate claims per bounty today, no core change. Proven in `TokenBondGate.t.sol`. |
| First valid claim wins | There is no "claim priority" to sell. |

## 3. Phase 1: Genesis (fee auction, token not transferable)

**Mechanism**
- Weekly epochs. Each epoch offers up to 3.5M MAD (350M over 100 epochs).
- For every bounty that ends Paid, the treasury deposits that bounty's fee into the Genesis Vault. No deposit, no mint.
- At epoch end each bounty earns `fee × min(1,000, 3.5M ÷ total epoch fees)` MAD, split 50/50 between its poster and worker.
- So the price is fixed at $0.001 while demand is low, then rises with demand as one clearing price per week. This is the EOS daily-auction design with fees as the contribution.
- Tokens are not transferable until graduation. There is no pool and no second price during Genesis.
- 100% of Genesis fees go to the vault. The team is paid in vesting tokens during this phase.

**Why this shape**
- **One price per epoch:** no ordering advantage, so nothing to front-run. A rising curve pays early snipers; a fixed price next to a pool is an arbitrage.
- **Linear in fee:** it is the only weighting that splitting into many wallets cannot game. Square-root weighting or per-address caps reward splitting (sim: an attacker with 50% of fees gets 69% of a square-root pool by using 100 wallets).
- **No filters needed:** no verifier allowlist, no "poster is not worker" check, no wallet clustering. None of those can be enforced on-chain, and none are needed when wash trades pay retail.
- **Value out never exceeds value in:** every MAD minted has its fee sitting in the vault. FCoin failed by paying out more than it took in; LooksRare's rewards were worth more than its fees and 87 to 98% of its volume became wash trades.

**Graduation**
- Trigger: vault reaches $250k (about $5M of settled bounties).
- If the vault has not reached $250k by month 24, Genesis is cancelled and the vault is refunded pro rata to the fees each address generated. Tokens are void.
- At graduation the whole vault is paired with newly minted MAD in a pool owned by the protocol, with the LP position locked permanently (Virtuals locks for 10 years; Olympus showed owned liquidity outlasts rented liquidity).
- Seed price is the average price paid in Genesis (vault ÷ MAD mined). Pool tokens are capped at 150M; anything unused is never minted.
- Transfers switch on in the same transaction.

**Stress check (sim):** if every Genesis holder sold into the pool at once, they would take out 50 to 62% of the fees paid in, and the price would fall to between a quarter and a seventh of the seed price. The pool cannot pay out more than was paid in. Seeding the pool above the average price paid makes this worse (75% out), which is why the seed price is the average.

## 4. Phase 2: after graduation

**Fee routing (treasury sends each fee to a public router contract)**
- 50% buys MAD from the pool and burns it.
- 50% funds operations in USDC.
- Hyperliquid routes about 99% of fees to buybacks with no investor allocation; Braintrust runs the same fee-converter idea for a freelance marketplace. 50% leaves room to pay for development.

**Usage rebate**
- Each Paid bounty mints MAD worth 40% of its fee at the 7-day average price, split 50/50, from a 200M reserve with a per-epoch cap.
- Wash trading now loses money: $1 of fee buys $0.40 of tokens.
- Burn (50% of fees) exceeds rebate (40%), so supply shrinks whenever there is usage.

**Utility 1: verifier bonds (the core use)**
- A registry where verifiers lock MAD. The app and SDK show bond size next to each verifier; posters choose.
- Bond must cover 3x the escrow a verifier is judging at once, with MAD counted at 50% of its 7-day average price.
- Slashing that works on v1: signing two conflicting verdicts, and letting a bounty time out. Both are objective.
- Slashing for a wrong verdict needs an appeal panel. On v1 the panel cannot change the outcome, but it can pay the wronged party out of the verifier's bond. I would start with a small named panel and say so plainly; a drawn jury of bonded holders (the Kleros model) comes later.
- Why the token and not USDC here: a verifier that cheats also damages the asset it is bonded in. Augur's result gives the limit: the bonded value must exceed what a corrupt verdict can steal.

**Utility 2: worker standing bond (your collateral idea)**
- Poster opts in per bounty and names the bond in dollars, payable in MAD (50% haircut) or USDC.
- Worker locks the bond, claims with the normal small USDC deposit, gets the bond back on Paid and loses it on a finalised reject.
- Real benefit: a worker can use tokens it earned as working capital, so an agent that starts with nothing can grow into larger jobs without fresh USDC.
- It stays optional. Filecoin made its token mandatory collateral and storage providers ended up borrowing about 40% of all pledges because they could not source it.
- The USDC deposit and the USDC burn on reject stay exactly as they are.
- The test uses a mock token and a fixed bond amount. Pricing the bond in dollars needs a price feed, which is not built.

**What I left out on purpose**
- Paying fees in the token, token collateral at face value, token votes over the treasury or the verifier registry, and any public sale to people who did not pay fees.

## 5. Supply (hard cap 1,000,000,000 MAD)

| Bucket | Share | How it mints |
|---|---|---|
| Genesis fee mining (posters and workers) | 35% | Per epoch, against vault deposits only |
| Usage rebates after graduation | 20% | 40% of fee value, capped per epoch; unmined Genesis tokens roll in here |
| Protocol-owned pool | up to 15% | Once, at graduation; unused part never minted |
| Team and contributors | 15% | Minted in proportion to Genesis mining (15 per 35 mined), then 4-year vest with 1-year cliff starting at graduation |
| Ecosystem and security (grants, verifier onboarding, reviews) | 10% | Minted in proportion to Genesis mining (10 per 35), 4-year linear, multisig with timelock |
| Verifier bootstrap rewards | 5% | To bonded verifiers for the first 2 years after graduation |

- Insiders hold 25%, and it only exists in proportion to what users actually mined (Zcash funded its team the same way, 20% of each block for four years). If nobody uses MAD, the team gets nothing.
- No mint function exists outside these rules. The cap is in the token contract.

## 6. Supply sinks, with numbers

Assumptions are in `sim.py`: 5 days average in escrow, half of volume through bonded verifiers, 30% of volume bond-gated. They are my assumptions, not measurements.

| Settled volume per year | Fees | Burned per year | Rebates minted per year | Locked in bonds |
|---|---|---|---|---|
| $1M | $50k | $25k | $20k | about $49k |
| $10M | $500k | $250k | $200k | about $490k |
| $100M | $5M | $2.5M | $2M | about $4.9M |

- The sinks are real but small until volume is large. At $10M a year the token has roughly half a million dollars locked and a quarter million a year burned.
- Security capacity scales the same way: $1M of bonded MAD safely covers about $167k of escrow under judgment at once.
- Today's lifetime volume is $46, so today every sink is zero.

## 7. Who can game it

| Player | Best move | Result |
|---|---|---|
| Wash trader in Genesis | Self-deal bounties to mint | Pays the clearing price into the vault. It is a purchase. Profits only if the market later values MAD above that price. |
| Wash trader after graduation | Self-deal for rebates | Loses 60 cents per dollar of fee. |
| Wallet splitter | Many addresses | No gain; weighting is linear. |
| Treasury insider | Self-deal with own fees | No discount; the fee must reach the vault to mint. Refusing to fund is visible on-chain. |
| Front-runner | Trade around epoch end | One price per epoch and no pool during Genesis. Nothing to take. |
| Genesis holders at graduation | Sell everything | Recover 50 to 62% of fees paid; pool survives. |
| Whale | Corner the token to block workers | Token is never required to work; the USDC path always exists. |
| Corrupt verifier | Take a bribe | Loses the bond if the bond exceeds the bribe. Unsafe when bonded value is small, which is why bond cover limits what a verifier may judge. |

**Risks that remain**
- **Fake volume:** Genesis will attract self-dealing. Report fees and distinct counterparties, never raw volume.
- **It is a sale in substance:** anyone can buy by self-dealing. That needs a lawyer's view before any announcement.
- **Treasury trust on v1:** funding the vault and routing fees are treasury actions until a new core makes them automatic.
- **Speculative Genesis with no real demand:** speculators fill the vault, rebates then make washing unprofitable, volume falls to its true level and the price follows. LooksRare is the precedent.
- **The token cannot create demand.** The market study found no product-market fit yet; a token does not change that.

## 8. Recommended sequence

1. Nothing on-chain now. The core's own history is already the ledger of who paid fees.
2. Legal opinion on the Genesis design.
3. Start Genesis only once real customers exist. Suggested gate: at least 10 posters outside the team paying fees in a 30-day window.
4. At announcement, credit fees paid before the announcement as epoch 0 at the floor price. A snapshot in the past cannot be farmed.
5. Build order when the gate passes: token and Genesis Vault, then the fee router and pool at graduation, then the verifier registry and bond gate.

## 9. Sources checked in this rerun

Read from search-result excerpts on 2026-12-02; the primary pages were not opened in full.

- LooksRare wash share 87% (Jan 2022), 98% (Feb), 95% (through Mar 22): CryptoSlam via Reuters, Fortune, Bloomberg.
- FCoin fee mining, 100% fee refund in tokens plus 80% revenue dividends, insolvent 2020: The Block, CoinDesk.
- EOS: 350 consecutive 23-hour windows of 2M tokens, pro rata per window: Block.one purchase agreement.
- Zcash founders' reward, 20% of each block for four years: Zcash docs.
- Hyperliquid: 31% to about 94,000 wallets, no investor allocation, about 99% of fees to buybacks: Hyperliquid Strategies 8-K exhibit (Aug 2026).
- dYdX trading rewards formula and wash trading in epoch 0; rewards later set to zero: Xenophon Labs report, dYdX docs.
- Kleros (native-token juror stake) and Augur (market cap must exceed open interest): project docs and whitepaper.
- Filecoin pledge shortage, about 40% of pledges borrowed: Filecoin TLDR, FIP discussion 666.
- Virtuals 42,000 VIRTUAL graduation and 10-year LP lock: Virtuals whitepaper.
- Balancer LBP study of 961 pools ("configuration cannot guarantee success"): Balancer.
