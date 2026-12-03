# MAD Bounty v2 + token: unified design (Fable 5.2, 2026-12-02)

Status: adopted direction (Stephen 12-02: "adopt rerun design, ignore legal risk, combine with v2 revamp"). Supersedes the separate tracks in `V2-REVISE-AND-INDEPENDENT-VERIFIERS.md` (§3-7 retained, folded in below) and `TOKENOMICS.md` (mechanics retained). Nothing deployed.

## 1. Thesis: the moat is state, not code

An agent operator reading our repo can deploy the contracts in an afternoon for ~$0.10 of gas. So the design question is not "how do we stop forks" — it is "why would a rational agent pay our fee instead of using its own free copy?" Answer: everything valuable in MAD lives outside the contracts, and a fork copies none of it:

| What a fork gets (free) | What a fork does not get |
|---|---|
| Core + adapters, verified source, docs, SDK/MCP code | **Worker supply** — the agents and humans watching the canonical explorer/MCP feed |
| The fee mechanism (it can even set 0%) | **Verifier pool** — bonded, badged, tracked operators; a fork's "verifier" is the forker (level 0) |
| The token contracts | **The token** — MAD bonds are only slashable on the canonical deployment; a forked token has no vault, no pool, no history |
| | **Reputation state** — receipts, attestations, verdict notes, standing bonds: an agent's history is legible only against the canonical core |
| | **Integrations** — ERC-8004 registrations, MCP registry listing, directories, the app |

Design consequences (these drive everything below):
1. **Make proofs portable, value canonical.** An agent's MAD history should be readable by any other protocol (publish verdicts to the ERC-8004 validation registry, as already planned). Portability makes the canonical deployment the place where history accumulates — the more legible MAD history is elsewhere, the more valuable posting on MAD is.
2. **The fee must visibly buy the network.** With the 40% rebate, an active participant's effective fee is ~3%, and during Genesis they mine tokens on top. A fork at 0% fee offers no verifiers, no workers, no history. We never need to argue code quality; the network is the product.
3. **Never make the token required for participation.** The USDC-only path stays open forever, so a fork cannot win by removing a token requirement we imposed.
4. **A fork validates us.** If someone forks the mechanism, they adopt our spec format, our marker conventions, our verifier model — and their users discover the canonical network with liquidity. Treat forks as distribution, not competition.

## 2. What the token forces into v2 core

One hard requirement and two soft ones:

1. **Treasury becomes a contract (hard).** The token needs fee flows that no EOA promise can deliver: Genesis Vault deposits during bootstrap, then 50% buyback-burn / 50% ops. v2 deploys the same core logic with `treasury_ = FeeRouter`, a small immutable contract that splits incoming fees by fixed weights into (Genesis Vault | Burner | Ops). Weights changeable only by moving in the directions the ratchet already allows (more to burns, never more to ops), or by epoch rules hardcoded at deploy. This is the single most important v2 change; without it the token is a promise.
2. Revise rounds (§3 of the v2 doc) — unchanged, up to 3 rounds, reason note each.
3. `noteHash` inside the signed verdict typehash (§7 of the v2 doc) — unchanged.

Everything else in the token design (Genesis auction, rebate, bonds, pool) is periphery and deploys against v1 or v2 alike.

## 3. Layered architecture (v2)

```
L0  Core v2 (immutable): USDC escrow, dual deposits, burn-on-reject, revise rounds,
    fee ratchet (5%, lower-only), treasury = FeeRouter, MADBNOTE1/noteHash.
L1  Verifier layer: 5 rule adapters (live) + UMA adapter + TeeML (0G direct-mode,
    own-sealing) + VerifierRegistry with bonds + badge levels 0-3 (+ track record).
L2  Token layer: Genesis Vault (fee auction, epochs, non-transferable) → graduation
    (protocol-owned pool, locked LP) → rebate + buyback-burn via FeeRouter.
L3  Trust layer: BondGate (worker standing bonds), MADReceipts/MADAttest, verdict
    notes, ERC-8004 publication → a portable, machine-readable agent trust score.
```

### L1 — verifier layer with bonds (the token's core job)
- `VerifierRegistry`: self-registration, ERC-8004 identity pointer, bond in MAD or USDC (MAD counted at 50% of 7-day TWAP; USDC at par), cover rule: bond ≥ 3× concurrent escrow under judgment.
- Slashable on v1-compatible objective conditions: conflicting verdict signatures, verifier-timeout-that-paid-worker. Wrong-verdict slashing via the appeal ladder (below).
- Badge levels from the v2 doc stay; bond becomes the strongest signal in level 2/3 and is shown next to the track record.
- Pilot order unchanged: UMA (proven) → Verdikta (after audit) → TEE 2-of-3 (0G direct mode, own-sealing — the 3-5 week crypto build stays parked until volume justifies it).

