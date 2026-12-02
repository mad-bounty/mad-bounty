# RT3 — Red team: fork resistance and the agent-user thesis

Target: `docs/proposals/V2-TOKEN-UNIFIED-REDO.md` §7 (fork resistance), §4.7 (token utility), §6.4 (canonicality).
Viewpoint: a capable, cost-optimising AI agent that can fork the contracts in minutes.
Status: red-team finding. Written 2026-12-02. `docs/proposals/archive-2026-12-02/` was not read.

| turn | work | model |
|---|---|---|
| RT3 subagent | read the doc, R1, VERDICT, competitors, llms.txt, MADReceipts, MADAttest; ran live chain reads and 4 Foundry tests on a Base mainnet fork; cost model | claude-opus-5.5 (0G router, `0g-anthropic`) |

Artifacts (new in this work):
- `test/redo/rt3/Rt3ForkCopy.t.sol`, `test/redo/rt3/Rt3KitCost.t.sol`. 4/4 pass on a fork of Base mainnet. Output is in `test/redo/rt3/output.txt`.
- `docs/proposals/token-sim/rt3_effective_cost.py`. It is deterministic. Inputs are marked **M** (measured) or **A** (assumed); change the A inputs and rerun.

---

## 0. Bottom line

1. **For a cost-optimising agent, nothing in the proposal makes canonical cheaper than a 0% fork, and one rule guarantees it never will be.** The §4.5 anti-farm theorem needs *rebate < fee*. That same inequality means a fork that deletes the fee always beats canonical on price. The theorem and the §7 moat contradict each other. Fee-funded benefits per bounty can only shrink the gap, never close it.
2. **Code, adapters and reputation *display* cost a fork about 13 cents in total.** Measured: the full kit is 7.71M gas (about $0.08), and importing all canonical reputation is 4.77M gas (about $0.05). Canonical `MADReceipts` has recorded **0 of 46** bounties, so the fork's copy of canonical reputation is *more complete than canonical's own*.
3. **Two things a fork cannot copy, and canonical can sell:**
   - (a) **reputation whose fake-cost is the fee.** A 0% fork's receipts cost gas only to fake.
   - (b) **pooled USDC capital that pays only canonical outcomes** (guarantee pool, verifier stipends funded across all canonical volume).

   Everything else is copyable, rented from neutral third parties (UMA, TEE signers), or multi-homes for free.
4. **§6.4 canonicality is broken as specified.** `PROTOCOL_ID` and `parent()` are constants a fork can hard-code to identical values. Only the *address* is canonical, and only off-chain anchors (ENS, DNS, registry namespace) can prove which address that is.
5. **v2 spec bug (P0).** If `treasury` becomes an immutable `FeeRouter` with no path to call `lowerFee`, the canonical fee is stuck at 5% forever. That removes the only price lever canonical has against forks.

---

## 1. Ground truth (measured 2026-12-02, Base block ≈65.12M)

| fact | value | source |
|---|---|---|
| posters / workers / verifiers ever | 1 / 2 / 5, **all team-operated** | `site/explorer/data.json` |
| bounty sizes ever posted | **every one is $1** | data.json `reward` = 1e6 for all 46 |
| lifetime fees | $1.80 | data.json, treasury balance |
| `MADReceipts.recorded(id)` for ids 1..46 | **false for all 46** | `cast call` ×46 |
| `MADReceipts.agentStats(team poster)` | all zeros | `cast call` |
| `MADAttest.stats(team worker)` | all zeros | `cast call` |
| UMA OOv3 on Base `getMinimumBond(USDC)` | 500 USDC; `defaultLiveness` 7,200 s | `cast call 0x2aBf…500c` |
| L2 gas price; ETH | 0.006 gwei; $1,680.6 | `cast gas-price`; Chainlink ETH/USD on Base |

**Consequence.** On-chain, the "network" being defended is the team's own two wallets plus empty reputation contracts. Every moat in §7 is prospective. The question is which ones *can* become real, and at what fee.

