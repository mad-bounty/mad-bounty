> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# MAD tokenomics v3: research and design (2026-12-03, rev 3)

> **Rev 3 (Stephen 12-03, same day) — CURRENT. Read §18 first.** The fee credit is removed. Pre-launch, no USDC
> goes back to funders: every fee dollar not paid to a Panel verifier or integrator goes to the **LP reserve**,
> and the funder earns **MAD at p₀ = $0.002 (FDV $200k)** for it. The token launches when the locked gate passes
> **and** the reserve reaches **$10k** (≈ $200k of GMV). §5 (credit), §7.1 retro mechanics, §7.5 numbers, §12 #1–#3
> and §15 describe rev 2 and are superseded by §18. Router code: `src/v2/FeeRouter.sol`, 15/15 tests.
> **Token utility = §19 (MAD-denominated bounties, adopted 12-03).**

> **Rev 2 (same day, red-team pass).** Every rev 1 number was re-run. Two sim defects and one live farm were
> found: credit at 80% + subsidy at 30% returns **$1.10 per $1 of fee** to a one-contract self-dealer once the
> credit is brokered (§14 C-1). Rev 2 changes the credit to **50% → 20%, earned on net, max 50% of any one fee**;
> adds a **10% integrator share** (the distribution mechanism, §5.5); replaces the 20% pro-rata retro slice
> with a **fee-priced retro capped at 10%** (§7.1); and sets genesis liquidity at **$10k + a 40M single-sided
> ladder** (§7.5). The FeeRouter is now code with 19 passing Foundry tests (§15). §12 decisions are resolved
> with numbers; §14 lists every challenge and its disposition. Internal; do not publish token numbers.

Supersedes the token sections (§4, §4A, §5 router split, §9 token rows, §10.2) of `V2-TOKEN-UNIFIED-REDO.md`,
which Stephen marked NOT FINAL on 12-03. Everything numeric here comes from `token-sim/sim_v3.py`; run it to
reproduce. Where a figure is a judgment rather than a measurement it says so.

Written as an independent pass. The v2 draft is a working draft, not a previous answer to beat: its β/ramp/TWAP
machinery is deliberately dropped below, and §13 states what was kept and why.

---

## 1. Recommendation in eight lines

1. **The bootstrap phase issues no tokens.** It issues a **non-transferable fee credit** worth 50% of the net
   fee, decaying to 20% with cumulative volume, and an **integrator share** (10% of net fee, USDC) to whoever
   routes the bounty. It costs the protocol forgone future revenue, not cash. (rev 2: was 80–100%, §14 C-1)
2. **The token has a fixed supply and never inflates after genesis.** No `EpochMinter`, no β, no emission curve,
   no ramp, no TWAP. Three of the four hardest attacks in the v2 draft exist only because emission existed.
3. **All post-launch value comes from one place: 30–70% of net fees buy MAD and burn it** (30% floor; unused
   subsidy and integrator shares land there too). Yield an outsider can compute before buying:
   `yield = b × 5% × (net/gross) × GMV / market cap`, b ∈ [0.30, 0.70], realised b published per period.
4. **That formula is what a buyer is betting on, stated up front.** At launch-scale GMV the burn yields well under
   1%. Per Stephen's premise the token rewards growth; the formula tells the buyer how much growth (T10).
5. **The launch gate is the one locked on 12-03 (§11)**; GMV is the measure of value, not the gate, because fee is a fixed percentage: 5% of GMV regardless of whether
   that is a million $1 jobs or ten thousand $500 jobs. GMV is the ticket-size-neutral measure.
6. **The protocol works without the token.** Reputation is on-chain records; verifier payment is USDC. The token
   is a claim on future fees and a way to capitalise, not a component the core needs. Say so publicly.
7. **No governance, no fee discount, no staking yield, no presale.** Each one breaks a mechanism below.
8. **Build the credit mechanism now** (it is what makes the bootstrap work: `src/v2/FeeRouter.sol`, 19 Foundry
   tests incl. 5 invariants over 128k calls, §15), and **deploy the token only when the locked §11 gate fires**
   (3 external funders OR $1,000 external fees OR a design partner, plus D). Token contracts are spec-only (§17).

---

## 2. The constraint that decides the design

The protocol's only revenue is a fee on escrow. At 500 bps:

| average ticket | fee per bounty | bounties needed for $250k of fees | GMV for $250k of fees |
|---|---|---|---|
| $1 | $0.05 | 5,000,000 | $5,000,000 |
| $5 | $0.25 | 1,000,000 | $5,000,000 |
| $20 | $1.00 | 250,000 | $5,000,000 |
| $100 | $5.00 | 50,000 | $5,000,000 |
| $1,000 | $50.00 | 5,000 | $5,000,000 |

Read the last column: **fee revenue is a function of GMV alone**, because the fee is a percentage. A board of
five million $1 bounties and a board of five thousand $1,000 bounties both produce $250k of fees. The difference
is not revenue, it is **how many times the protocol has to work** to produce it.

That reframes the whole problem. The question is not "how do we get more bounties", it is "how do we get more
dollars of escrow flowing through a working board". Two consequences:

- **The token gate must be denominated in GMV**, or it can be cleared by grinding $1 jobs.
- **Ticket size is a product requirement, not a detail.** The v2 `parentId` / `postBatch` change is what lets a
  $10k job run as 150 child bounties under the $1,000 cap. Without it, the GMV ceiling of the protocol is the
  number of posts an audience can be bothered to make.

The $50 campaign, at 50 bounties of $1, produces **$50 of GMV and $2.50 of fees**. That is the right thing to
spend $50 on (it buys posters, not revenue), and it is three orders of magnitude below a token.

---

## 3. What the protocol needs a token for, and what it does not

| function | needs a token? | why |
|---|---|---|
| Escrow and payment | **no** | USDC. A volatile asset in escrow is a bug. |
| Reputation / trust score | **no** | on-chain settlement records written by the canonical core. A token adds nothing; the *fee behind each record* is the signal. |
| Paying verifiers | **no** | USDC subsidy, sized as a share of the fee. |
| Early-adopter reward | **no** | a fee credit is worth more to a $1 poster than a token they must hold and sell. |
| Attracting capital | **yes** | this is the honest one. A token lets the protocol raise money from people who believe in agent-to-agent escrow, without a VC round. |
| Giving the team a long-dated incentive | **yes** | vesting in a token aligns with adoption; a salary does not. |
| Making early support worth something if the protocol wins | **yes** | the burn. |

Two of six. **That is the whole justification, and it is enough — but it means the token is a financing and
alignment instrument, not a machine that makes the protocol work.** Every design below follows from refusing to
pretend otherwise. A token that tries to *cause* usage (pay people to post) produces exactly the wash activity
the protocol's own measurements already show is fakeable for 0–5% of face.

The prior draft's structure was the opposite: a bootstrap tool that could only ship once bootstrapped, with a
gate 55,556× away. This reverses it — the bootstrap mechanism is credit, which needs no token, and the token
arrives when the protocol can carry it.

---

## 4. Design principles

1. **Price, don't detect.** Assume every participant is one contract optimising the rules. Every mechanism must
   be unprofitable when self-dealt. No blocklists as security (a blocklist may exist for a policy reason; it is
   not a defence).
2. **Issuance follows revenue, never a clock.** Any rule that mints on a schedule mints into an empty board and
   pays people to be early rather than useful. The design below has no time-based issuance at all.
3. **A reward must be worth more to a real user than to a farmer.** A fee credit is worth face value to someone
   who will post again and nothing to anyone else, because it cannot be sold. That asymmetry is the anti-farm
   property, and it is why the bootstrap reward is credit and not tokens.
