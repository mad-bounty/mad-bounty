# MAD Bounty v2 — canonical specification

**Status: BUILT AND AUDITED (12-04, commit 8ec1a0e). Base Sepolia live; mainnet pending Stephen's sign-off.**
This file is the single source of truth for v2. Where any other document disagrees, this one wins.
Supporting evidence lives in `docs/proposals/` (tokenomics, verifier, research); superseded drafts are in
`docs/proposals/archive/`.

Built and tested: all v2 contracts (core, FeeRouter, 5 periphery) — root 287 + periphery 210 passing, fuzzed, IMD-audited (job 998c1b48, fixes in 8ec1a0e), deployed to Base Sepolia with 9/9 Sourcify exact_match. Token design: `docs/TOKENOMICS.md`.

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
| C5 | **No cancel after work exists; walk-away burns D** | `everSubmitted` blocks `cancel`/`refundExpired`; if the worker abandons a revision, D burns and the bounty reopens. Once anything was submitted, R never returns to the funder (decided 12-04, AUD-9: posting commits R) | stops "claim, submit, walk away" grief on revisions |
| C6 | **Store what happened** | `submittedAt`, `round`, `feePaid`, `reversed`, `abandonedBy`, `resolvedBy` (verdict / timeout / reverse) in storage; `round` + `noteHash` inside the verdict signatures | adapters and receipts read facts instead of guessing from events |
| C7 | **Separate funder** | `Params.funder`: the address whose money is escrowed, if not the caller. The funder signs an EIP-712 approval. | lets an agent post on behalf of its principal (a company wallet) and keeps reputation/allocation on whoever actually paid |
| C8 | **Verifier must belong to this core** | `post` reverts if the verifier contract reports a different `core()`, and (fail-closed, AUD-2 12-04) if it is a contract that is neither an adapter of this core nor an ERC-1271 wallet; EOAs and EIP-7702 accounts pass | stops a poster pointing a v2 bounty at a v1 adapter or any other contract that can never settle it (funds would only exit via silence-pays) |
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
  an appeal. `FeeRouter.onFee(id, funder, fee, reward, referrer)` has no subsidy parameter (removed with the subsidy).
- The fee split simply has one fewer line; the unpaid share stays in the reserve/buyback.
- Panel verifiers still work exactly as in v1: they're just unpaid by the protocol (posters can pay them inside
  the bounty or off-chain).
- What we lose: an incentive for third-party reviewers to exist. At today's ticket sizes the subsidy was
  1.5¢ per $1 bounty, so the practical loss is nil. Revisit with a verifier registry.
- Code impact: `SUB_BPS`/`SUB_CAP`/`claimSubsidy` removed from FeeRouter (decided: deleted, 20/20 tests).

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
6. ✓ Sepolia deploy (block 67373617, 9/9 Sourcify exact_match) + e2e sweep (187 pass) → IMD external audit (job 998c1b48, 1 Medium + 5 Low, 4 fixed, 2 accepted by design) → mainnet pending Stephen's sign-off.
7. SDK/MCP/ai-sdk/app/docs/manual sweep (REFUND is referenced in ~60 files; v1 docs keep it for history).

## 10. Open decisions

| # | question | recommendation |
|---|---|---|
| O-1 | ~~Keep the 10% referral share?~~ | **DECIDED: keep**, `referrer != funder` |
| O-2 | ~~Send the 0G note (§6)?~~ | **DECIDED: sent to Stephen 12-03** |
| O-3 | ~~Leave subsidy code in FeeRouter at 0, or delete it?~~ | **DECIDED: deleted** (20/20 tests) |

## 11. Pre-build gaps — DECIDED 12-03 (Stephen agreed all three)

| # | decision | status |
|---|---|---|
| G-1 | **Never-launch exit.** `sunset()` permissionless at `SUNSET_AT` = router deploy + 730 days if not launched. Allocation holders `claimRefund()` exactly `allocationOf × P0` USDC; the rest of the reserve (team-funded + referral-adjusted remainder) goes to ops; after sunset every fee goes to ops minus referral, and stray USDC can't inflate the refund pool. Launch and sunset are mutually exclusive. | **built** in `FeeRouter.sol`, tested (refund exact, too-early, post-sunset routing, no sunset after launch, invariant reaches both paths) |
| G-2 | **Admin surface.** `sink` (Genesis) is a constructor argument — its CREATE2 address — with no setter. `core` set once by the deployer. `ops` = treasury EOA 0x4a14…5aF7 (immutable). `feeAdmin` on the core = same EOA, `lowerFee` only. `mad` address on the core: set once by the deployer, only to the token Genesis deployed (checked via `Genesis.token()`). Team list immutable, published with the deploy. `onFee` refuses to book USDC that did not arrive (`Unbacked`). | **built** (sink/core/ops/backing); core-side `feeAdmin`/`mad` go in the v2 core |
| G-3 | **MAD caps.** `MAX_REWARD_MAD = 500,000e18` (= $1,000 at p₀); MAD deposit floor 10% of reward, no minimum. Token units, disclosed as such. | spec |