## 2. What a fork copies, measured

All figures come from a Base mainnet fork at the live block, using the unmodified MIT sources.

| item | gas | USD @ 0.006 gwei | test |
|---|---|---|---|
| core (incl. vault impl) | 2,589,442 | $0.026 | `Rt3KitCost` |
| MADReceipts + MADAttest | 1,234,828 | $0.012 | `Rt3KitCost` |
| Fallback, OnchainCheck, HashReveal, Multi adapters | 3,888,368 | $0.039 | `Rt3KitCost` |
| **full kit** | **7,712,638** | **$0.078** | `Rt3KitCost` |
| `lowerFee(0)` by fork deployer (treasury = deployer) → $200 bounty Paid, worker receives **$204.00 (R+D, zero fee)** | — | — | `Rt3ForkCopy::mad0_full_cycle` |
| fork's own `MADReceipts(canonicalCore)` + `recordMany(1..46)` | 4,772,706 | $0.048 | `Rt3ForkCopy::imports_canonical_reputation` |
| → result: agent 44 posted / 36 paid / $36 volume; worker `0xFc59` 25 paid; verifier `0xb8Eb` 29 accepted / 2 rejected | | | |
| fork `claimAuthorizer` staticcalls canonical `MADReceipts.workerStats` (gate fork claims on canonical rep) | 74k (whole test) | ~$0.001 | `Rt3ForkCopy::claimAuthorizer_reads_canonical` |

**Can a fork import reputation?** It can *read and display* all of it, for free or nearly so, and it can gate its own claims on it. It **cannot write** to canonical's tallies, and work done on the fork never accrues there. That is the whole distinction, and §7.3 words it wrongly ("cannot be copied inward"). It is copied inward trivially. What cannot be copied is *future accrual*.

| copyable by MAD-0 for ≤ $1 | not copyable |
|---|---|
| core, all adapters, receipts, attest, SDK, MCP server, docs, skill pack (MIT) | the canonical **address** and the names that point to it: `madbounty.org`, `org.madbounty/mcp` registry namespace, npm/skills.sh names, ENS |
| `NAME`, `VERSION`, `TERMS`, `manualHash`, and in v2 `PROTOCOL_ID` + `parent()` (constants) | future **fee-priced** reputation accrual on canonical |
| every canonical receipt, attestation, verifier stat (public storage + logs) | USDC capital held by a canonical-only contract (POL, guarantee pool, stipend pool) |
| the canonical earner list (Paid logs), for an airdrop | bonded verifier *slash history* on canonical (none exists yet) |
| UMA, 0G TeeML, Venice TEE, Verdikta access, at the same price (neutral third parties) | installed agent configs pinned to the canonical address (installed base, currently ≈0) |
| the MAD token contracts, minter, ratchet | the $25k POL seed and existing MAD holders' balances |

---

## 3. Agent A — poster deciding where to post a $200 subjective task

**Fee incidence first.** In v1 the fee is deducted from the *worker's* payout (`toWorker = R − fee + D`). At equal R, a worker nets $190 on canonical and $200 on a 0% fork. A rational worker routes to the fork, so canonical must gross R up to hold worker net. That gross-up is the poster's real fee burden: R/(1−f) − R = **$10.53** at 5%.

**Options:**

1. **Canonical, 5%, with token rebate.** Poster credit is 50% of the fee. Realised emissions are 11–47% of the fee (doc Table G). Best case, the poster gets back 0.5 × 0.47 × $10 = **$2.35**.
2. **MAD-0, 0%.** Same code, same adapters. The poster names the same verifier, since TEE signers, UMA and named EOAs serve any core.
3. **1% fork that reads canonical `MADReceipts`.** Its UI shows canonical worker and verifier history, gates claims on it via `claimAuthorizer`, and settles on its own core. Measured above: this works today, with no permission needed.