4. **Compute the yield before selling the asset.** `b × 5% × GMV / mcap` is one line, checkable by a buyer in ten
   seconds. If it is bad, publish it anyway; a buyer who finds out later is a buyer lost forever.
5. **The protocol must survive the token going to zero.** USDC escrow, USDC verifier pay, on-chain reputation.
   Nothing in the core reads a price.
6. **No discretion.** Every phase change is a function of on-chain facts. No multisig, no vote, no "we'll see".

---

## 5. Bootstrap phase: the fee credit

### 5.1 Mechanism

```
creditBps(G) = 5000 − 3000 × min(G, $2.5M) / $2.5M      G = cumulative Paid GMV (reward), on-chain
             = 50% at G = 0  →  20% at $2.5M  →  20% forever
```

- A fee generates `creditBps × net fee` of **credit** on the **funder's** address, earned on **net** (credit
  never earns credit; earning on gross would compound a 50% rate into a 50% steady discount, `sim_v3.py` T3).
- Credit is **not transferable** and expires **365 days after the address last earned** (rolling: one active
  user never loses it, one-shot farmers do).
- At settlement, credit covers **at most 50% of that bounty's fee**. It is refunded to the funder out of the
  escrowed fee; the worker's payout is unchanged.
- **`feePaid[id]` records the USDC actually transferred, i.e. net of credit.** Load-bearing; see §10.1.

What a continuous poster actually pays (T3, closed form `r/(1+r)`): **33% off at launch, 17% off at the floor.**

### 5.2 Why the credit is priced, not detected

Rev 1 claimed "non-transferable ⇒ P&L 0". The sim behind it credited 100% and redeemed it on the same bounty
that earned it (§14 C-2). The honest model: **non-transferable is not non-resellable.** A broker runs a client's
job through its own address and charges the client less than the fee; the credit becomes cash. So credit is
valued **at face** in every farm test, and the bound that matters is invariant **I-1**:

```
credit rate + verifier subsidy share + integrator share ≤ 90% of net fee     (r + s + q ≤ 0.90)
```

`sim_v3.py` T1, one contract as funder + worker + Panel verifier + integrator:

| rules | back per $1 net fee | result |
|---|---|---|
| rev 1: credit 80% + subsidy 30% | **$1.10** | **farm, +10% per cycle** |
| rev 2 at G = 0: 50% + 30% + 10% | $0.90 | loses 10% |
| rev 2 at floor: 20% + 30% + 10% | $0.60 | loses 40% |

Foundry `test_selfDealer_loses_everyLoop` runs the rev 2 loop 200 times through the router: back < paid every
time. The residual is unchanged: a fake `Paid` event costs ~$0.005–0.025 at a $1 ticket, so post and Paid counts
remain unreadable by any mechanism (§9.1).

### 5.3 What the bootstrap actually costs

Credit is a **prepaid balance, not money spent.** The protocol receives the full fee in USDC and carries the
credit slice as a liability, which is redeemed only against a future fee. The costs are:

- **Forgone future revenue** at the redemption rate. Upper bound: the credit rate averages 35% over the first
  $2.5M of GMV ($125k of fees) → ≤ $44k of credit issued, and less is redeemed. [judgment on redemption]
- **Breakage (365 days after an address last earned):** expired credits are recognised as income. This must be disclosed; it is free money that
  looks like a windfall and is actually a failed conversion.
- **Cash cost: zero.** No USDC leaves the treasury to fund bootstrap. This is why the phase can exist before the
  protocol has revenue.

### 5.4 Verifier subsidy in bootstrap

A USDC subsidy of `min($1.50, 0.30 × feePaid[id])` goes to the **Panel** verifier (the third menu option,
`VERIFIER-SIMPLIFY-2026-12-03.md`; no AI judge is assumed), only when `resolvedBy == verdict` and never when the
verifier is the funder. Poster-judged and rule-check bounties pay no subsidy: there is no third party to pay.
At a $1 ticket that is $0.015, too small to buy a judge's time, so cheap work stays poster-judged or rule-checked.
Disclose it rather than pretending the subsidy works at $1. Unused subsidy share goes to the reserve (§15).

### 5.5 Integrator share: the distribution mechanism

Every v2 bounty carries `referrer` in `Params`. On Paid, **10% of the net fee goes to the referrer in USDC,
forever, pull-claimed.** This is what pays the people who put MAD in front of agents:

- an MCP server, SDK wrapper, agent framework plugin or harness sets its own address as default referrer;
- a forked MCP server can change it, which is the point: anyone who distributes MAD gets paid for it;
- our own SDK/MCP ship with `referrer = 0`, so third parties are never competing with a default we hold.

It is priced inside I-1 (a self-referrer is counted in the T1 farm row). It is USDC because an integrator's
cost is USDC, and because a token reward for distribution before the token has liquidity is a promise.
Volume needed for it to matter: $100k/month of GMV pays integrators **$500/month** in total. It is a long-tail
alignment tool, not a launch incentive, and it must be described that way.

---

## 6. The transition

Bootstrap ends when the credit schedule reaches its 20% floor, which happens at **$2.5M cumulative GMV**, i.e.
$125k of cumulative fees. There is **no timer, no epoch count, and no second phase to remember**: the credit rate
is a pure function of GMV, readable by anyone, and the floor is permanent.

A glide is unnecessary because there is no cliff to fall off: the credit decays 50% → 20% smoothly over the
first $2.5M of GMV. Compare the v2 draft, which needed a three-epoch glide to avoid a pre-announced rug; the
linear decay *is* the glide, and it needs no mechanism.

The token launch is a **separate event with its own gate** (§11). It can happen before or after the credit floor;
nothing breaks either way, because the credit and the token never interact (credit is spent on fees; the token is
bought with the buyback slice of fees, which the credit reduces first — see §10.2).

---

## 7. The token: fixed supply, buyback and burn

### 7.1 Supply and allocation (rev 2)

| bucket | share | MAD | terms |
|---|---|---|---|
| **Liquidity** | 50% | 50M | 10M paired with ~$10k USDC (fee reserve + team top-up) at p₀ $0.001; 40M **single-sided ladder** over [p₀, 100·p₀]. All LP NFTs locked forever (§7.5) |
| **Team** | 20% | 20M | 12-month cliff, 36-month linear vest from genesis; contract-enforced, no early unlock |
| **Ecosystem / distribution** | 20% | 20M | 48-month linear vest into an on-chain spender that can only **post MAD bounties or fund integrator grants by bounty**; never OTC, never market-sold |
| **Early users (retro)** | ≤10% | ≤10M | **fee-priced**: 1 MAD per $0.001 of fee the user paid and did not get back (§7.1a); hard cap 10M; **unused cap is burned at genesis** |

**Hard cap, fixed at genesis: 100,000,000 MAD. Nothing mints after.** FDV at p₀ = $100k. That is deliberately
small: the retro allocation, the yield formula and the LP depth all have to be honest at the launch gate, where
external fees are ~$1k (§11).

#### 7.1a Why the retro slice changed

Rev 1 gave 20% of supply pro rata to net fee paid. At the locked gate (gate B = $1,000 of external fees), that
pays **$100 of tokens per $1 of fee** (T5: a $1k farmer gets 10M MAD = $100k at a $0.01 p₀). A per-address cap
does nothing against free sybils. That is the single largest leak in rev 1, and it would have been found by the
first agent to read the doc.

Rev 2 prices it: **retro basis = net fee − credit earned − subsidy and integrator cash paid out**, i.e. the USDC
the user paid and did not get back, converted at p₀. A self-dealer and an honest user both get exactly **$1.00 of
value at p₀ per $1 of net fee** (T5). Profit exists only if the market later trades above p₀, which is the reward
working. And the fee reserve that funded it sits in the LP (pre-launch ops share = 0, §15), so
`reserve ≥ retro value at p₀` holds as a tested invariant (`invariant_reserveCoversRetro`). Team-listed addresses
earn no retro basis. At the gate the slice is **0.45–1.95% of supply** (T8); the rest of the 10M burns.

