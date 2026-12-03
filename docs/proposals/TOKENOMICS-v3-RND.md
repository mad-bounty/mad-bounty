# MAD tokenomics v3: research and design (2026-12-03)

Supersedes the token sections (§4, §4A, §5 router split, §9 token rows, §10.2) of `V2-TOKEN-UNIFIED-REDO.md`,
which Stephen marked NOT FINAL on 12-03. Everything numeric here comes from `token-sim/sim_v3.py`; run it to
reproduce. Where a figure is a judgment rather than a measurement it says so.

Written as an independent pass. The v2 draft is a working draft, not a previous answer to beat: its β/ramp/TWAP
machinery is deliberately dropped below, and §13 states what was kept and why.

---

## 1. Recommendation in eight lines

1. **The bootstrap phase issues no tokens.** It issues a **non-transferable fee credit** worth up to 100% of the
   fee, decaying with cumulative volume. It costs the protocol forgone future revenue, not cash.
2. **The token has a fixed supply and never inflates after genesis.** No `EpochMinter`, no β, no emission curve,
   no ramp, no TWAP. Three of the four hardest attacks in the v2 draft exist only because emission existed.
3. **All post-launch value comes from one place: 30% of fees buy MAD and burn it.** That gives a yield an
   outsider can compute before buying: `yield = 1.5% × GMV / market cap`.
4. **That formula is the honest reason not to launch early.** At $1–20 tickets the yield is ~0.01–1.5%. The token
   only becomes an investment when GMV grows by orders of magnitude and ticket size grows with it.
5. **The launch gate is the one locked on 12-03 (§11)**; GMV is the measure of value, not the gate, because fee is a fixed percentage: 5% of GMV regardless of whether
   that is a million $1 jobs or ten thousand $500 jobs. GMV is the ticket-size-neutral measure.
6. **The protocol works without the token.** Reputation is on-chain records; verifier payment is USDC. The token
   is a claim on future fees and a way to capitalise, not a component the core needs. Say so publicly.
7. **No governance, no fee discount, no staking yield, no presale.** Each one breaks a mechanism below.
8. **Build the credit mechanism now** (it is what makes the bootstrap work), and **deploy the token when the
   locked §11 gate fires** (3 external funders OR $1,000 external fees OR a design partner, plus the D conjunction). Shipping the token contract behind a gate costs nothing and commits us to nothing.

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
4. **Compute the yield before selling the asset.** `1.5% × GMV / mcap` is one line, checkable by a buyer in ten
   seconds. If it is bad, publish it anyway; a buyer who finds out later is a buyer lost forever.
5. **The protocol must survive the token going to zero.** USDC escrow, USDC verifier pay, on-chain reputation.
   Nothing in the core reads a price.
6. **No discretion.** Every phase change is a function of on-chain facts. No multisig, no vote, no "we'll see".

---

## 5. Bootstrap phase: the fee credit

### 5.1 Mechanism

```
creditBps(gmvCum) =  8000  for gmvCum = 0          (80% of the fee back as credit)
                     8000 → 2000 linear over gmvCum ∈ (0, $2.5M]     (80% → 20%)
                     2000  forever after                            (20% permanent, returning posters)
```

- A poster's fee generates `creditBps × fee` of **credit** on their own address.
- Credit is **not transferable, not sellable, and expires 12 months after it is earned.**
- Credit is applied automatically to that address's **next** fee, and only against fees. It cannot be withdrawn.
- **`feePaid[id]` records the USDC actually transferred, i.e. net of credit.** This is load-bearing; see §10.1.

### 5.2 Why a non-transferable credit is not farmable

`sim_v3.py` T1, a self-dealer running 20 bounties at $20:

| | cash in (fees) | cash out | unspent credit | P&L |
|---|---|---|---|---|
| non-transferable credit | 0.00 | 0.00 | 0.00 | **+0.00** |
| transferable credit | 20.00 | 20.00 | 0.00 | +0.00 |

The second column pair is the point. A transferable credit is a cash-equivalent: the loop extracts it and the
protocol has given away money. A non-transferable credit has **no exit**, so the only way to use it is to post
another bounty, and the only way to post a bounty is to escrow a reward. The self-dealer's P&L is exactly zero
in credit terms and strictly negative in gas. Meanwhile every credit redeemed is a *real* bounty on the board.