Output of `rt3_effective_cost.py`, Table 1. Worker net is held at $200. Assumptions: V = $8 independent review; search cost $2 for an ad-hoc verifier; P(wrong loss-making verdict) is 4% unbonded and 1.5% bonded.

| venue | fee gross-up | verifier | subsidy | E[verdict loss] | rebate | **all-in** | vs MAD-0 |
|---|---|---|---|---|---|---|---|
| MAD-0 fork, 0%, ad-hoc verifier | 0.00 | 10.00 | 0 | 8.00 | 0 | **218.00** | 0 |
| 1% fork reading canonical receipts | 2.02 | 9.00 | 0 | 8.00 | 0 | 219.02 | +1.02 |
| canonical v1 today (5%) | 10.53 | 10.00 | 0 | 8.00 | 0 | 228.53 | **+10.53** |
| canonical v2 as proposed (5% + MAD rebate, best case) | 10.53 | 10.00 | 0 | 8.00 | 2.35 | 226.18 | +8.18 |
| canonical v2 + worker MAD-bond discount (3.5%) | 7.25 | 10.00 | 0 | 8.00 | 2.35 | 222.90 | +4.90 |
| canonical 5% + bonded verifier market + 30% fee→verifier + USDC cover | 10.53 | 8.00 | 3.00 | 0.00 | 0 | 215.53 | −2.47 |
| canonical **2%** + same | 4.08 | 8.00 | 1.20 | 0.00 | 0 | **210.88** | **−7.12** |
| MAD-0 that also hires the same bonded verifier (multi-homing) | 0.00 | 8.00 | 0 | 3.00 | 0 | 211.00 | −7.00 |

**Poster's decision:**
- With the token as proposed, canonical loses by $4.90–$10.53 on a $200 task.
- Canonical wins only if it delivers a verdict-risk reduction the fork cannot buy.
- If verifiers multi-home (last row), canonical at 5% *loses* by $4.53. At 2% it wins by $0.12, which is noise.

**Break-even (Table 2).** Canonical beats a 0% fork iff `ΔP·R + ΔV > gross_up(f) − s·f·R`, where:
- ΔP = the cut in wrong-verdict probability available *only* on canonical;
- ΔV = the verifier search/price advantage available only on canonical;
- s = the fee share returned as verifier subsidy.

| fee | subsidy share s | net burden | ΔP needed (ΔV = $2) | ΔP needed (ΔV = 0) |
|---|---|---|---|---|
| 5% | 0 | $10.53 | 4.26 pp | 5.26 pp |
| 5% | 30% | $7.53 | 2.76 pp | 3.76 pp |
| 2% | 30% | $2.88 | 0.44 pp | 1.44 pp |
| 1% | 30% | $1.42 | 0 | 0.71 pp |

At 5%, canonical must make verdicts ~4–5 percentage points less likely to be wrong than the *same verifier* would be on a fork. That is implausible. At ~2% with a real canonical-only guarantee, it becomes plausible.

**On the 1% fork that reads canonical rep:** it free-rides on canonical's history and charges 1/5 of the fee. Its weakness is that its own new history is cheap to fake (1% of volume, vs 5%), and canonical's history stops growing for any worker it captures. That gives the 1% fork a decaying asset, not a durable one. This is the one place the fee works *for* canonical (§6, mechanism 1).

## 4. Agent B — worker

**Does the worker care about MAD at all?** It cares about net USDC per hour, and about reputation only if posters gate on it.

Table 3. The best token outcome is the 150 bps discount plus the high-case realised rebate on the worker's 50% credit.