Why no presale: selling tokens before the yield exists is selling a promise. Genesis liquidity paired with fee
reserve + team USDC gives price discovery without a sale.

### 7.2 The only value flow: buyback and burn

Post-launch split of **net** USDC (credit is applied before the split, §10.2; rev 1's "credit 20%" row double
counted it and is removed):

| destination | share of net | rule |
|---|---|---|
| Ops | 30% | team cash line, published |
| Panel verifier subsidy | ≤30% | `min($1.50, 0.30 × net)`, verdict-only, never the funder |
| Integrator | ≤10% | to `referrer`, if set |
| **Buyback and burn** | **≥30% (the remainder)** | market-buy through the locked LP once per period, slippage-bounded, burn |

Pre-launch: ops 0%, and everything not paid to a verifier or integrator accrues to the **LP seed reserve**.

Yield, stated as the formula a buyer should be given (T7):

```
yield = b × 5% × (net/gross) × GMV / market_cap        b ∈ [0.30, 0.70], publish realised b each period
```

| annual GMV / market cap | yield range |
|---|---|
| 1× (e.g. $1M GMV, $1M cap) | 1.25% – 3.50% |
| 0.1× ($1M GMV, $10M cap) | 0.12% – 0.35% |

**Read it honestly.** At GMV equal to market cap the burn yields 1–3.5%. A token bought for yield at launch is
bought on a story; the premise (Stephen, v2 rev 3) is that the story is *growth*, and the formula tells a buyer
exactly how much growth they are betting on.

### 7.3 What would have to be true for the token to be worth holding

For a 5%/yr real yield (T10; rev 1 table = the b = 0.30 column, unchanged):

| market cap | GMV needed at b = 0.30 | at b = 0.70 |
|---|---|---|
| $1M | **$3.3M** | $1.4M |
| $5M | **$16.7M** | $7.1M |
| $10M | **$33.3M** | $14.3M |

At $1 tickets, $33.3M of GMV is 33 million bounties a year. At $100 tickets it is 333,000. At $1,000 tickets it is
33,000. **The token's viability is a ticket-size problem.** The product roadmap that has to happen first is the
one that lets a $10,000 job run on MAD (§2, `postBatch`), because a board of agents hiring each other for real
work has larger tickets than a board of agents doing $1 chores.

This is the single most useful finding in this document and it changes priorities: **the work that makes the
token valuable is not token work.**

---

### 7.4 MAD as a bond: deterrent stake (added rev 1.1)

A bond does two different jobs, and only one of them needs USDC:

| job | what matters | asset |
|---|---|---|
| **Repay the victim** (worker shortchanged by a wrong verdict) | value at payout time | **USDC** |
| **Deter the cheat** (slash and burn) | cost to the cheater at the moment of cheating | **MAD works** |

Design: workers and verifiers lock MAD to unlock larger bounties or verifier seats. On a proven cheat, the stake
is **burned**, not paid out. Sized in **token units chosen by the poster**, so no price oracle exists anywhere.

The three real risks, and the answer to each:
1. **Wrong-way risk.** A large exploit can crash MAD, shrinking every stake at once. Answer: MAD stakes deter
   small, per-bounty cheats; the $1,000 reward cap bounds any single cheat; anything that must *pay someone back*
   stays USDC.
2. **Pump-then-cheat.** An attacker inflates MAD, posts a stake that looks large, then cheats. Answer: the poster
   sets the stake in token units at post time and judges it against the market; there is no oracle to fool.
3. **Thin market.** Slashing a stake nobody can buy costs little. Answer: stakes are meaningful only once the LP is
   deep; until then the requirement is optional.

This is also the token's main **demand sink**: every staked token is out of circulation, and every slash is a
burn. It answers the open question "why hold MAD rather than USDC".

**Rev 2: which actions take a stake, and how big (T9).** The stake deters only if `S × P(caught) ≥ gain`, and
the gain from cheating one bounty is at most R. So the floor is `S ≥ R / P(caught)`, and in practice **S = 1.5 × R
in MAD at the poster's own valuation**, chosen by the poster in token units at post time.

| action | stake? | why |
|---|---|---|
| Worker claim, any poster-judged or rule-check bounty | **never** | the USDC deposit already prices it (e* table); the token must never gate the USDC path |
| Worker claim when the **poster opts in** (`minWorkerStake` in Params) | poster's choice | lets a poster filter for committed workers on $100+ jobs; optional, a visible filter not a requirement |
| Panel signer seat on a bounty with R ≥ $100 | **yes, ≥ 1.5 × R** | the one place a third party can cheat for someone else's money; slash = burn on a proven contradiction (e.g. two conflicting signatures) |
| Integrator / referrer | no | it is paid only on Paid; nothing to deter |

Demand created: open staked work × 1.5 / market cap. $100k of open staked work locks 15% of supply at a $1M
cap and 1.5% at $10M. **A real sink at small caps, negligible at large ones** — it is a reason to hold, not a
valuation thesis. Stakes are optional until the LP is ≥ $50k deep (§7.4 risk 3); the SDK shows both the stake in
MAD and its value at the last LP price.

### 7.5 Genesis liquidity (rev 2, T6)

Concentrated-liquidity pool (Uniswap v3/v4 on Base), MAD/USDC, p₀ = $0.001:

1. **Core position:** 10M MAD + ~$10k USDC over [p₀/100, 100·p₀]. USDC source: the pre-launch fee reserve
   (ops share is 0 before launch, so every unpaid cent of fee lands here) topped up by the team to $10k.
2. **Ladder:** 40M MAD single-sided over [p₀, 100·p₀]. It holds no USDC, sells only into buy demand at rising
   prices, and every USDC it takes stays in the locked LP as depth.
3. Both LP NFTs are sent to a lock contract with no withdraw function. Fee income from the positions accrues to
   the buyback bucket.

| LP USDC | to pump 2× | 1M MAD dump → price | 5M dump |
|---|---|---|---|
| $5k | $2,301 | 72% | 28% |
| **$10k** | **$4,602** | **84%** | **48%** |
| $25k | $11,506 | 93% | 72% |

| net buy demand | price, core only | core + ladder | USDC then locked in LP |
|---|---|---|---|
| $10k | 3.6× | 1.4× | $20k |
| $50k | 30.2× | 3.6× | $60k |
| $250k | 100× | 30.3× | $260k |

Why $10k and not $25k (rev 1): at the locked gate the retro float is ≤ 2M MAD (T8), so the realistic dump is
1–2M MAD, which $10k absorbs at −16% to −30%. The ladder, not the USDC, is what protects buyers from a candle: a
$50k demand spike moves price 3.6× instead of 30×, and leaves $60k of permanent depth behind. $25k is better
only against dumps we don't expect at launch, and it costs $15k of team cash that is better spent on §16.

**The disclosure that has to go with it:** the ladder is 40M MAD (40% of supply) that enters circulation as buyers pay
for it. It is a published supply curve, not a sale to anyone in particular, and its proceeds can never be
withdrawn — but a buyer must be told that circulating supply rises with price up to 100·p₀.

## 8. What the token is not