## 12. Spec details (closes the remaining build questions)

### 12.1 `Params` v2
```
verifier, claimAuthorizer, reward (uint96), deposit (uint96), workWindow, reviewWindow, openUntil,
specHash, encKey, verifierInit,                      // as v1 (rejectMode removed: always burn)
asset (enum USDC|MAD), funder (address, 0 = msg.sender), referrer (address, 0 = none), parentId (uint256, 0 = none)
```

### 12.2 Funder authorisation (C7)
- `funder == 0` or `== msg.sender`: pull from `msg.sender` (allowance to core), as v1.
- Otherwise the funder signs EIP-712 `FundPost(address poster, bytes32 paramsHash, uint256 nonce, uint256 deadline)`;
  `paramsHash = keccak256(abi.encode(params with funder zeroed))`. Per-funder nonce, one use. Core pulls
  `reward` from the funder via allowance (no permit dependency; USDC permit can be added in the SDK).
- The funder owns the money: `cancel`/`refundExpired` pay the **funder**; MADReceipts poster stats and the
  router allocation key on the **funder**; the poster (`msg.sender`) is recorded as `agent` for display.

### 12.3 Batch posting (C9)
- `postBatch(ParentSpec p, Params[] children)` → `parentId`. The parent is a label: `parents[id] = {funder,
  specHash, count}`, no escrow, no state machine.
- One `transferFrom` for Σ rewards, then each child gets its own vault (same as `post`). Children are ordinary
  bounties with `parentId` set; every child settles independently.
- Limits: ≤ 150 children per tx (gas), all children same `asset`, same `funder`, same `referrer`.
- `cancel` works per child. No batch-level cancel (the SDK loops).
- Gate leg C reads `parents[id].count ≥ 20` and Σ child rewards ≥ $500 from one external funder.

### 12.4 Revisions (C4) by verifier type
- Poster judges: verifier EOA calls `requestRevision(id, noteHash)` (or `requestRevisionWithSig`).
- Panel: m-of-n signatures over `Revise(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)`
  via the Panel adapter.
- Rule check: no revisions (the adapter never calls it; a rule passes or the permissionless reject fires).
- Guards: only from `Submitted`, `now ≤ deadline`, `round < 3`, `now + workWindow ≤ hardDeadline`.

### 12.5 Settlement order (USDC asset)
1. state → Paid, `resolvedBy`, `feePaid[id] = fee`.
2. vault → worker `reward − fee + deposit`; vault → router `fee`.
3. `try router.onFee(id, funder, fee, reward, referrer) {} catch {}` (gas cap 200k).
MAD asset: step 2 sends `fee` to `MAD.burn` (vault burns its own balance); no router call.

### 12.6 MADReceipts v2
Per address, split by asset: posted, paid, burned, cancelled, abandoned (as worker), reversed, judged / rejected
(as verifier), `usdcFeePaid`. Recorded from core storage (`resolvedBy`, `reversed`, `abandonedBy`, `asset`).
The reference scorer weights history by **USDC fee paid only**; MAD-asset history is shown, never weighted.

### 12.7 Genesis claims (aligns with the 1-month vest)
`claim()` opens at genesis; each holder's allocation unlocks linearly over 30 days; anything unclaimed 180 days
after genesis is burned (`sweep()`, permissionless). Unused allocation cap (10M − allocationTotal) burns at genesis.

### 12.8 Self-description + manual
`NAME() = "MAD Bounty"`, `VERSION() = "2.0.0"`, `TERMS()` rewritten for v2 (no REFUND, 10% deposit, revisions,
asset, funder, referrer). Frozen `site/manual/v2.txt`, sha256 pinned as `manualHash`; v1 manual untouched.

### 12.9 v1 alongside v2
v1 core + adapters stay live forever (immutable); nothing migrates. SDK/MCP/explorer/app read both cores, show the
core version on every bounty, and **post to v2 by default** once it is on mainnet. Docs keep v1 REFUND text only in
a "v1 (legacy)" section.

**Spec status: COMPLETE AND DEPLOYED.** Sepolia live at commit 8ec1a0e. Remaining before mainnet: Stephen's deploy signature and manual freeze (token contracts — Task 1 of the mainnet sprint).