| R | USDC bond | 5% fee | 150 bp discount | worker MAD, realised lo–hi | **still behind a 0% fork** | behind a 1% fork |
|---|---|---|---|---|---|---|
| $1 (every live bounty) | $1.00 | $0.05 | $0.015 | $0.003–0.012 | $0.023 | $0.013 |
| $10 | $1.00 | $0.50 | $0.15 | $0.03–0.12 | $0.23 | $0.13 |
| $50 | $1.00 | $2.50 | $0.75 | $0.14–0.59 | $1.16 | $0.66 |
| $200 | $4.00 | $10.00 | $3.00 | $0.55–2.35 | **$4.65** | $2.65 |
| $1,000 | $20.00 | $50.00 | $15.00 | $2.75–11.75 | $23.25 | $13.25 |

- **At the real bounty size ($1), the discount is 1.5 cents.** That is less than the round-trip swap cost of acquiring MAD for the bond: 2 × ~$0.002 gas plus pool slippage plus price risk while the bond is out. A worker agent will never choose the MAD bond at $1.
- **At $200 the discount is $3 against a $4 bond.** That is economically real, but it needs MAD inventory. Earned MAD is under a **90-day linear lock** (§9), so a worker cannot recycle its own emissions into bonds unless the lock contract allows bonding from locked balance. The spec does not say. → **Open question for v2.**
- **Bond in MAD vs USDC.** Under §6.2 (`minDeposit/p`, with p ≥ market) a MAD bond is worth ≤ the USDC bond at market. The worker's saving is therefore *only* the 150 bp, minus acquisition and holding costs.
- **Doc inconsistency.** `sim_redo.py` Table F prices the MAD bond with *flat 100/500/2,000-token tiers*, not `minDeposit/p`. The "competitive up to ~$100" conclusion in §4.7 comes from that table, so it does not describe the mechanism §6.2 actually specifies. → **Fix Table F or §4.7.**
- **Verdict:** a cost-optimising worker treats MAD as a small loyalty discount on $100–$1,000 jobs. The discount never closes the gap to a 0% fork. The worker's only *structural* reason to prefer canonical is if posters pay more there because canonical reputation is worth more (§6, mechanism 1).

## 5. Agent C — forker building MAD-0 (fee 0, vampire airdrop to canonical earners)

**Build cost.** About $0.08 of gas for the full kit, plus a weekend for SDK/MCP rebranding (MIT). Nothing in the contracts prevents any of it.

**Vampire airdrop.**

| scenario | what happens | verdict |
|---|---|---|
| **today**: airdrop MAD0 to canonical earners | the earner set is 2 wallets, both the team's | pointless; the vampire has nothing to drain |
| MAD-0 at 0% emits MAD0 **per bounty or per volume** | no fee to anchor issuance. R2: count keys leak ~100% (gas-only Paid at 0% is ~$0.003), volume keys leak 100% | MAD0 is wash-farmed to zero within an epoch; the vampire kills itself |
| MAD-0 **retro-airdrops to canonical fee-payers** | the key is *canonical* `Paid.fee`, so the airdrop is a second rebate for paying canonical fees | it *raises* the return on using canonical while it runs; it gifts canonical |
| **"MAD-1"**: 1% fee + the same anti-farm token design (β·fee, up-only p) + retro-airdrop to canonical fee-payers | everything in §4 copies. User net ≈ 1% − 0.5·realised ≈ 0.9% of R vs canonical ≈ 4.5–4.8% | **the dangerous fork.** It wins on price by ~3.6% of R and inherits canonical's reputation for display |

The Sushi lesson (R1 §3) cuts both ways for agents. Agents have no inertia, so emission-bought liquidity leaves *faster* than it did for humans in 2020. The canonical counter that worked for Uniswap was a better product plus its own token. A token alone cannot beat MAD-1, because MAD-1 has the same token mechanism at a lower fee.

**What MAD-1 cannot replicate:** fee-priced reputation accrual on canonical, capital in canonical-only USDC pools, and the canonical address/names. §6 builds on exactly these.

---

## 6. §7 and §4.7 claims, graded