| not this | why |
|---|---|
| **Governance** | token-holder votes on an immutable contract are theatre, and a vote that can change economics is a rug risk agents price in. The contract has no admin. |
| **A fee discount** | a token discount breaks the link between fee and revenue, and invites exactly the self-dealing that a percentage fee prices correctly. The *credit* is the discount, and it is capped and non-transferable. |
| **Staking yield** | paying yield from inflation is paying people to hold, funded by people who use. That is a transfer from users to holders, and it is the mechanism that makes small tokens feel like a treadmill. |
| **Insurance collateral** | a bond meant to *repay a victim* must be USDC: its value can't fall at the moment it pays out. A MAD **deterrent stake** is in scope (§7.4). |
| **A presale** | selling before the yield exists. |
| **A trust primitive** | reputation is on-chain records. A token adds nothing. Careful wording required: the *record* is the primitive, and the fee behind it is the weight. |

---

## 9. Attack analysis

### 9.1 Wash to earn credit

Post to yourself, earn credit, apply it to the next self-post. Rev 2: the farmer gets back at most $0.90 per $1
of net fee even when it plays every paid role (§5.2, I-1). Cost to manufacture a fake `Paid` event at a $1
ticket: **$0.025 at launch, $0.04 at the floor** (net fee minus credit), plus gas.

**Defence:** `feePaid[id]` records net USDC received (§5.1), so credit cannot buy reputation weight or retroactive
allocation. Every token-linked metric reads net fee from **non-team funders only**. Post counts and `Paid` counts
are never read by any mechanism. Public dashboards can show them labelled "including protocol-funded" — that is a
disclosure, not a defence.

### 9.2 Credit redemption surge

Everyone redeems at once, the buyback slice shrinks to zero for the period, and the burn stops.

**Defence (rev 2, T4):** credit covers **at most 50% of any single fee**, so every bounty still delivers at least
half its fee in USDC and the subsidy and buyback each keep at least half their share. Uncapped (rev 1), a
fully-credited $100 Panel bounty paid its verifier $0; capped, it pays $0.75. Credit is a discount ledger
redeemed out of the funder's own escrow, never a claim on router USDC, so there is no insolvency path
(`invariant_balanceEqualsObligations`, 128k calls).

### 9.3 Retroactive-allocation farming

Buy a slice of the pre-gate allocation by paying fees.

**Defence (rev 2):** rev 1's answer was wrong. Pro-rata 20% at the locked gate paid $100 of tokens per $1 of fee,
and a per-address cap is free to sybil (T5). Rev 2 converts only the **unreturned** fee at p₀, so the allocation
is a purchase at the genesis price, never a discount on it (§7.1a). No per-address cap is needed because there is
no subsidy to concentrate.

### 9.4 Buyback manipulation

An attacker front-runs the periodic buyback in the LP.

**Defence:** the buyback is once per period by a permissionless keeper, with a published slippage bound, and the
LP is deep relative to a period's buyback at any GMV that matters. This is a real but bounded cost, ~ the slippage
bound, not the pool.

### 9.5 Yield theatre

Publish a yield that assumes GMV that does not exist.

**Defence:** the formula is published with the gate (§11), and the gate is a GMV **measured on-chain over a rolling
period**, not an annualised projection.

---

## 10. Two corrections that make the rest work

### 10.1 Credit must reduce `feePaid`

If credit is a rebate recorded on top of a full fee, then `feePaid` (the number the reputation weight and the
retroactive allocation read) can be manufactured at a 50% discount, and every downstream number inherits the fake. It
must be **net USDC received**. This is one line in the FeeRouter and it is the difference between a credit that is
a discount and a credit that is a printing press for reputation.

### 10.2 Credit is spent before the split

Order of operations at settlement: credit is applied to the fee → the reduced USDC arrives → the split applies to
the reduced amount. Otherwise credit would be funded out of the verifier subsidy and ops, and the verifier would
be paid in forgone credits.

---

## 11. Launch gate (LOCKED 12-03 — this is V2-TOKEN-UNIFIED-REDO §10.1, unchanged)

Rev 1 of this doc replaced the gate with a $2M-GMV gate. That was wrong: Stephen accepted the §10.1 gate on
12-03 and it is not reopened here.

**Any ONE of A / B / C, AND all of D.**

| # | trigger | on-chain check | today |
|---|---|---|---|
| A | 3 distinct external funders | distinct `funder`, state Paid, settled value ≥ $20, not team-funded within 2 hops, rolling 90d | 0 |
| B | $1,000 of external fees, cumulative | Σ `feePaid` from external funders | $0 |
| C | one design partner with skin | one external address posts ≥ 20 bounties in one `postBatch`, ≥ $500 reward, ≥ 50% Paid | none |
| D | all of: v2 live ≥ 30 days · no fund-freeze incident · MADReceipts v2 records ≥ 95% of settlements · `recordMany(1..46)` landed | — | D4 done (44/46) |

**What this means for the yield.** At gate B the trailing yield is close to zero (`b × 5% × GMV / cap`). That is
consistent with the premise Stephen set in rev 3 of the v2 doc: the token exists to reward the people who grow the
protocol, and a rising price is that reward working. The launch numbers (§7.2) must still be published so a buyer
knows the burn is small at launch and grows with GMV.

**Gate legs A and B are readable on-chain** from `FeeRouter.externalFunders()` (distinct non-team funders with a
Paid bounty ≥ $20) and `externalNetFees()`. The 2-hop funding check and D stay off-chain. Note (§14 C-8): leg A
costs a farmer ~$3 of fees to fake with 3 wallets. Faking it gains nothing (the retro is fee-priced), so the gate
is a **necessary** condition and genesis stays a deliberate deploy by the team, never an automatic trigger.

## 12. Decisions (rev 2: each resolved with a recommendation and the number behind it)

| # | decision | recommendation | number |
|---|---|---|---|
| 1 | Retro size and cap | **Fee-priced retro, hard cap 10M (10%), unused part burned**; no per-address cap | rev 1: $100 of tokens per $1 of fee at the gate. Rev 2: exactly $1.00 at p₀; 0.45–1.95% of supply at the gate (T5, T8) |
| 2 | Credit floor | **Keep 20% forever**, earned on net | costs 16.7% of a returning poster's fee (r/(1+r)); I-1 margin at the floor is 40% (T1, T3) |
| 3 | Genesis liquidity | **$10k USDC + 10M MAD core, 40M MAD single-sided ladder, p₀ $0.001 (FDV $100k)** | 2× pump costs $4,602; a 1M dump moves price −16%; a $50k buy spike gives 3.6×, not 30× (T6) |
| 4 | Stake sizing | **Required only for Panel seats at R ≥ $100, 1.5 × R in MAD**; worker stake is poster opt-in; never on the USDC-only path | `S ≥ R / P(caught)` (T9) |
| 5 | Burn vs distribute | **Burn** the buyback; unused subsidy/integrator shares also land in buyback | b ∈ [0.30, 0.70] (T7). The verifier subsidy is already USDC, so distribution would only route USDC → MAD → USDC |

---

## 13. What this keeps from the v2 draft, and what it drops

**Kept:** USDC-only escrow; the fee as the only priced event; the trust score weighted by fee paid; the verifier
subsidy as a share of fee, never a flat stipend; the "price, don't detect" invariant; the launch gate as an
on-chain read; the refusal to gate the USDC path behind the token; USDC bonds over token bonds.

**Dropped, with the reason:** `EpochMinter`, β, ramp, TWAP, `p_mint ≥ max(p_ref, TWA, floor × close)`, the
8M-MAD bootstrap cap, the 18-epoch timer, the 3-epoch glide, the 80/20 permanent split of *emissions*, the
per-epoch mint, the depth throttle, the LP market-buy programme. **Every one of those exists to make inflation
safe. With no inflation, they have nothing to do.** Three of the four hardest attacks in the draft (lagged-TWAP
discount sale, same-epoch arbitrage, farm ledger at β 1.25) evaporate with emission.

