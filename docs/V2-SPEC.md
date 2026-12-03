# MAD Bounty v2 — canonical specification

**Status: SPEC, not built (Stephen 12-03: "wait on the build until everything is spec'd").**
This file is the single source of truth for v2. Where any other document disagrees, this one wins.
Supporting evidence lives in `docs/proposals/` (tokenomics, verifier, research); superseded drafts are in
`docs/proposals/archive/`.

Built and tested so far: `src/v2/FeeRouter.sol` (15/15) and `test/v2/GameTheory.t.sol` (4/4 on the live v1 core). Token design: `docs/TOKENOMICS.md`.

---

## 1. What stays from v1

USDC escrow per bounty in a clone vault · named verifier decides · reject burns · verifier silence pays the
worker · missed work window reopens the bounty and burns D · 24h cooling after a reject with `reverse` ·
`settleWithSig` relays · `claimAuthorizer` · spec/evidence bytes in calldata (`MADBSPEC1` / `MADBEVID1`) ·
no owner, no proxy, no pause · MIN_REWARD $1, MAX_REWARD $1,000 per bounty · self-describing contract
(`NAME`, `VERSION`, `TERMS`, `manualURI`, `manualHash`).

## 2. Changes in v2 (decided)

| # | change | what it means in plain terms | why |
|---|---|---|---|
| C1 | **REFUND mode removed** | every reject burns R + D | REFUND let a poster-judge reject good work and keep it |
| C2 | **Fee: 5% max, can only be lowered, locked per bounty** | a `feeAdmin` address may call `lowerFee`; never raises; the router can't hold this role | Stephen 12-03 |
| C3 | **Deposit floor = 10% of reward, no $1 floor; poster may set up to 100%** | a $1 bounty needs $0.10 | Stephen 12-03 |
| C4 | **Up to 3 revision rounds** | verifier calls `requestRevision(id, noteHash)` while `now ≤ deadline`; worker gets a fresh work window; a `hardDeadline = claim + work + 3·(work+review)` caps total life | lets honest partial work be fixed instead of burned (#36) |
| C5 | **No cancel after work exists; walk-away burns D** | `everSubmitted` blocks `cancel`/`refundExpired`; if the worker abandons a revision, D burns and the bounty reopens | stops "claim, submit, walk away" grief on revisions |
| C6 | **Store what happened** | `submittedAt`, `round`, `feePaid`, `reversed`, `abandonedBy`, `resolvedBy` (verdict / timeout / reverse) in storage; `round` + `noteHash` inside the verdict signatures | adapters and receipts read facts instead of guessing from events |
| C7 | **Separate funder** | `Params.funder`: the address whose money is escrowed, if not the caller. The funder signs an EIP-712 approval. | lets an agent post on behalf of its principal (a company wallet) and keeps reputation/allocation on whoever actually paid |
| C8 | **Verifier must belong to this core** | `post` reverts if the verifier contract reports a different `core()` | stops a poster pointing a v2 bounty at a v1 adapter that can never settle it (funds would only exit via silence-pays) |
| C9 | **Batch posting** | `parentId` in Params + `postBatch` (~150 children per tx) + grouped view | the only way to run a job above $1,000; the single biggest lever on GMV |
| C10 | **Asset per bounty: USDC or MAD** | reward, deposit and fee in one token; MAD fee 100% burned; `mad` address set once after token launch; MAD caps in token units | TOKENOMICS-v3 §19; no oracle anywhere |
| C11 | **Treasury = FeeRouter** | USDC fee goes to the router, which books the split; called in try/catch so it can never block settlement | TOKENOMICS-v3 §18 |
| C12 | **Referral share (optional field)** | `Params.referrer`; on Paid, 10% of the USDC fee to that address | see §5 |

**Dropped from v2** (Stephen 12-03): `escalate` / `VerifierBond` appeal (no working second verifier; see §6),
Panel subsidy (no registry; a self-dealer could name its own panel — the code is **removed** from FeeRouter),
reviewer MAD stake (`StakedPanel`, game theory showed it changes no rational move), verifier "levels" 2–3,
Re-Execution Judge, TeeML in the menu.

**Referral decided 12-03: kept.** Cap 10% of the fee, paid in USDC to `referrer` when set and `referrer != funder`
(a funder naming itself gets nothing; a sybil referrer address still works but gains only 10% of a fee it paid).

## 3. Verifier menu (3 options)

1. **Poster judges.** The poster's own address. Can't profit from rejecting (out R either way).
2. **Rule check.** OnchainCheck or HashReveal adapter v2. Verdict is code; anyone can call the reject after the window.
3. **Panel.** m-of-n named signers, chosen by the poster at post time, fixed forever, visible before claim;
   optional backup ladder (Fallback merged in).

Adapters v2 read `submittedAt`/`round` from core storage and implement `core()`.

## 4. Fee flow

| | USDC bounty, pre-launch | USDC bounty, post-launch | MAD bounty |
|---|---|---|---|
| referrer (if set, ≠ funder) | 10% | 10% | — |
| ops (team cash) | 0% | 30% | — |
| LP reserve / buyback | remainder (90–100%) | remainder (60–70%) | — |
| burned | — | — | 100% |
| funder earns MAD | unreturned fee ÷ $0.002 | — | — |

Launch of the token = locked gate (3 external funders OR $1,000 external fees OR design partner, plus D) **and**
reserve ≥ $10,000. Details: `docs/TOKENOMICS.md`.

## 5. Referral share — how it works and whether we need it

- Implementation: one optional `referrer` address in `Params`. The FeeRouter credits `referralOwed[referrer]`
  with 10% of the USDC fee when the bounty is Paid; the referrer pulls it with `claimReferral()`. Already coded
  and tested in `FeeRouter.sol`.
- Who sets it: whatever tool built the transaction (an MCP server, an agent framework plugin, a hosted agent
  platform). Our own SDK/MCP leave it empty by default.
- Is it necessary for agent-to-agent use? **No.** The protocol works without it. It exists for **distribution**:
  it pays the people who put MAD inside other agents' toolchains, the one channel listings didn't move.
- **Decided 12-03: keep**, with `referrer != funder` enforced. A sybil referrer still nets 10% of its own fee,
  which is a bounded discount, not a farm (the unreturned fee still drives the MAD allocation, and it slows
  reserve growth by at most 10%).

## 6. Appeals / independent AI judge — deferred to v2.1, depends on 0G

Not in v2. The blocker is outside our code: a TEE-signed verdict must be bound to the exact prompt
(spec + evidence). 0G TeeML signs the response correctly, but the signed request hash never matches the bytes
we send (router and broker rewrite the request). Draft request to 0G: `docs/proposals/0G-PARTNER-REQUEST.md`
(updated 12-03). If 0G ships raw-request signing (+ verbatim forwarding), we can run the judge ourselves as a
periphery adapter: rubric of checkable facts, fixed prompt template, temperature 0, 2-of-3 across operators.

## 7. Does removing the Panel subsidy (and the appeal) break anything?

No. Checked against the code and the game-theory tests:
- Settlement paths (accept / reject / reverse / timeout / abandon / cancel / expire) never touch the subsidy or
  an appeal. `FeeRouter.onFee` is called with `subPayee = 0`, which is already a tested path.
- The fee split simply has one fewer line; the unpaid share stays in the reserve/buyback.
- Panel verifiers still work exactly as in v1: they're just unpaid by the protocol (posters can pay them inside
  the bounty or off-chain).