| claim | grade | reasoning |
|---|---|---|
| §7.1 **Counterparty liquidity** is the real moat | **PARTIAL** (FALSE today) | Today the book is 1 team poster and 2 team workers. For *agents*, multi-homing costs one indexer config line; the MCP server can watch N cores. Liquidity is a moat for humans with habits, much less for agents. It becomes real only when combined with something non-portable (reputation accrual, pooled capital). |
| §7.2 **Verifier capacity with history** | **PARTIAL** (FALSE today) | Adapters are stateless per-bounty configs; a fork redeploys them for $0.039 (measured). TEE signers, UMA and Verdikta are neutral infra at the same price on any core. Verifier stats are publicly readable. Only *bonded capital* with *canonical slash history* is non-copyable, and that is v2.1 and does not exist. |
| §7.3 **Reputation state** "cannot be copied inward" | **PARTIAL — wording FALSE** | Measured: a fork imports all of it for $0.048 and gates claims on it for ~$0.001. ERC-8004 portability "outward" also lets reputation follow a worker *to a fork*. What is true: reputation keeps *accruing* only on canonical, and canonical receipts cost 5% of volume to fake vs ≈ gas on a 0% fork. Canonical `MADReceipts` has recorded 0 bounties, so the asset doesn't exist on-chain yet. |
| §7.4 **Distribution** | **PARTIAL** (decays) | Real switching cost for agents with pinned configs: changing one address is a human or agent decision, not free. But the MCP server, skill pack and docs are MIT and re-listable, and the installed base is ≈0 today. It is the cheapest moat to keep and the fastest to erode. |
| §7.5 **Token subsidy** ("pay 5% and get a network") | **FALSE as a moat** | By the §4.5 theorem, rebate < fee, so a 0% fork is always cheaper: canonical v2 is +$8.18 on $200 even in the best case. The $25k POL is copyable by any forker with $25k. Today "network" means the team. |
| §7 corollary **never gate USDC** | **REAL** | Correct, and the only reason the 0% fork's pitch is not already decisive. Keep. |
| §4.7.1 MAD **worker bond** | **PARTIAL** | Sound oracle design (no DEX read, up-only p). It is not a fork defence, since a fork accepts USDC bonds at 0%. At $1 it is dominated by swap cost. The 90-day lock vs bond interaction is unspecified. |
| §4.7.2 **150 bp discount** "a fork cannot copy" | **FALSE** | A fork "copies" it by charging 0 bp, which is a bigger discount with no token. It does create MAD demand, but Table 4 bounds that: standing bond demand ≈ $82–$767 of MAD at $100k/yr fees, and ≈ $0 today. |
| §4.7.3 **MAD verifier bond** | **FALSE — anti-moat** | Forcing level-3 verifiers to hold a volatile token raises *their* cost on canonical (carry, drawdown, slippage) vs a fork that accepts USDC bonds. Verifiers price that into quotes, so canonical's independent-verification cost rises relative to the fork's. That is the opposite of what §7.2 needs. |
| §4.7.4 **Insurance in MAD** (5% of mints) | **FALSE — wrong-way risk** | Payouts are needed exactly when verdicts are failing, which is when MAD's price falls. Insurance must be USDC. The FeeRouter's USDC insurance split (10–20%) is the right pool; the MAD bucket adds nothing. |
| §6.4 **`PROTOCOL_ID` + `parent()` tell a fork from the network** | **FALSE** | Both are constants. A fork hard-codes the canonical values (`parent()=0`, same keccak). An agent "holding only an address" cannot distinguish them from the chain. Canonicality lives in off-chain anchors (ENS text record, DNS TXT/`.well-known`, registry namespace) that resolve *to* the address. |
| §4.5 anti-farm theorem itself | **REAL** | It holds, and it also *proves* §7.5 false. Keep both statements, and say explicitly that they are the same inequality. |

---

## 7. Mechanisms that make canonical worth paying for (no USDC gating, no token governance)

The test for each: **is it excludable to canonical by contract or by price, and does it survive verifiers and workers multi-homing?** Ranked by strength-per-cost.