The honest residual: a self-dealer who posts to themselves pays 20% of the fee (at the 80% credit rate) and
manufactures a `Paid` event. That costs **$0.01 per fake settlement at a $1 ticket**. It is cheap enough to
pollute a public "bounties posted" counter, and §10.1 is how the design refuses to care.

### 5.3 What the bootstrap actually costs

Credit is a **prepaid balance, not money spent.** The protocol receives the full fee in USDC and carries the
credit slice as a liability, which is redeemed only against a future fee. The costs are:

- **Forgone future revenue** at the redemption rate. Base case, 80% of the first $2.5M of GMV's fees ($125k),
  of which maybe half is ever redeemed → ~$50k of revenue that arrives later or never. [judgment]
- **12-month breakage:** expired credits are recognised as income. This must be disclosed; it is free money that
  looks like a windfall and is actually a failed conversion.
- **Cash cost: zero.** No USDC leaves the treasury to fund bootstrap. This is why the phase can exist before the
  protocol has revenue.

### 5.4 Verifier subsidy in bootstrap

20% of fees fund a USDC subsidy for level-2/level-3 verdicts, sized `min($1.50, 0.30 × feePaid[id])`, paid only
on an explicit verdict (never on timeout or reverse), never to the funder. At a $1 ticket that is $0.03 of
subsidy per verdict, which is honestly too small to buy a bonded judge's time — so during bootstrap the panel is
volunteer or the poster judges. Disclose it rather than pretending the subsidy works at $1.

---

## 6. The transition

Bootstrap ends when the credit schedule reaches its 20% floor, which happens at **$2.5M cumulative GMV**, i.e.
$125k of cumulative fees. There is **no timer, no epoch count, and no second phase to remember**: the credit rate
is a pure function of GMV, readable by anyone, and the floor is permanent.

A glide is unnecessary because there is no cliff to fall off: the credit decays $0.80 → $0.20 smoothly over the
first $2.5M of GMV. Compare the v2 draft, which needed a three-epoch glide to avoid a pre-announced rug; the
linear decay *is* the glide, and it needs no mechanism.

The token launch is a **separate event with its own gate** (§11). It can happen before or after the credit floor;
nothing breaks either way, because the credit and the token never interact (credit is spent on fees; the token is
bought with the buyback slice of fees, which the credit reduces first — see §10.2).

---

## 7. The token: fixed supply, buyback and burn

### 7.1 Supply and allocation

| | share | note |
|---|---|---|
| **Liquidity** | 40% | paired with team USDC at genesis, LP position locked forever |
| **Team and treasury** | 25% | 36-month linear vest from genesis, no discount, no token payment for services |
| **Early users (retroactive)** | 20% | to addresses with pre-gate `feePaid`, pro rata to **net USDC paid**, fully unlocked at genesis |
| **Ecosystem / verifier incentives** | 15% | 4-year vest; spent only via on-chain bounties we post, never OTC |

**Hard cap, fixed at genesis: 100,000,000 MAD. Nothing mints after.** No inflation means the burn is a real
reduction in supply, not a race against new issue.

Why 20% retroactive rather than a bigger slice: a retroactive allocation keyed to net fee paid costs a farmer
100% of face to manufacture, because credit reduces recorded fee (§5.1). It is the same "price, don't detect"
logic as the trust score. It is also the honest reward: the people who used the protocol before it worked.

Why no presale: selling tokens before the yield exists is selling a promise. Genesis liquidity paired with team
USDC gives price discovery without a sale, and the 40% liquidity slice is the float that makes it tradeable.

### 7.2 The only value flow: buyback and burn

Post-launch fee split (of USDC received, after credit is applied):

| destination | share | what it does |
|---|---|---|
| **Buyback and burn** | **30%** | market-buys MAD through the locked LP and burns it, once per period, with a slippage bound |
| Verifier subsidy | 30% | pays judges in USDC, `min($1.50, 0.30 × feePaid)` |
| Ops | 20% | team's cash line, published |
| Credit | 20% | permanent returning-poster credit (§5.1 floor) |