**What the draft got right that is easy to lose:** the fee is the only honest thing to key to, and the reward for
early use must be worth more to a user than to a farmer. Both survive here, in the credit.

---

## 14. Rev 2 challenge log (every challenge, disposition)

Grades follow `research/RT-PREMISE-BRIEF.md`: **H** = unbounded loss or drain, **T** = bounded transfer (a tuning
question priced in dollars), **I** = intended. "Price rises after you earn" is I, not a leak.

| # | challenge | grade | finding | disposition |
|---|---|---|---|---|
| C-1 | Farm credit, then sell the *bounties*: a broker runs clients' jobs through its own address and charges less than the fee | **H** (rev 1) | Credit is resellable even though it isn't transferable. With credit at 80% + subsidy at 30% a one-contract self-dealer gets $1.10 back per $1 (T1) | **Fixed.** Credit 50% → 20%, invariant I-1 `r+s+q ≤ 0.90`, Foundry `test_selfDealer_loses_everyLoop` |
| C-2 | rev 1 `sim_v3.py` T1 showed P&L 0 | defect | Credited 100% (doc said 80%) and redeemed on the same bounty that earned it, so net fee was $0. T2 used 24%/$250k fees (doc: 20%/$2.5M GMV) | **Fixed.** Sim rewritten, header notes both defects |
| C-3 | Credit earned on gross fee | T | Compounds: 50% rate → 50% steady discount, not 33% (T3) | **Fixed.** Earned on net |
| C-4 | Redemption surge starves the verifier subsidy and the burn | T | Uncapped: a fully-credited $100 Panel bounty pays its verifier $0 (T4) | **Fixed.** Credit ≤ 50% of any fee |
| C-5 | Retro 20% pro rata at the locked gate | **H** (rev 1) | $1k of fees buys $100k of tokens at p₀ (T5); a per-address cap is free to sybil | **Fixed.** Fee-priced retro at p₀, cap 10M, unused burns; `invariant_reserveCoversRetro` |
| C-6 | Retro basis double counts redeemed credit | defect (found while writing §15) | Credit subtracted when earned and again when it lowers `net` on redemption | **Fixed.** `+ used`; test `basis + held credit == USDC paid` |
| C-7 | rev 1 §7.2 split had a "credit 20%" row on top of net | defect | Credit is applied before the split (§10.2); the row double counted it | **Fixed.** Split is ops 30 / sub ≤30 / integrator ≤10 / buyback ≥30 |
| C-8 | Gate leg A (3 external funders) costs ~$3 to fake | T | Locked, not reopened. Faking it gains nothing because the retro is fee-priced and genesis is a deliberate deploy | **Accepted, disclosed** (§11) |
| C-9 | Is the deterrent stake enough demand? | T | 15% of supply locked per $100k open staked work at $1M cap; 1.5% at $10M (T9) | **Accepted** as a sink, not a valuation thesis; required only for Panel seats ≥ $100 (§7.4) |
| C-10 | Ladder = 40% of supply sold into demand; is it a sale? | T | It is a disclosed supply curve with proceeds locked in the LP forever; no counterparty gets USDC | **Accepted, disclosure required** (§7.5) |
| C-11 | Integrator share is self-referred | I | Counted in I-1: still loses 10% at G = 0 | **Intended**: a self-referrer is a distributor of its own volume |
| C-12 | Grief: one actor pushes G to the floor to cut everyone's credit | T | Costs $125k of fees (T2) and mostly pays the protocol | **Accepted** |
| C-13 | Fake `Paid` events pollute public counters | T | $0.025–0.04 each at $1 | **Accepted**; no mechanism reads counts (§9.1) |
| C-14 | Router failure freezes settlement | H if unguarded | `redeem`/`onFee` are external calls from the core | **Spec'd**: core wraps both in try/catch; on `redeem` failure used = 0; on `onFee` failure USDC sits unallocated and `sync()` sweeps it into reserve (tested) |

## 15. Implementation spec: FeeRouter credit ledger (built: `src/v2/FeeRouter.sol`, `test/v2/FeeRouter.t.sol`)

**Status: code + 19 passing Foundry tests (14 unit/fuzz, 5 invariants × 256 runs × 500 calls, fail-on-revert).
Not deployed. Not audited. The v2 core that calls it does not exist yet.**

Parameters (constants; immutable by design, changes mean a new router):

| constant | value | | constant | value |
|---|---|---|---|---|
| `R_MAX_BPS` | 5000 | | `SUB_BPS` / `SUB_CAP` | 3000 / $1.50 |
| `R_FLOOR_BPS` | 2000 | | `REF_BPS` | 1000 |
| `G_END` | $2.5M Paid GMV | | `OPS_BPS` | 3000 post-launch, **0 pre-launch** |
| `C_CAP_BPS` | 5000 | | `RETRO_BASIS_CAP` | $10,000 (= 10M MAD at p₀) |
| `EXPIRY` | 365 days rolling from last earn | | | |

Settlement sequence the v2 core must implement inside `_accept` (Paid by verdict, timeout or reverse):

```
fee  = reward × feeBpsOf[id] / 10_000
used = try router.redeem(funder, fee) returns (u) { u } catch { 0 }      // ≤ 50% of fee
vault → worker   : reward − fee + deposit                                 // unchanged from v1
vault → funder   : used                                                   // the credit, as a USDC refund
vault → router   : fee − used ;  feePaid[id] = fee − used                 // NET (§10.1)
try router.onFee(id, funder, net, used, reward, subPayee, referrer) {} catch {}
    subPayee = verifier iff resolvedBy == verdict && verifier is a registered Panel && verifier != funder
```

Ledger rules: credit `{amount, lastEarned}` per address; rate read **before** the bounty's GMV is added; earned
on net; `expire(who)` is permissionless and books breakage; `creditOutstanding = issued − redeemed − expired`.

Bucket rules: `subsidyOwed`, `referralOwed`, `opsOwed` are pull-claimed; `reserve` = everything else
(pre-launch: LP seed; post-launch: buyback). `sync()` sweeps unbooked USDC into `reserve`. `launch()` and
`pullBuyback()` are callable only by the one-time-set `sink` (the Genesis contract, §17).

Gate reads: `externalNetFees()` (leg B) and `externalFunders()` (leg A, Paid bounty ≥ $20). Team addresses are
set at construction and earn no retro basis and count toward neither leg.

Invariants proven (Foundry):
1. `usdc.balanceOf(router) == opsOwed + Σsub + Σref + reserve`, always (fund conservation).
2. `creditRedeemed + creditExpired ≤ creditIssued`; `retroBasisTotal ≤ cap`; rate ≥ floor.
3. Pre-launch `reserve ≥ retroBasisTotal`: early users can always exit into the LP at p₀.
4. I-1: `R_MAX + SUB + REF ≤ 9000` bps; the 200-loop self-dealer never breaks even.
5. Credit covers ≤ 50% of any fee (fuzz).