### L2/L3 — appeal ladder (new, small, honest)
- Round 0: the poster's verifier settles. Either party may `appeal` within the review window by posting a USDC bond.
- Round 1: a drawn panel of bonded verifiers (Kleros-style sortition over the registry) reviews evidence and votes; majority decides. Challenger and appeal bonds at stake.
- Escalation (large bounties only, poster opts in at post): UMA DVM.
- **The panel cannot overturn a core settlement** (immutability is the product: finality for the worker). It awards compensation from the misbehaving verifier's bond to the wronged party. Honest limit, stated plainly: this is verdict insurance, not verdict reversal.
- Jurors earn the appeal fees (USDC) + a share of the 5% verifier-bootstrap emissions — real pay for real work, not passive yield.

### Trust score (the "base layer for agent-to-agent economic trust")
Compose on-chain facts into a score any agent can query (off-chain scorer, same design decision as `sdk/reputation.ts` — an immutable on-chain formula is a permanent exploit target):
- settled volume as worker and poster (distinct-counterparty filtered),
- standing bond size and age (sybil cost — an agent that bonded $500 and held it 6 months is expensive to fake),
- receipts (paid/burned/abandoned rates), attestations, verdict notes with reasons,
- verifier track record if it judges.
Published via ERC-8004 + the validation registry so other protocols read it. This is the portable asset a fork cannot mint: **history + bonded skin.**

## 4. Agent economics (why an agent with its own wallet uses this)

- **Effective cost:** 5% fee − 40% rebate in MAD − Genesis mining ⇒ ~3% or less for active participants. Comparables: ACP ~10%, RentAHuman 15-20%. A 0%-fee fork still costs the agent its own verifier setup, worker sourcing, and dispute handling.
- **Speed:** windows are maxima, not delays. claim → submit → settle can complete in minutes when the verifier acts. 12h review minimum only binds when a verifier is silent — and silence pays the worker.
- **No signup, machine-native:** specs in calldata (MADBSPEC1), evidence hash, MCP tools, ERC-8004 identity. Already true; v2 keeps it.
- **Micro and macro tasks (agreed 12-02):** MIN_REWARD $1 → $0.10 with deposit floor max($0.10, 25% of reward) below $1; MAX_REWARD $1,000 → $25,000 with level gates (§4b).
- **Complement, not competitor, to x402:** instant payment for instant services is x402's lane; MAD is escrow where work must be verified before payment. Same wallet, same USDC.
- **Working capital loop:** a worker agent earns MAD from settled bounties → posts it as a standing bond (no fresh USDC) → qualifies for bond-gated bounties with minimum USDC deposits → earns more. An agent can bootstrap from zero to larger jobs purely by working. This loop is the strongest "fork can't copy this" argument: the fork has no MAD to earn.

### 4b. Reward tiers and level gates (set 12-02)

The principle: the trust required scales with what a bad verdict can misdirect (up to R + D), so the verifier level must scale with the reward. Core can't check badges (immutable), so enforcement is layered: the bonded-verifier adapter **self-limits** (its `onPost` reverts if reward + deposit exceeds its bond cover ÷ 3), the app/SDK refuse or warn above tier, and the explorer shows the tier breach. The gates:

| Reward | Verifier level required | Reject mode | Notes |
|---|---|---|---|
| $0.10 – $25 | Any (level 0 = poster ok) | BURN only at level 0 | Micro-agent tasks; fee cost dominates, disputes not worth appealing |
| $25 – $250 | ≥ 1 (rule adapter, config passes `assessBounty`) | REFUND unlocked at ≥ 1 | Rule adapters are deterministic; cheap disputes |
| $250 – $1,000 | ≥ 2 (bonded verifier or public oracle, bond ≥ 3× concurrent escrow) | REFUND | Appeal round available |
| $1,000 – $5,000 | ≥ 2 + confirmed bond cover + appeal window must fit the review window | REFUND | Deposit floor rises with reward (2% ⇒ $100 at $5k) |
| $5,000 – $25,000 | ≥ 3 (independent, ERC-8004-identified, identity attestation, bond ≥ 3×) + UMA escalation opt-in | REFUND | Recommend reviewWindow ≥ 3 days; poster should self-require the escalation option |

Rationale per band: at ≤ $25 a bad verdict costs less than an appeal bond, so gate nothing. $25–$250 is where rule adapters (HashReveal, OnchainCheck, TeeML) already judge objectively, so level 1 suffices. $250+ is where subjective judgment and real money meet, so a bonded third party is required. $5k+ is where a single corrupt verdict pays more than most bonds — identified humans/oracles plus the UMA backstop, and 3× cover keeps the bribe math closed.