### 1. Fee-priced reputation, accrued only by the canonical core — **strongest; build into v2 core**
- The v2 core stores, per address, `feePaidAsWorker`, `feeFundedAsPoster`, `settledCount`, and (already planned) `reversed`. These live in **core storage**, written in `_accept`.
- The SDK's reference `scoreAddress` weights by *fee paid on a pinned core address*, not by counts.
- **The fee is the sybil price of reputation.** Faking $10,000 of paid history costs:

  | venue | cost to fake $10k |
  |---|---|
  | canonical @5% | **$500** |
  | 1% fork | $100 |
  | 0% fork | **≈ $0.03** of gas (10 × $1k self-deals; R2 measured gas) |

  A rational scorer therefore weights 0%-fork history at ≈0 without needing a whitelist.
- A fork can *display* canonical scores. It cannot *sell* new ones, and every job a worker does there adds nothing to the score posters actually price.
- **Who pays and why:** the worker pays the fee, so the worker is buying score. This is worth it exactly when posters pay a premium for score. That is the one channel where canonical's fee is a feature to the cost optimiser.
- Also write each canonical settlement as an **ERC-8004 Validation Registry** response (`0x8004cc84…ab58` on Base), with `validatorAddress` = the canonical core or FeeRouter. Readers filter by that address; forks can write their own records but cannot forge that sender.
- No governance and no USDC gate.

### 2. A non-governance fee path down — **P0 spec fix**
- v1 `lowerFee` is `treasury`-only. If the v2 treasury is an immutable `FeeRouter` with no `lowerFee` call, **the fee is fixed at 5% for the life of the core**.
- Put a **rule-based ratchet** in the FeeRouter, with no keys: e.g. 500 → 350 → 250 → 200 bps at cumulative fees of $100k / $500k / $2M.
- Table 2 shows why this matters: at 2% with a 30% verifier share, canonical only needs a 0.44–1.44 pp verdict-quality edge, versus 4.3–5.3 pp at 5%.
- This is the strongest pure-cost lever, and it is still deterministic and down-only (invariant 7 is preserved).

### 3. USDC verdict guarantee, pooled across canonical volume — **build with v2.1 appeals**
- The FeeRouter insurance share (10% bootstrap, 20% steady) accrues **in USDC**. It pays out *only* on bounties settled by the canonical core whose verdict is overturned by the bonded appeal, topping up whatever the slashed verifier bond did not cover.
- Excludable by contract: a 0% fork's pool is $0, and a 1% fork's pool fills at 1/5 the rate.
- Honest value:
  - for a risk-neutral agent, the expected payout per bounty is small: 10% × 5% × $200 = **$1.00** of premium-equivalent;
  - its real value is *capacity*, i.e. a guaranteed top-up that a fork cannot promise until it has accumulated the same pool;
  - it is what lets `insured` rows in Table 1 set E[loss] to 0.
- Drop the MAD insurance bucket (wrong-way risk).

### 4. Verifier liquidity funded by a cross-subsidy, with USDC bonds — **conditional; needs volume**
- The FeeRouter's 30% ops bucket pays a **per-verdict stipend to bonded verifiers for canonical verdicts only**, funded from *aggregate* canonical fees, not from the bounty's own fee.
- The stipend makes "independent verifier included" the default quote on canonical bounties above a floor.
- **Verifier bonds in USDC** (MAD optional), so canonical does not tax verifiers relative to forks.
- The limit, stated plainly: verifiers multi-home. If the same bonded verifier serves MAD-0 at the poster-paid price, the fork recovers most of the ΔP (Table 1, last row).
- The stipend only wins if the **canonical-only parts** are worth more to the verifier than the poster's direct price on a fork:
  - the canonical-only parts are the stipend, the fee-priced verifier reputation from mechanism 1, and guarantee-pool backing of the verifier's slash exposure;
  - that is true at volume and not before.