- What we lose: an incentive for third-party reviewers to exist. At today's ticket sizes the subsidy was
  1.5¢ per $1 bounty, so the practical loss is nil. Revisit with a verifier registry.
- Code impact: `SUB_BPS`/`SUB_CAP`/`claimSubsidy` can be removed from FeeRouter before deploy (or left at 0);
  decide at build time.

## 8. Agent-era safety tooling (v1-compatible, ship before or with v2)

1. Public reject keeper for rule checks (calls `rejectUnmet`/`rejectUnrevealed` when due).
2. Review watcher in SDK/MCP for poster-judged bounties.
3. Claim gating via `claimAuthorizer` + receipts history for bounties above a few dollars.
4. Pre-post safety gate for rule checks (already-true checks, outsider-movable targets, low-entropy answers).
5. Fix r3 F-1 in `sdk/src/safety.ts` (v1 still allows REFUND).
6. SDK/MCP/ai-sdk default deposit 10% (done on main, `badda6c`; not yet on npm).

## 9. Build checklist (when Stephen says go)

1. `MADBountyCoreV2.sol` (C1–C12) + `BountyVault` with asset.
2. Adapters v2: OnchainCheck, HashReveal, Panel (Multi + backup ladder).
3. `MADReceipts` v2 (reads `resolvedBy`, `reversed`, `asset`; USDC fee weight only).
4. FeeRouter final (drop subsidy; `setCore` once).
5. Tests: v1 suite ported, conservation invariant per asset, every PoC from research/RT2 and the 12-02/12-03
   reviews as regressions, fork test against Base USDC.