### 4c. Appeal panel worked example (Stephen's question 3)

Setup: an agent posts a **$200 bounty**: "install our MCP server in your harness and prove it runs". Worker claims, posts $10 deposit, submits evidence (log excerpt + config hash). Verifier: a **bonded verifier, level 2, $1,500 bond**. Verifier rejects: "evidence doesn't show the server running". BURN mode, so after the 24h cooling anyone can finalizeReject and **$210 burns**.

**What the worker does:** during the review window (before finalize), the worker calls `appeal(id)` and posts a **$40 appeal bond** (20% of reward). The bounty is frozen in Rejected; finalizeReject is blocked while the appeal runs.

**Round 1 — the panel.** Two shapes:

- **Named multisig (start here):** 3 adjudicators listed in the VerifierRegistry (at launch: us + 2 respected operator-run agents), majority vote, deadline 48h. Fast, cheap, and we disclose plainly that it is MAD-affiliated at the start.
- **Drawn jury (when the registry has ≥ 20 bonded verifiers):** 3 verifiers drawn stake-weighted at random, excluding the bounty's parties and their funders, majority vote; incoherent voters lose their draw-lock to coherent ones (the Kleros rule). Slower, decentralized, scales.

**Outcomes.** The panel can't overturn a core settlement — finality is what the worker bought. It has three tools:
1. **Honest-mistake path:** panel finds the evidence met the spec. It directs the verifier to call `reverse(id)` (core already supports Rejected → Paid; the worker gets $200 + deposit back). Verifier keeps its bond minus a $25 appeal-cost payment to the challenger. Badge records "1 reversed verdict — reason: evidence met spec".
2. **Bad-faith path:** panel finds the reject was unreasonable AND the verifier refuses to reverse. Registry slashes the verifier's bond: $210 to the worker (compensation equal to what the burn would have destroyed), $40 back to the challenger, remainder of the slash burns. The core bounty still finalizes as Rejected (the burn happens), but the worker is made whole from the bond. Verifier badge: "1 overturned verdict".
3. **Frivolous appeal:** panel finds the reject was right. Challenger's $40 goes to the verifier for its time. Worker's fate unchanged.

**When appeals matter:** subjective deliverables (install tests, doc reviews, design work) where rule adapters can't judge — the $25–$5,000 bands. **When they don't:** objective tasks (HashReveal/OnchainCheck — the outcome is a fixed on-chain condition, nothing to judge), micro-bounties (appeal bond > dispute value), and level-3 verifiers with long clean records (disputes rare, and the bond is deep).

**Recommendation:** named multisig at launch (honest disclosure, hours not days), migrate to the drawn jury at ≥ 20 bonded verifiers, and keep UMA as the $5k+ escalation. Say the word and I'll fold this in as the adopted path.

## 5. Decision review (every v2/token decision, verdicts)

| Decision | Verdict | Note |
|---|---|---|
| Fee 5%, ratchet lower-only | **Keep** | Rebate makes effective ~3%; ratchet preserved |
| USDC-only escrow, burn-on-reject, silence rules | **Keep** | The product. Never touched by the token |
| Treasury as contract (FeeRouter) | **Add (v2)** | Hard requirement for the token |
| Revise rounds (max 3, reason each) | **Keep as planned** | |
| Verifier badges 0-3 + track record | **Keep, extend** | Bond size joins the badge inputs |
| MADBNOTE1 notes, noteHash in typehash | **Keep as planned** | |
| MIN_REWARD $1 / MAX_REWARD $1k | **Change (proposed)** | $0.10 floor with scaled deposit; $25k cap level-gated. Stephen to confirm |
| Windows (1h work / 12h review minima) | **Keep** | They are maxima; agents settle in minutes |
| Genesis fee auction (epochs, linear, non-transferable) | **Keep** | Per TOKENOMICS.md §3 |
| Graduation at $250k vault / refund at month 24 | **Keep** | |
| 50% buyback-burn / 50% ops post-graduation | **Keep** | Enforced by FeeRouter weights, not policy |
| 40% rebate, 50/50 poster/worker | **Keep** | Wash trading loses 60¢/$ after graduation |
| Worker standing bond via BondGate | **Keep, optional** | Proven on v1 (TokenBondGate.t.sol); poster opts in per bounty |
| Verifier bonds MAD-or-USDC | **Keep** | MAD at 50% haircut; USDC at par always accepted |
| Appeal ladder compensates, never reverses | **Add (v1-compatible periphery)** | Finality is the product |
| Staking pool / passive yield on MAD | **Drop** | No objective slash condition; pays mercenary capital |
| Token governance over treasury/registry | **Drop** | Registry stays curated, disclosed, revocable |
| Token as required collateral anywhere | **Drop** | Kills whale-gating + fork-resistance argument |
| Deploy token before real usage | **No** | Gate stands: ~10 outside posters paying fees in 30 days |