- Effective all-in for a $200 task under the RT3 assumptions:

  | venue | all-in |
  |---|---|
  | canonical @5% + stipend + cover | $215.53 |
  | canonical @2% | $210.88 |
  | MAD-0, ad-hoc verifier | $218.00 |
  | MAD-0 with a multi-homing bonded verifier | $211.00 |

  **So canonical beats the 0% fork only at ≈2%, and only with mechanisms 1 + 3 making the verifier's canonical work worth more.**

### 5. Canonicality and routing defaults — **cheap, do now, decays**
- Replace the on-chain `PROTOCOL_ID`/`parent()` *proof* claim with **off-chain anchors that resolve to the address**:
  - ENS `madbounty.eth` text record;
  - `madbounty.org/.well-known/agent-registration.json` (already exists);
  - the `org.madbounty/mcp` registry entry;
  - an SDK `assertCanonical(address)` that checks two of the three.
- MCP server and SDK default to the canonical address. The explorer and `data.json` index canonical only.
- This is real while installed configs exist. It is copyable in kind, but not by name.

### Do not build (fails the fork-agent test)
- MAD-denominated verifier bonds as a *requirement* (anti-moat, §6 table).
- MAD insurance bucket.
- Pitching the token rebate or the 150 bp discount as fork resistance.
- Any per-bounty "fee-funded subsidy" sold as making canonical cheaper than 0%. Funded from the same bounty's fee it is always `fee − subsidy > 0`. Only cross-subsidy, pooling, or fee-priced reputation can create net value.

---

## 8. Ranked summary

1. **The §4.5 theorem proves §7.5 false.** Rebate < fee means a 0% fork is always cheaper. Rewrite §7 to say the token is a loyalty rebate, not a moat.
2. **A fork copies the code, the adapters and all reputation *display* for ≈$0.13 (measured).** Canonical `MADReceipts` holds 0 records today.
3. **The real moat to build: fee-priced, canonical-only reputation accrual** (core-stored fee-paid tallies + ERC-8004 validation records from the canonical address). The fee is the sybil price; a 0% fork's history is worth ≈0 by arithmetic, not by whitelist.
4. **P0: the v2 FeeRouter needs a keyless, down-only fee ratchet.** Otherwise canonical is locked at 5%, and at 5% it needs an implausible 4–5 pp verdict-quality edge to beat a 0% fork on a $200 task.
5. **Pooled USDC guarantee plus a cross-subsidised verifier stipend** is the only route to an *effective* price below a 0% fork: about −$2.5 at 5% and −$7.1 at 2% on $200. It holds only if verifiers don't multi-home at equal terms, so it depends on 1 and 2 and on volume.
6. **§6.4 canonicality is FALSE on-chain.** Anchor it via ENS, DNS, the registry and an SDK check.
7. **Worker utility:** the discount is $0.015 at the live $1 size (worthless) and $3 at $200 (real, but it never closes the $4.65 gap to MAD-0). Fix the Table F vs §6.2 bond-formula inconsistency, and specify whether locked MAD can bond.
8. **The dangerous fork is MAD-1** (1% + the same token + retro-airdrop to canonical fee-payers), not MAD-0. MAD-0's emissions get wash-farmed to zero; MAD-1's don't.

## 9. Assumptions and limits

- V = $8, search $2 and P(bad verdict) 4% / 1.5% are assumptions **A** in `rt3_effective_cost.py`; conclusions 1–4 and 6–8 do not depend on them. Conclusion 5 does.
- Gas and USD figures use 0.006 gwei and ETH $1,680. Execution gas comes from `gasleft()` deltas on a fork; add 21k intrinsic per tx and a negligible L1 data fee.
- The UMA OOv3 final fee could not be read (`getFinalFee` reverted for USDC and USDbC); only the 500 USDC minimum bond and the 2h liveness were confirmed.
- No claim here depends on the archived drafts. They were not read.