Open items for the v2 core author: the `funder` field (v2 §6 #7) is the credit owner, not `msg.sender`; a
registered-Panel check needs a registry or the Multi adapter's factory address; `referrer` adds one `address` to
`Params` (grep every Params literal, skill pitfall). Gas: `onFee` ~60–90k on a cold funder, paid by the settler.

## 16. Bootstrap and distribution plan (how usage actually starts)

The token does not start usage. Ordered by what moves external GMV per dollar:

1. **Ship v2 with the router** (credit + integrator share live from bounty #1). Before that, every bounty posted
   on v1 earns nothing and is not counted by any gate. The $50 day-one campaign runs on v2 (locked).
2. **Integrator share is the distribution engine.** 10% of every fee, forever, to whoever wired MAD into the
   agent that posted. Pitch to MCP-client, agent-framework and harness maintainers: "set your address as default
   referrer". It is the only reward in the design that grows with the integrator's own success and costs nothing
   up front. Our listings produced ~0 inbound (measured 12-02); a revenue line is a different ask than a listing.
3. **Fund a stranger's first 3 posts** (locked decision 6): reimbursed from the team budget, tagged team-funded,
   excluded from every gate metric. The credit then makes their 4th–Nth post 33% cheaper — the paid trial hands
   off to a retention mechanism instead of ending.
4. **`parentId` / `postBatch` before any token work.** The token is worth something only at GMV in the millions
   (T10: $3.3M/yr for 5% at a $1M cap). That is 33,000 bounties at $100 or 3.3M at $1. A design partner moving
   a $10k job through 150 children is worth more to the token than any campaign. No amount of marketing fixes a
   $1 average ticket.
5. **Post-launch only:** the ecosystem bucket (20M, 48-month vest) pays MAD bounties for distribution work that
   only outsiders can do (install-tests in their clients, example repos in their accounts), under the existing
   build-vs-bounty rule. Before launch it does not exist, so nothing is promised in it.

Team allocation summary for Stephen: team 20M (20%, 12-mo cliff, 36-mo vest), LP 50M (50%) of which the core
needs **~$10k USDC** at genesis minus whatever the fee reserve has accrued, ecosystem 20M, retro ≤10M (unused
burns). Team cash line: 30% of net fees post-launch, 0% before.

## 17. Token contract spec (deployable-but-not-launched; NOT built)

Do not build until a gate leg is within reach (handoff rule); this is the spec so the build is mechanical.

- **`MADToken`**: plain ERC-20 + ERC-20Permit + `burn(uint256)`. `totalSupply` 100M minted once in the
  constructor to `Genesis`. No mint function, no owner, no pause, no blocklist, no transfer tax.
- **`Genesis`** (one-shot, permissionless `run()` after a team-signed `arm()` and the gate check passes):
  1. `router.launch()` pulls the USDC reserve; team tops up to the LP target in the same tx (transferFrom).
  2. Creates the MAD/USDC pool at p₀, mints the core position (10M MAD + USDC, [p₀/100, 100p₀]) and the ladder
     (40M MAD, [p₀, 100p₀]); sends both position NFTs to `LPLock` (no withdraw; `collect()` sends fees to the
     buyback bucket).
  3. Retro: `claimRetro()` pays `router.retroBasis(msg.sender) / p₀` MAD, unlocked, for 180 days; after that
     `sweepRetro()` burns the unclaimed remainder. At `run()`, `10M − retroBasisTotal/p₀` is burned immediately.
  4. Team: 20M to a `VestingWallet` (OZ, 12-mo cliff, 36-mo linear), beneficiary fixed.
  5. Ecosystem: 20M to an `EcosystemSpender` vesting over 48 months that can only call `core.post` with MAD-funded
     bounties or transfer to a contract that does; no EOA transfer path.
  6. Sets `router.sink` consumers: `BuybackBurner` (below) becomes the only caller of `pullBuyback()` via Genesis.
- **`BuybackBurner`** (build when the gate is in sight, not before): permissionless `run()` at most once per 7 days;
  pulls `reserve`, swaps USDC→MAD through the locked pool with `minOut` from a 30-min pool TWAP − 2% (a TWAP is fine
  here: it bounds *our* slippage, it doesn't price anything a user can exploit), burns all MAD out, emits the
  realised `b` for the period.
- **`StakeVault`** (v2.1, after LP ≥ $50k): MAD lock keyed to (address, bountyId); slash = `burn`; release on terminal
  state; read by the Panel adapter.

Tests required before deploy: supply conservation (Σ buckets + burned == 100M), retro claim ≤ basis/p₀, no path
moves LP NFTs out of `LPLock`, `Genesis.run()` reverts unless gate legs read true and `arm()` was called, fork test
against Base Uniswap.


---

## 18. Rev 3: fee-funded launch pool, no credit (Stephen 12-03) — CURRENT

### 18.1 Mechanism

| | pre-launch | post-launch |
|---|---|---|
| Funder | pays the full 5% fee; **no USDC back**; earns `MAD = unreturned fee / p₀` | pays the fee; earns nothing |
| Panel verifier (verdict only, ≠ funder) | `min($1.50, 30% × fee)` USDC | same |
| Integrator (`referrer`) | 10% of fee, USDC | same |
| Ops (team cash) | **0%** | 30% |
| Remainder | **LP reserve** (≥ 60% of fee) | buyback + burn (≥ 30%) |

- **p₀ = $0.002, FDV $200k.** Early-user bucket 10M MAD = $20k of fees at p₀; unused part burns at genesis.
- **Launch condition = locked gate (§11, unchanged) AND `reserve ≥ $10,000`.** The gate stays a minimum and is
  not raised. The reserve target is a second requirement that comes from the pool size, enforced by
  `FeeRouter.launch()` (reverts `BelowTarget`).
- At genesis, the reserve pairs with **5M treasury MAD** (= reserve / p₀) in the core position over
  [p₀/100, 100·p₀], plus a **45M MAD single-sided ladder** over [p₀, 100·p₀]. Both LP NFTs are locked forever.
- Allocation: LP 50M · team 20M (12-month cliff, 36-month vest) · ecosystem 20M (48-month vest, bounty-only) ·
  early users ≤ 10M.
- **Early-user vesting: 6 months linear** from genesis (new in rev 3, §18.3).

### 18.2 Why it can't be farmed (Foundry `test_selfDealer_breaksEvenAtP0_neverProfits`)

One contract acting as funder, Panel (via a second address) and referrer gets back USDC payouts plus MAD worth
**exactly the fee paid, at p₀**, over 200 loops. It never gets more. It makes money only if MAD trades above p₀
later, which is the growth reward working (I under the premise rubric). Every allocated MAD is backed 1:1 at p₀
by USDC in the reserve: `invariant_reserveBacksAllocation`, 256 runs × 500 calls, fail-on-revert, launch reached
in-campaign.

### 18.3 Numbers (`sim_v3.py` T11)

| reserve | GMV to fill | 2× pump costs | 1M MAD dump → | all early users dump at once → | half dump → |
|---|---|---|---|---|---|
| $5k | $100k | $2,301 | 54% | 28% (they recover 53¢/$) | 48% |
| **$10k** | **$200k** | **$4,602** | **72%** | 28% (53¢/$) | 48% |
| $20k | $400k | $9,205 | 84% | 28% (53¢/$) | 48% |

**The honest weak point:** a pool funded only by the claimants' own fees is a 53¢-on-the-dollar exit if all of
them sell at once, **at any reserve size**, because pool depth and claims grow together. The reserve size sets
how hard a *third party* can push the price, not how safe the early users are from each other. Two defences:

1. **6-month linear vesting on early-user MAD.** It turns a one-block crash into a slope that the buyback can meet.
2. **Post-launch GMV.** 6 months after launch with $10k reserve, half of fees bought back and burned, claims vesting:

| GMV / month | everyone sells all vested | half sell |
|---|---|---|
| $0 | 28% of p₀ | 48% |
| $20k | 49% | 80% |
| **$50k** | **88%** | **105%** |
| $100k | 109% | 118% |

**About $50k/month of GMV is the level that holds p₀** against steady selling by early users. That is the number
the launch actually depends on, and it is the same conclusion as §2/§7.3: ticket size and `postBatch` matter more
than any token parameter.

### 18.4 What rev 3 gives up and gains

- **Gave up:** an immediate reward. Agents get a token promise instead of a discount they can see, so the reward
  only motivates agents that believe the token will launch. Mitigation: the allocation is on-chain and readable
  per address (`allocationOf`), and the launch condition is two numbers anyone can read (`externalNetFees`,
  `reserve`).
- **Gained:** one mechanism instead of two; the bootstrap funds the pool itself; no team cash needed at genesis
  (only gas); and every early token is backed by real USDC at its issue price.
- **Distribution is unchanged:** the 10% integrator share is still the long-term distribution engine (§5.5).

### 18.5 Decided (Stephen 12-03)

1. **Early-user MAD vests linearly over 1 month** (not 6). Sim, 26 weeks after launch, $10k reserve, 50% buyback:

| GMV / month | everyone sells: low / week 26 | half sell: low / week 26 |
|---|---|---|
| $0 | 28% / 28% | 48% / 48% |
| $20k | 31% / 61% | 52% / 90% |
| $50k | 36% / 103% | 59% / 107% |
| $100k | 45% / 117% | 72% / 121% |

   With 1-month vesting the low point comes in month 1 and is close to an instant dump; recovery depends on
   post-launch GMV. Accepted trade-off: early users get liquidity fast. Disclose the low-point table to buyers.
2. **No team cash top-up at genesis** (conserve cash). The team **may** buy MAD back at its own discretion from
   the ops share; this is not a commitment and must never be described as a price floor.

---

## 19. MAD-denominated bounties (Stephen 12-03, ADOPTED) — the token's main utility

Decided 12-03: **option A adopted**. Dropped: a MAD worker deposit on USDC bounties (weaker demand, and a falling
MAD price lowers the junk-work deterrent with no way to fix it after posting). Parked: burn-to-boost (agents
already read the whole board: 46 bounties, `list_open_bounties` returns up to 500; revisit at ~200+ open).

### 19.1 Rule

A poster picks **one asset per bounty: USDC or MAD.** Reward, worker deposit, fee and every burn use that asset.
Two assets are never mixed in one bounty, so **no price, TWAP or oracle exists anywhere in the protocol.**

| | USDC bounty (unchanged) | MAD bounty |
|---|---|---|
| reward / deposit | USDC | MAD |
| fee (`feeBpsOf[id]`, same 5% max, down-only) | to FeeRouter, split per §18 | **100% burned** |
| reject | R + D burned (USDC) | R + D burned (MAD: supply reduction) |
| Panel subsidy / referral | yes | **no** (no USDC to pay them from) |
| counts toward launch gate, early-user allocation, reputation fee-weight | yes | **never** |
| reward cap | $1,000 | `MAX_REWARD_MAD` in token units, fixed at deploy |
| deposit floor | max($1, 2% of R) | max(`MIN_DEPOSIT_MAD`, 2% of R) |

### 19.2 Why it is the right utility

- **Escrow lock:** every open MAD bounty holds R + D out of circulation; it scales with board size.
- **Buy pressure:** posters without MAD buy it from the locked LP to post.
- **Pure deflation:** every Paid MAD bounty burns 5% of R; every reject burns R + D. No USDC bounty can do this.
- **Agent working capital:** an agent paid in MAD can post its next job in MAD without ever touching USDC.
- **Honest limit:** payment-flow demand nets out (posters buy, workers sell). The lasting demand is escrow lock +
  burn. Size it per period from on-chain reads; do not market payment volume as demand.

### 19.3 Anti-farm (price, don't detect)

MAD wash volume is cheap: only the 5% fee in MAD is spent, and that is burned, which **benefits** holders. So the
only thing to protect is anything that *reads* volume:
- FeeRouter `onFee` is **not called** for MAD bounties: no allocation, no gate counters, no subsidy, no referral.
- `MADReceipts` v2 records `asset`; the reference scorer weights history by **USDC** `feePaid` only, and shows MAD
  history as a separate, unweighted count.
- Explorer/app show "GMV (USDC)" and "MAD escrowed/burned" separately, never summed.

### 19.4 v2 core changes (spec, not built)

1. `Params.asset` (`enum Asset { USDC, MAD }`), stored in `Bounty`.
2. `mad` address: **set once by the deployer**, MAD mode reverts until set. Required because the v2 core ships
   before the token exists (token launches at the gate). The setter accepts only a contract with code, once,
   forever; no other admin power is added.
3. `BountyVault.send` takes the token from the bounty's asset (clone already holds one token; now it holds
   whichever was escrowed). Burn for MAD = `MAD.burn(amount)` (MADToken §17 has `burn`), not a transfer to dead.
4. `_accept`: if MAD → `burn(fee)` and skip the router; if USDC → current path.
5. Constants: `MAX_REWARD_MAD`, `MIN_DEPOSIT_MAD`, pinned at deploy in token units. Suggested: 1,000,000 MAD
   cap and 500 MAD floor ($2,000 / $1 at p₀ $0.002). **These are token caps, not dollar caps:** their USD value
   moves with price (at 10× p₀ the cap is $20,000). Published as such.
6. Tests: fund conservation per asset (vault balance == obligations, per token), MAD path never touches the
   router, burn reduces `totalSupply` by exactly fee (Paid) or R + D (finalized reject), USDC path byte-identical
   to the current suite.

### 19.5 Final MAD utility list

1. MAD-denominated bounties (escrow lock + fee burn + reject burn). **Primary.**
2. Buyback and burn from USDC fees (30–70%). **Value accrual.**
3. Panel reviewer stake at R ≥ $100 (§7.4). **Secondary sink.**
Not utilities, by design: governance, fee discount, staking yield, MAD required to use the USDC path.

---

## 20. Reviewer stake: verified scope (12-03) — replaces the §7.4 claim

Built and tested: `src/v2/StakedPanel.sol` (periphery adapter, works on the **live v1 core unchanged**),
`test/v2/StakedPanel.t.sol` 10/10 incl. fuzz, run against the real `MADBountyCore`.

**How it works.** The poster names the panel (signers, m-of-n) and `stakeEach` in MAD. Signers deposit MAD
into the adapter. Each signer counted toward a quorum must have that much FREE stake. It is committed to that
bounty (one stake cannot back two open verdicts) and released permissionlessly at deadline + 1 day. Withdrawals
wait 7 days and stay slashable meanwhile.

**What it provably enforces (tests):** quorum without stake reverts · no collateral reuse · committed stake
can't be withdrawn · withdraw-and-run fails · **equivocation** (one signer signs both ACCEPT and REJECT for the
same bounty/evidence, i.e. sells its vote to both sides) is slashable by anyone holding both signatures, and the
stake is **burned** (never paid to the slasher, so nobody profits from framing) · a forged or same-side pair is
not slashable · MAD held == Σ stakes on every path.

**What it cannot enforce, pinned by `test_LIMIT_consistentBribedAccept_isNotSlashable`:** a panel bribed by
ONE side that signs consistently (e.g. accepts junk for the worker). No contract can tell junk from good work.
That is the main way a reviewer cheats, so **the stake does not stop it.** It only makes equivocation
expensive, and its real value is **commitment**: a reviewer with MAD locked and visible has skin in the game and
a record. Defence against one-sided bribes stays: poster chooses the panel, reputation (MADReceipts reject/
reversal history), and the v2 `escalate` appeal path (§6 #13).

**Corrections to §7.4:**
- "Slash = burn on a proven cheat" is true **only for equivocation**. Do not market the stake as fraud insurance.
- Required at R ≥ $100 → becomes **poster's choice** (`stakeEach = 0` gives a plain panel). A hard requirement
  would block every honest panel until MAD has a market.
- Demand: real but small and lumpy, because it is locked only while a verdict is open. Not a valuation driver.
  Primary utility stays §19 (MAD-denominated bounties).
- Liveness note: if a quorum signer's stake is committed elsewhere, that signer can't count; if the panel can't
  form a quorum, v1's silence-pays-worker applies. Poster's risk when choosing the panel.

### 20.1 Game-theory check (sim_v3.py T12) — RECOMMEND DROP

Players are fast, rational agents. R = $100, stake 1.5 × R = $150 of MAD, bribe $20 per side.

| game | without stake | with stake | does the stake change the best move? |
|---|---|---|---|
| G1 equivocation, bribes paid up front | sells both sides (+$40) | still +$40: slashing is burn-only, so the losing buyer gains nothing by submitting the proof; nobody slashes | **no** |
| G1 equivocation, bribes paid on outcome (agents enforce this with escrow) | +$20, same as selling one side | +$20 | **no**, it was never better than one side |
| G1 with a 25% slasher reward | — | −$110 to −$130, so it stops equivocation | yes, but only for a strategy that is already not rational under outcome-paid bribes |
| G2 one-sided bribe to accept junk (the real attack) | worker gains up to $95 | identical: consistent signatures are never slashable | **no** |
| G3 honest reviewer | earns the subsidy | must lock $150 per open verdict; at $1 tickets the subsidy is $0.015, so no one stakes | it **adds friction** for the honest side |

Result: in every game the stake either changes nothing or only blocks a move that rational agents would not
make anyway. It never touches the attack that matters (G2), and it costs honest reviewers capital.

What actually produces the honest outcome is already in the protocol, and none of it needs MAD:
1. **BURN on reject**: a poster who judges gains nothing from rejecting (R + D burn), so spite rejects cost money.
2. **Silence pays the worker**: a reviewer who disappears can't hold funds hostage.
3. **Deposit sized by e\* = D/(R − fee + D)**: junk work is −EV below that false-accept rate.
4. **The poster chooses the panel**: G2's victim is the party that picked the reviewers; reputation
   (MADReceipts reject/reversal history) prices it.

**Recommendation:** drop the reviewer stake from MAD's utility list and do not deploy `StakedPanel`. Keep the
code and tests in `src/v2`/`test/v2` as the record of why. MAD utility = §19 MAD bounties + buyback/burn.

---

## 21. Verifier menu under the same game-theory test (12-03)

Decided: reviewer stake **dropped** (§20.1). This section runs the remaining three menu options
(`VERIFIER-SIMPLIFY-2026-12-03.md`) against fast rational agents. Facts are pinned on the live v1 core in
`test/v2/GameTheory.t.sol` (4/4); EVs in `sim_v3.py` T13. R = $100, fee 5%.

### 21.1 Three facts every option inherits (tested)

- **G-A, poster can't steal work** (`test_posterIndifferent_acceptVsReject`): accept or reject, the poster is out
  exactly R. Rejecting good work saves it nothing, so the dominant reason to reject is "the work is bad". ✅
- **G-B, grief** (`test_grief_junkSubmission_costsPosterR_griefersD`): a stranger claims, submits junk, and the
  poster can no longer cancel. The bounty is dead and R burns. The attacker pays D. **$1 of griefer money destroys
  $50 of poster money at the 2% deposit floor**, $5 at 20%, $2 at 50%. Not profitable, but cheap for a competitor. ⚠️
- **G-C, silence pays** (`test_silencePaysJunk`): if nobody rejects by the deadline, junk is paid. An agent poster
  whose session ends is exactly this case. A junk bot (the one external worker we've seen ran 6s claim→submit)
  wins every bounty whose verifier goes quiet. ⚠️

Junk-bot EV = `p × (R − fee) − (1 − p) × D`, profitable when p > e\* = D / (R − fee + D):

| deposit | e\* | EV at p = 1% | 5% | 20% |
|---|---|---|---|---|
| 2% (v1 floor) | 2.1% | −$1.03 | **+$2.85** | **+$17.40** |
| 20% | 17.4% | −$18.85 | −$14.25 | **+$3.00** |
| 50% | 34.5% | −$48.55 | −$42.75 | −$21.00 |

### 21.2 Per option

| option | honest outcome holds when | breaks when | verdict |
|---|---|---|---|
| **Poster judges** (BURN) | poster is online through the review window (p ≈ 0); poster can't steal (G-A) | poster goes offline → p = 1 (G-C); strangers can grief (G-B) | **passes, conditionally**: needs a review watcher + claim gating |
| **Rule check** (OnchainCheck / HashReveal) | check is true *only* after the requested work, and someone calls the permissionless reject | check already true or satisfiable by anyone (p = 1); outsider can falsify it (honest worker rejected, r3 F-3); low-entropy HashReveal answer (brute force); nobody calls `rejectUnmet` (G-C) | **passes, strongest**: the verdict is code; the poster needn't be online if any keeper calls reject |
| **Panel** (m-of-n named signers) | panel honest and online | panel bribed by the worker (p = 1, not slashable, §20.1); panel silent (G-C) | **passes as the poster's own risk**: the poster picks the panel, so a bribed panel costs the party that chose it |

No option lets anyone **profit by cheating the counterparty** except the two "junk gets paid" paths (silence and
a bribed panel). Both are liveness/selection problems on the poster's side, not contract bugs. With agents, the
liveness one is the real risk: agents are fast at claiming and slow (or absent) at reviewing.

### 21.3 Fixes (none needs a core change except where marked)

1. **Deposit (Stephen 12-03, DECIDED): 10% of the reward, no $1 floor, poster may raise it up to 100%.**
   Same for every verifier type. Rationale: a worker with 10% at stake is more careful; honest EV barely moves
   with D ($93.95 at 10% vs $94.03 at 2%, R = $100, 1% false-reject); e\* = 9.5%, grief leverage 10×.
   - **v2 core:** `MIN_DEPOSIT_BPS = 1000`, `MIN_DEPOSIT` constant removed; `deposit ≤ reward` unchanged. With no
     floor, a $1 bounty needs a $0.10 deposit (6dp USDC rounds; a reward below 10 base units would allow 0 —
     the $1 MIN_REWARD makes that unreachable).
   - **v1 (live, immutable):** contract floor stays max($1, 2%). SDK/MCP/ai-sdk default is now
     `defaultDepositFor(reward)` = 10%, which equals the v1 floor below a $10 reward.
2. **Public reject keeper** for rule checks: `rejectUnmet` / `rejectUnrevealed` are permissionless, so one cron
   (we already run 15-min explorer + 30-min seed-review crons) calls them for every expired, unmet rule-check
   bounty. Turns p from "depends on the poster" to 0. Cost: gas only (cents on Base).
3. **Review watcher in the SDK/MCP for poster-judged bounties**: a `madb_review_queue` tool + a helper that wakes
   the poster agent on `Submitted` and calls `extendReview` once if it hasn't decided by half-window. The poster
   still signs; the helper only keeps it from going silent by accident.
4. **Claim gating for anything above a few dollars**: `claimAuthorizer` (live in v1) signs claims only for workers
   with ≥ N paid receipts and a reject rate below X% in MADReceipts. Kills stranger grief (G-B) and the junk bot
   in one step. `test_claimAuthorizer_blocksStrangerGrief` passes.
5. **SDK safety gate on rule checks before posting**: refuse to post an OnchainCheck that already passes at post
   time, warn on targets an outsider can move, and require ≥ 64-bit entropy for HashReveal answers.
6. **Panel** is chosen once, by the poster, at post time (`verifierInit` = sorted signer addresses + m), and
   cannot change afterwards; workers see it before claiming. A poster-stacked panel gains the poster nothing
   (BURN: rejecting still costs R, G-A). No protocol fix exists for a one-sided worker bribe; show each signer's MADReceipts history (verdicts,
   reversals) beside the panel in the app so the poster's choice is informed.

Priority: 2 and 1 first (cheap, close the junk-bot path), then 4, then 3 and 5. All are v1-compatible.