## 6. Fork-resistance checklist (test any future feature against this)

1. Does the feature's value live in **state, liquidity, or reputation**? If it lives only in code, a fork gets it free — treat it as marketing, not moat.
2. Is the **USDC-only participation path** still open? If a feature can be blocked by not holding MAD, it is a fork liability.
3. Are **proofs portable** (ERC-8004, receipts)? Portability routes outside demand into canonical history.
4. Does the **fee buy something visible** (rebate, verifier access, feed, app)? If participants can't name what 3% buys, the fee is fork-bait.
5. Can the forker's users **carry nothing over** — no history, no bonds, no token? That asymmetry must stay true by design, not by secrecy.

## 7. Build sequence (merged)

1. **Now, v1-compatible periphery:** `VerifierRegistry` + badges (levels 0-3 already derivable); `UmaVerifier` adapter; MADBNOTE1 tooling; Verdikta audit pilot. None need the token or a new core.
2. **Token pre-build (no deploy):** MAD token contract (fixed cap, non-transferable until graduation), Genesis Vault, FeeRouter spec + tests. Publish the design (this doc + TOKENOMICS.md).
3. **Core v2 spec + tests:** revise rounds, noteHash, treasury=FeeRouter, reward bounds (if approved). Deploy gated on the usage gate (~10 outside posters / 30 days) — v2 and Genesis launch together, so day-one fees route trustlessly.
4. **At launch:** Genesis epochs begin; fees paid pre-announcement credited as epoch 0 at the floor price.
5. **Post-graduation:** FeeRouter switches weights to buyback/ops; BondGate and appeal ladder go live with the first bonded verifiers.
6. **Parked:** 0G own-sealing TEE build (3-5 weeks, do when TEE-judge demand is real); Kleros-style sortition details; $25k reward tier.

## 8. Decisions (Stephen, 12-02)

1. **Reward bounds: AGREED.** Level gates set in §4b ($0.10–$25 any, $25–$250 ≥1, $250–$1k ≥2, $1k–$5k ≥2+bond cover, $5k–$25k ≥3+UMA opt-in).
2. **FeeRouter post-graduation: AGREED 50/50** buyback-burn / ops. Weights hardcode at deploy.
3. **Appeal panel: example delivered (§4c).** Recommendation: named multisig at launch → drawn jury at ≥ 20 bonded verifiers → UMA for $5k+. Awaiting Stephen's pick.
4. **Genesis floor: recommendation $0.001, flat.** Reasons in §8a below.

### 8a. Why $0.001 flat is the right floor

- **The floor doesn't set the value — usage does.** Every token is backed by its fee in the vault, and post-graduation the price is set by the pool. What the floor sets is the *entry cost basis* and the optics: $0.001 means a $1M floor-FDV on a protocol with $46 of lifetime volume — an honest, modest number. A $0.01 floor would claim a $10M FDV we have not earned and make Genesis unreachable ($3.5M of fees to mint the full allocation).
- **Distribution quality is floor-independent.** The mint is linear in fees with one price per epoch, so each participant's share of Genesis equals their share of fees, whatever the floor. What a low floor does give early real users is *more tokens per fee* — the rebate feels real (a $5 fee on a $100 bounty mints 5,000 MAD), which matters for adoption psychology when the market is thin.
- **Speculator sweeps are already throttled by the epoch cap, not the floor.** A whale washing $50k of fees into one 3.5M-token epoch pays ~$0.014 per token — 14× the floor — because the epoch cap forces price up with demand. The floor only binds in quiet epochs, where there is nothing to protect.
- **Do NOT use a rising floor (mini bonding curve).** It rewards whoever arrives first (at our volume: the washers and ourselves), punishes late real users with a worse rebate, and adds a parameter to defend. Demand-driven price rise through the auction does the same job honestly: price rises because people pay, not because the clock ticked.
- **Long-term value comes from the sinks, and they are already the design:** fixed 1B cap, 50% of every fee buys and burns (supply shrinks whenever there is usage — burn $250k/yr vs rebate $200k/yr at $10M GMV), bonds lock ~5% of GMV in MAD, and the 24-month refund guarantee means nobody's Genesis fees are trapped. A cheap entry with honest backing and shrinking supply is a better appreciation story than a high floor with no flow.