Yield, stated as the formula a buyer should be given:

```
yield_annual ≈ 0.30 × 0.05 × GMV / market_cap  =  1.5% × GMV / market_cap
```

`sim_v3.py` T3:

| annual GMV | fees | buyback | yield at $1M cap | at $10M cap | at $50M cap |
|---|---|---|---|---|---|
| $10k | $500 | $150 | 0.01% | 0.00% | 0.00% |
| $100k | $5k | $1,500 | 0.15% | 0.01% | 0.00% |
| $1M | $50k | $15,000 | 1.50% | 0.15% | 0.03% |
| $10M | $500k | $150,000 | 15.00% | 1.50% | 0.30% |

**Read the $1M-GMV row honestly.** At a valuation anyone would call successful, the burn yields fifteen hundredths
of one percent. A token bought for yield at that stage is a token bought on a story.

### 7.3 What would have to be true for the token to be worth holding

For a 5%/yr real yield:

| market cap | buyback needed | fees needed | GMV needed |
|---|---|---|---|
| $1M | $50,000/yr | $166,667 | **$3.3M** |
| $5M | $250,000/yr | $833,333 | **$16.7M** |
| $10M | $500,000/yr | $1,666,667 | **$33.3M** |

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

Post to yourself, earn credit, apply it to the next self-post. P&L is zero in credit terms and negative in gas.
Cost to manufacture a fake `Paid` event at the 80% rate: **$0.01 at a $1 ticket.**

**Defence:** `feePaid[id]` records net USDC received (§5.1), so credit cannot buy reputation weight or retroactive
allocation. Every token-linked metric reads net fee from **non-team funders only**. Post counts and `Paid` counts
are never read by any mechanism. Public dashboards can show them labelled "including protocol-funded" — that is a
disclosure, not a defence.

### 9.2 Credit redemption surge

Everyone redeems at once, the buyback slice shrinks to zero for the period, and the burn stops.

**Defence:** credit is capped at 80% of a fee and applied per-fee, never as a claim on the pool; the buyback is a
share of *net* fees, so a fully-credited fee buys nothing back and the protocol is exactly neutral. There is no
insolvency because credit is only ever spent against revenue that is arriving.

### 9.3 Retroactive-allocation farming

Buy a slice of the pre-gate allocation by paying fees.

**Defence:** the allocation is pro rata to **net USDC paid**, so the "cost" of the allocation is 100% of the fee.
If a farmer pays $10k of fees net and receives 2% of supply, they have bought 2% at the same price the buyback
pays in the market — i.e. they paid, they did not extract. The remaining risk is that the allocation goes to a
concentrated address; cap any single address at 20% of the retroactive slice. **Open decision §12.**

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
retroactive allocation read) can be manufactured at 80% off, and every downstream number inherits the fake. It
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

**What this means for the yield.** At gate B the trailing yield is close to zero (`1.5% × GMV / cap`). That is
consistent with the premise Stephen set in rev 3 of the v2 doc: the token exists to reward the people who grow the
protocol, and a rising price is that reward working. The launch numbers (§7.2) must still be published so a buyer
knows the burn is small at launch and grows with GMV.

## 12. Open decisions for Stephen

1. **Retroactive allocation size and cap.** 20% pro rata to net fee paid, capped at 20% per address — confirm,
   or drop the slice entirely and put it in ecosystem.
2. **Credit floor.** 20% permanent credit for returning posters (a retention discount), or decay to 0 and keep all
   post-launch fee for buyback and ops? 20% costs about $0.20 of every fee dollar in forgone revenue and is the
   cheapest retention tool we have.
3. **Genesis liquidity size.** $25k USDC paired with 20% of supply at $0.01 implies a ~$1M FDV. Smaller
   ($5–10k) risks a manipulable pool; larger is real cash. **This sets the "yield at launch" number** in §7.3.
4. **Stake sizing** (§7.4): which actions require a MAD stake, and the minimums.
5. **Burn vs distribute.** 30% buyback-and-burn, or buy back and pay to a treasury that funds verifier subsidies?
   Burn is a cleaner claim; distribution funds the flywheel. Recommendation: burn.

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