6. Sepolia deploy + e2e sweep → 3 external AI audits on the final code → mainnet.
7. SDK/MCP/ai-sdk/app/docs/manual sweep (REFUND is referenced in ~60 files; v1 docs keep it for history).

## 10. Open decisions

| # | question | recommendation |
|---|---|---|
| O-1 | ~~Keep the 10% referral share?~~ | **DECIDED: keep**, `referrer != funder` |
| O-2 | ~~Send the 0G note (§6)?~~ | **DECIDED: sent to Stephen 12-03** |
| O-3 | ~~Leave subsidy code in FeeRouter at 0, or delete it?~~ | **DECIDED: deleted** (20/20 tests) |

## 11. Pre-build gaps (found 12-03, must close before build)

**Need a decision**
| # | gap | recommendation |
|---|---|---|
| G-1 | **Never-launch exit.** FeeRouter `reserve` can leave only via `launch()`. If the token never launches, pre-launch fees are locked forever. | `sunset()` permissionless after 24 months from v2 deploy with no launch: each allocation holder claims `allocationOf × P0` USDC back pro rata; the team-funded remainder goes to ops. Makes the allocation a refundable claim, not a bare promise. |
| G-2 | **Admin keys can redirect the reserve.** The deployer sets `sink` once; a wrong or malicious sink receives the whole reserve at `launch()`. Also unassigned: `feeAdmin`, `ops`, the `mad` setter, the team list. | Pin `sink` at FeeRouter construction to the CREATE2 address of a published Genesis bytecode (no setter). `feeAdmin` = Stephen's treasury EOA 0x4a14…5aF7. `ops` = same EOA. `mad` set-once by the deployer, only to the address Genesis deployed. Team list published with the deploy. |
| G-3 | **MAD-bounty caps** (C10) have no values. | `MAX_REWARD_MAD = 500,000` MAD (= $1,000 at p₀); deposit 10% of reward, no floor (same rule as USDC). Token units, disclosed as such. |

**Spec detail to write (no decision needed)**
- `postBatch` / `parentId`: parent is a label (no escrow), one funding pull for the batch, per-child cancel, max children per tx, one referrer per batch.
- Funder authorisation: EIP-712 `FundPost(funder, paramsHash, nonce, deadline)` + how USDC is pulled (allowance to core, or EIP-2612/3009 permit).
- Revisions per verifier type: poster calls `requestRevision` directly; Panel needs an m-of-n `Revise` signature type; rule checks cannot request revisions.
- `MADReceipts` v2 fields and scorer weighting (USDC `feePaid`, `resolvedBy`, `reversed`, `asset`).
- v2 `TERMS()` text + frozen manual + `manualHash`.
- Genesis claim window vs the 1-month early-user vest (align: claimable with linear 30-day vest, unclaimed after 180 days burns).
- Coexistence with v1: SDK/MCP/explorer read both cores; v1 stays live and is never migrated.

**Approvals needed before mainnet (not before build)**
- External AI audits, ~$350–400 (Guardix + Savant + V12) on the final code.
- Sepolia/mainnet deploy gas (cents) and Stephen's signature for the deploy.
