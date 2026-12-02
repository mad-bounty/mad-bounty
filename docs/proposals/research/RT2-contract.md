# RT2 — red team of the v2 core deltas

Scope: `V2-TOKEN-UNIFIED-REDO.md` §5.1 and §6 (state machine + revise rounds, bond asset, FeeSink `onFee`,
registry-enforced REFUND, `Reversed` in storage, level-gated reward cap, `noteHash` in typehashes) against the
**unmodified v1 core** (`src/MADBountyCore.sol`, live at `0xa2Be…f850`) and the **unmodified adapters**
(`periphery/src/*`, all 5 already deployed). Nothing in `src/` or `periphery/src/` was touched.

Method: read the v2 spec and the v1 state machine side by side; for each new transition, ask what invariant of
the old one it breaks, then try to prove it. Six proofs are in `test/redo/rt2/RT2.t.sol`; they pass against the
real core and the real `HashRevealVerifier` / `FallbackVerifier`:

```
~/.foundry/bin/forge test --match-path 'test/redo/rt2/*' -vv
→ Ran 3 test suites: 6 tests passed, 0 failed, 0 skipped
```

`test/redo/*` as a whole: **28 passed, 0 failed** (22 pre-existing + 6 new).

---

## 0. Verdict

The v2 core as specified cannot ship. Two of the new transitions lose money under ordinary use — one freezes
the escrow, one hands a poster free work while bypassing the gate that the entire v2 rationale is built on
(§6.3). A third defect is a derivation bug in code that already exists and is deployed: `AdapterBase._submittedAt`
is correct in v1 only because v1 has exactly one submission round, and `Revising` removes that precondition.
Two more claims in §5.1/§6.3 do not survive contact with the code: `try/catch` around `onFee` does not make fee
accounting un-starveable (it makes it *permanently* losable, by the caller's gas choice), and a registry-read
verifier level is not an on-chain-enforceable independence proof.

| # | severity | finding | proven |
|---|---|---|---|
| C-1 | **Critical** | `Revising` has no exit: worker abandonment freezes `R + D` forever | — (code read) |
| H-1 | **High** | `withdrawWhileRevising` → `cancel`/`refundExpired` = free partial work, no verdict, no level gate | — (code read) |
| H-2 | **High** | stale `extended` makes `_submittedAt` jump back one review window → instant reject in round 2+ | ✅ `test_RT2_A2`, `A3` |
| H-3 | **High** | `requestRevision` has no deadline gate → verifier can never be timed out; 7-month lock | — (code read) |
| H-4 | **High** | FeeSink credit is decided by the *caller's* gas and is unrecoverable once skipped | ✅ `test_RT2_B1`, `B2` |
| H-5 | **High** | the REFUND gate is not on-chain enforceable; registry control is an admin key or worthless | — (analysis) |
| M-1 | Medium | MAD bond is under-collateralised by construction (up-only `p`), and the discount prices the token amount | — |
| M-2 | Medium | `feeBpsOf[id] - 150` underflows once the fee ratchet drops below 150 bps → accept path bricks | ✅ `test_RT2_C1` |
| M-3 | Medium | `BountyVault` and `owed` are single-asset; a MAD deposit cannot be escrowed, refunded or burned | — |
| M-4 | Medium | level-gated reward cap: read from a mutable registry, unlocked by the poster's own choice | — |
| M-5 | Medium | revision counter / life-bound bookkeeping is off by one window; 3 rounds is 92 days at max windows | — |
| L-1…L-7 | Low/Info | `noteHash` does not cover adapter verdicts; no `round` in typehashes; receipts reset reputation; `parent()` is forgeable; v2 needs new adapters; `onFee` cannot call the core; `lowerFee` goes dead | — |

---

## C-1 — `Revising` is an exit-less state; worker abandonment freezes the escrow forever

**Where.** §6.1 adds `Submitted → Revising` on `requestRevision` and only two ways out: the worker `submit`s
again, or the worker calls `withdrawWhileRevising`. Every existing escape hatch is gated on a state that is no
longer reachable:

| function | requires (v1, unchanged) |
|---|---|
| `payOnTimeout` (305) | `state == Submitted` |
| `reclaimAbandoned` (264) | `state == Claimed` |
| `finalizeReject` (313) | `state == Rejected` |
| `cancel` (202) / `refundExpired` (212) | `state == Open` |

So in `Revising` the only caller who can move the bounty at all is the worker. The proposal says "if the
worker does nothing before the new deadline: the same abandonment path as v1" — **that path does not exist in
`Revising`.** The v1 abandonment path is `reclaimAbandoned`, which requires `Claimed`.

**Impact.** `R` (up to the cap) and `D` are permanently escrowed in a vault clone that only this core can move.
No admin, no pause, no upgrade — that is the point of the system, so there is nothing to do about it after the
fact. Trigger is *ordinary*: a worker who is asked for a third revision and gives up (or loses the key) bricks
the poster's reward permanently. The poster's only recourse is to post again with new capital.

**Fix (spec).** Add both, they are not redundant:

1. `reclaimRevising(id)`: `state == Revising && block.timestamp > deadline` → burn `D`, `worker = 0`,
   `state = Open`, emit `Abandoned`. (Permissionless, mirrors `reclaimAbandoned`.)
2. Make `Revising` a *sub-state* of `Claimed` rather than a sibling. Cheapest correct version: keep
   `state = Claimed` and add `bool revising` + `uint8 revisions`; `submit` accepts `Claimed`, `requestRevision`
   sets `revising = true` and resets the deadline. Then `reclaimAbandoned`, `payOnTimeout` and every existing
   guard keep working verbatim, adapters keep working, and the whole class of "new state, old guards" bugs
   disappears. This is the change I would actually make.

---

## H-1 — `withdrawWhileRevising` + `cancel` = free partial work with no verdict and no level gate

**Where.** §6.1: `withdrawWhileRevising` returns `D` and sets `state = Open`. `cancel` (agent, `Open`) and
`refundExpired` (anyone, `Open` past `openUntil`) both return the full `R` to the agent.

**Mechanism.** The proposal's analysis is one-sided: "the worker gains nothing by doing it … so it is never a
lever against the poster." True — and irrelevant, because the *poster* gains. A poster who is his own verifier
(level 0, all 46 live bounties today) can:

1. post with `rejectMode = Burn` (the only mode a level-0 verifier is allowed) — no `R` at risk from a reject;
2. let the worker submit real, publicly visible work (repo, doc, deployed contract — the deliverable is public
   by nature; the on-chain `evidenceHash` is only the pointer);
3. `requestRevision(id, "do X too")` — costs one tx, nothing else;
4. the worker's rational move is to withdraw rather than sink more effort into a verifier who will not accept;
5. `cancel(id)` → `R` back in full. Zero fee, zero deposit burned.

This is free iterative work extraction, and it **bypasses the level-1 REFUND gate entirely** — no verdict is
ever rendered, so §6.3's core-enforced check never runs. It is strictly cheaper than the reject path (which at
level 1 costs the poster the burned `D`… no, costs the *worker* the deposit; the poster's cost is 0 either way)
and it needs no independent verifier at all. Combined with H-3 (the verifier can hold the bounty for 7 months),
the worker's only two exits are "sink more work" and "walk away and let him cancel" — and the second one is
what the poster wants.

**Fix (spec).** Once work has been submitted, `R` must not be returnable to the poster without a verdict.
Add `bool everSubmitted`; set it in `submit`. Then:

- `cancel(id)` requires `!everSubmitted`;
- `refundExpired(id)` requires `!everSubmitted`;
- `withdrawWhileRevising` sets `state = Rejected` with `rejectMode` forced to `Burn` for the reward, i.e. the
  worker keeps `D` **and** the bounty goes to a terminal state where `R` can only burn or pay the worker —
  never return to the poster. ("Walk away with the deposit" is the honest version of the incentive.)

---

## H-2 — a stale `extended` flag moves the derived submission time backwards by one review window

**Where.** `AdapterBase._submittedAt` (periphery/src/AdapterBase.sol:100):

```solidity
return uint256(b.deadline) - uint256(b.reviewWindow) * (b.extended ? 2 : 1);
```

Used to gate: `HashRevealVerifier.rejectUnrevealed` (:75), `OnchainCheckVerifier.rejectUnmet` (:98),
`TeeMLVerifier` (:270), `FallbackVerifier.activeFrom`. Four of the five deployed adapters.

**Why it is correct in v1.** `extendReview` is callable once, only while `Submitted`, and `Submitted` is
terminal in v1 (`_settle` → Paid/Rejected; `payOnTimeout` → Paid). So `extended == true` can only ever be true
in the same round in which the deadline was extended. The formula has exactly one round to be right about.

**Why v2 breaks it.** `extended` is a per-bounty bool, but v2 introduces rounds. If the verifier extends review
in round 1, `extended` stays true forever; round 2's `submit` sets `deadline = now + reviewWindow` and nothing
resets the flag, so

```
_submittedAt = (now + reviewWindow) - 2*reviewWindow = now - reviewWindow
```

one whole review window in the past. `reviewWindow` may be up to `MAX_REVIEW = 30 days`; `MIN_REVIEW = 12h`.

**Proof** (`test_RT2_A2`). Round 1 submit → `extendReview` → round-2 submit written into storage at the exact
layout the v2 machine produces (`vm.store`, since v1 cannot reach it):

```
real submission time     : 1700000000
adapter says submittedAt : 1699913600     (−86,400s = −1 review window)
rejectUnrevealed(id, "") → succeeds with zero elapsed review time
worker balance 999e6 (deposit burned), state Rejected
```

`test_RT2_A3` shows the same shift on `FallbackVerifier`: signers 1 and 2 are armed at t=0 of the round
(`activeFrom(id,2) <= block.timestamp`), so a colluding last-resort signer pre-empts the primary.

**Impact.** Every worker who does not resubmit *instantly* can be rejected in round 2+ before his reveal /
proof / check window has run, with `D` burned and `R` to the poster (REFUND) or burned (BURN). It hands the
verifier the exact power the adapters were built to remove (audit C-01/C-02): a rule-checked bounty becomes an
unconditional reject. `HashReveal` is the worst case — the honest worker must submit the evidence hash and then
reveal, and the reveal window has *already* elapsed at the moment of submission.

**Fix (spec).** Stop deriving time; **store `submittedAt` in the `Bounty` struct** and set it in `submit`. Every
adapter then reads a fact instead of an inference (`_submittedAt(id) => core.submittedAt(id)`), and the whole
class of arithmetic-from-deadline bugs is gone for free in the next core. If the struct must not grow, the
minimum viable fix is `uint8 extRound` (the round in which the extension was taken) and
`_submittedAt = deadline - reviewWindow * (extRound == b.revisions + 1 ? 2 : 1)` — but every adapter must then
also be redeployed (they will be anyway, see L-5).

---

## H-3 — `requestRevision` has no deadline gate, so a verifier can never be timed out

**Where.** §6.1 defines `requestRevision(id, reasonHash)`: verifier-only, from `Submitted`. It does not say it
must be *before* `deadline`. The existing `_settle` checks `block.timestamp > b.deadline → TooLate` (368);
a revision request that resets `deadline = now + workWindow` has no such check.

**Mechanism.** `payOnTimeout` (305) is permissionless and pays the worker when the verifier is silent. A
verifier who intends to reject does not need to be timely: at any point before `payOnTimeout` lands, it can
call `requestRevision` — a `Submitted` state is all it needs — which resets the clock. It cannot lose that
race for the same reason it wins every other one: it is the party racing, and it can outbid. Repeat three
times, then reject. The worker's escrowed `R + D` is held for

```
3 × (workWindow + reviewWindow) + reviewWindow ≈ 3×(30d + 30d) + 30d = 210 days
```

at the parameter maxima, for a $1 bond. §6.1's claim that revisions "cannot be used to run out a worker's
patience for free — each round costs the verifier a signed reason" is not a cost: a signature is free, and the
reason is never read on-chain.

**Fix (spec).**

1. `requestRevision` reverts if `block.timestamp > b.deadline` (i.e. it races `payOnTimeout` on equal terms and
   loses once the deadline passes) — this alone restores the v1 silence guard, which is the single most
   important property the adapters rely on.
2. In addition, fix a whole-bounty budget at `claim`: `hardDeadline = claimTime + workWindow + 3*(workWindow +
   reviewWindow)`, and require `now + workWindow <= hardDeadline` for a revision. Without this, "bounded by
   3×(work+review)" is true only because `openUntil` is ignored — the bound is 7 months, not a *bound a poster
   can price*.
3. Consider pricing the rounds: each `requestRevision` moves a slice of `D` from the worker's bond into a
   "shown effort" credit; that makes a serial-revision poster pay for the worker's time, which is the actual
   asymmetry here.

---

## H-4 — the FeeSink hook makes the fee *credit* caller-gas-determined and permanently unrecoverable

**Where.** §5.1:

```solidity
try IFeeSink(treasury).onFee(id, fee, uint8(b.bondAsset)) {} catch {}
```

placed "in `_accept`, after moving USDC".

Three separate problems, all consequences of the fee USDC moving *unconditionally* while the credit move is
*failable and one-shot*:

**(a) The caller chooses how much gas the sink gets.** EIP-150 forwards at most `63/64` of the remaining gas.
The caller of `payOnTimeout` / `settle` / `finalizeReject` — permissionless, remember — picks the tx gas limit.
Set it so that the sink starts but cannot finish, and the catch swallows the failure while the settlement
completes on the 1/64 residue. `test_RT2_B1`:

```
accept{gas: 1e6}   → moved 5e5, credited 5e5   (sink has room)
accept{gas: 160k}  → moved 12e5 total, credited still 5e5   (fee #2 transferred, never booked)
```

**(b) There is no retry.** `state` is already `Paid`; `onFee` cannot be re-entered. In v1 the equivalent
failure mode (`_pay` → `owed`) is explicitly recoverable (`withdraw`, `retryBurn`). Here the loss is silent and
final. `test_RT2_B2` shows a sink that always reverts: USDC arrives, nothing is booked, no event, no revert.

**(c) The books diverge.** `_pay(id, b, treasury, fee)` credits `owed[id][treasury]` when the vault transfer
fails (line 396) — the router gets *no* USDC, yet `onFee` is still called and (if it works) books a fee it never
received. Emission budget `F_e` then exceeds cash. Conversely when `onFee` fails, the router holds USDC with no
credit. Either way §4.4's `F_e = fees paid into FeeRouter during epoch e` is not a quantity the contract knows.

**Who benefits, and why it matters more than it looks.** Starving the sink suppresses the poster's and worker's
emission credit for that bounty (they paid, they get nothing) and depresses `F_e` for everyone in the epoch. It
costs the attacker one transaction at a gas price they were going to pay anyway. In a design whose *entire*
issuance base is "fee paid", a permissionless path that lets any third party erase a fee from the accounting is
a first-order defect, not a robustness nicety. The `try/catch` was added so a broken sink cannot stall a
settlement — it does achieve that (`test_RT2_B2`: no revert), at the cost of making the accounting optional.

**Fix (spec).**

1. **Do not let the hook be authoritative.** The credit must be *derivable from core storage*:
   `FeeRouter.credit(id)` recomputes `reward × feePaid[id] / 1e4` for `state == Paid`, is `nonReentrant`-free,
   idempotent (`credited[id]`), permissionless and callable at any time. R2 §4 already proved this is exact.
   Then `onFee` is a convenience for same-tx routing, and a starved or reverting hook costs nothing.
2. If the hook stays: cap it explicitly — `try IFeeSink(treasury).onFee{gas: 200_000}(...)` — so the outer call
   cannot be drained, record `bool feeRouted[id]` so a keeper can retry, and call `onFee` **only when the USDC
   transfer succeeded** (`_pay` must return the bool).
3. Order: write `state` first (v1 does), move USDC, then hook, and document that the hook must not call the
   core (see L-6).
4. Store `uint256 feePaid[id]` in the struct (the charged fee, after the MAD discount). Receipts, emission and
   `MADReceipts.earned` all currently re-derive it from `feeBpsOf` and get it wrong for MAD bonds (L-3).

---

## H-5 — the registry-enforced REFUND gate cannot be enforced on-chain

§6.3: "The core, not the app, enforces `rejectMode == Refund ⇒ registry.level(verifier) >= 1`." Three things
break that sentence.

**(a) It has to be an admin key, or it is worthless.** The registry must answer "is this adapter allowlisted
**and** does the per-bounty config pass `sdk.assessBounty`". The second half is an SDK call, not a predicate.
So `level()` is an *opinion* written into storage by someone. Two options, both bad:

- immutable, fixed at deploy → the CONFIG half can never be evaluated, so the level degrades to "the address is
  one of four known adapters", which is exactly what the poster already chooses;
- mutable → §6.5's "no owner, no proxy, no pause, no upgrade" is false in the only place it matters, because
  the registry is now an admin lever over who may take money out of an immutable escrow. And it is a live
  revert-DoS on `post`/`finalizeReject` (H-5c).

**(b) The F-1 chain survives the gate.** Audit r3 F-1: the poster writes each bounty's adapter config. With
`HashReveal`, commit to junk bytes you cannot open → per F-1c the REFUND reject then requires the opening, so
that particular attack is closed. But with `OnchainCheck` the poster picks the target and the expected result
hash; with `TeeML` he picks the prompt template and, per the 0G finding, a request-binding gap means anyone can
ask the enclave for "ACCEPT". In REFUND mode the payoff for a bad config is now *full* `R` plus the work
(`refunded` returns `R` to the agent while `D` burns), and the on-chain gate says "level 1, all good". Level 1
plus a poster-chosen config is not independence — it is the poster's own verdict wearing an adapter's address.

**(c) Time of check.** If `level()` is read at `finalizeReject` (24h+ after the reject) and at `post`, the two
can differ. A poster posts a $1,000 REFUND bounty with a level-1 verifier; the verifier is delisted before
finalisation; the reject now cannot finalise as REFUND — but it also cannot finalise as BURN without changing
the bounty's terms. Either the call reverts (funds frozen until the level comes back — C-1 class) or the mode
silently flips (the poster's `R` burns when he was promised a refund). Neither is acceptable in a system with
no upgrade path.

**Fix (spec).**

1. Resolve the REFUND mode **at post**, into a per-bounty bool (`refundAllowed`, locked like `feeBpsOf`), and
   never read the registry again. Determinism first; the poster chose the verifier, so a stale-but-locked
   answer is at least an answer he accepted.
2. Make the on-chain half *actually* on-chain: the core holds an **immutable allowlist** (constructor
   `address[4]`), and level 1 = "verifier ∈ allowlist". Say out loud in the docs that this is
   "best-effort-independent, config not verified" and stop calling it enforced independence.
3. Gate REFUND on something the core *can* verify and that costs the poster when he is wrong — the clean one is
   §6.3's own level 2/3 only, or a verifier bond `>= R` held in-core and slashed on a proven bad reject. If
   neither is in v2, the honest v2 is: **REFUND mode does not exist in the core; reject always burns.** That is
   v1's behaviour, it is why the seed bounties use BURN, and it removes the entire finding.
4. Whatever the answer, `post` must not revert when the registry is broken: wrap the read, default to level 0,
   or read a locked bool (fix 1 already does this).

---

## M-1 — the MAD bond is under-collateralised by construction, and the discount prices tokens not dollars

`amount = minDeposit(R) * 1e18 / refPrice()`, `refPrice` is *up-only*. Then `amount` tokens are worth
`amount × market`, and `p >= market` always, so at claim time the bond is worth at most `minDeposit(R)` and
after any appreciation it is worth `minDeposit(R) × market / p` — i.e. the bond shrinks permanently in USD
terms as `p` ratchets up. A 10× run (5 epochs at the 2× step) leaves every future MAD bond worth 10% of the
intended collateral, forever, with no way back down. The doc's framing ("manipulation can make a bond bigger,
never smaller") is true per-claim and false over time: the ratchet is one-way against the bond holder's
counterparty.

Consequences: (i) a poster who opts into `allowMadBond` is accepting a `D` that deters junk work at 10% of the
advertised rate — the deposit's whole purpose; (ii) the 350 bps discount is granted on the *token* amount, so a
worker whose bond is worth $0.10 still gets the discount meant for a $1 bond; (iii) `D` burned on
Abandoned/Rejected destroys fewer dollars than the USDC path, which makes abandonment cheaper — the opposite of
the intended direction.

Also arithmetic: `minDeposit * 1e18 / p` truncates. With `p` large, it yields 0, `_pull` returns early on
`amt == 0` (line 405), and the worker gets a 350 bps discount on a **zero** bond. "1-wei-bond evasion is
impossible" is false in the limit.

**The `refPrice()` read itself.** Three properties to pin, because this is a brand-new external dependency
from an immutable core into a token-side contract:

- *Reentrancy.* Declare it `view` in the interface so solc emits `STATICCALL`. If the interface is non-view the
  call is a plain `CALL`, the minter controls execution inside `claim` — and although `claim` is `nonReentrant`
  (so it cannot re-enter the core), it can consume gas, and it can call anything else in the system (a DEX, the
  `claimAuthorizer`). `STATICCALL` removes the class.
- *Broken minter.* A reverting or gas-burning `refPrice()` bricks `claim` for every `allowMadBond` bounty while
  leaving the USDC path intact — acceptable, but it must be a `try/catch` that **falls back to "MAD bonding
  unavailable"** rather than reverting, otherwise a broken minter is a post-level DoS on the poster's own bounty.
- *Who can move `p`.* `p` is the bond price. If the minter is a proxy, upgradeable, or has any setter, its
  controller can set `p` to anything and the bond becomes arbitrary — including ~0. The core is immutable; it
  must only ever read a minter that is itself immutable and has no price setter. Pin that in the constructor
  docs and in the deploy checklist, because it cannot be checked on-chain.

**Fix (spec).** Ceil-divide (`(D*1e18 + p - 1)/p`), require `amount >= MIN_MAD_BOND` and a `D` floor, and price
the bond in USD at accept: `bondUsd = amount * min(p, marketTwap) / 1e18 >= minDeposit(R)` — but that
reintroduces the oracle the design is proud of avoiding. The honest alternative: **the discount is earned by
locking the bond for the bounty's life, and the amount is recomputed if `p` moves** — or simpler, drop the
discount (it is 30% of gross revenue traded for a demand signal, §11 Q3) and keep only the bond. If the bond
stays, cap `p`'s growth relative to the bond, or express the bond in a *fixed* token amount set by a protocol
constant rather than a live `refPrice()` read.

---

## M-2 — `feeBpsOf[id] - 150` underflows once the ratchet drops below 150 bps

§6.2: `feeBps at accept = asset == MAD ? feeBpsOf[id] - 150 : feeBpsOf[id]`. `feeBps` is down-only and can go
to 0 (`lowerFee` has no floor, line 174). At `feeBpsOf[id] < 150` the subtraction panics, so `_accept` reverts
— and `_accept` is on **every** paying path: `settle`, `payOnTimeout`, `reverse`, `payOnTimeout` inside any
adapter's silent path. The bounty can then only leave via reject. Proven in `test_RT2_C1` (`discount(100)`
reverts with the arithmetic panic).

Fix: `uint256 bps = feeBpsOf[id]; uint256 fee = bps > 150 ? bps - 150 : 0;` and pin `MIN_FEE_BPS >= 150` in
`lowerFee` if the discount is meant to be a constant delta. One line each, but it is a fund-freeze if missed.

---

## M-3 — the vault and the `owed` ledger are single-asset

`BountyVault` has one immutable `IERC20 token` and one `send(to, amount)` (src/MADBountyCore.sol:23–38).
`claim` pulls `D` in that token; `finalizeReject`/`_burn` push `D` out in that token. A MAD deposit cannot
physically sit in a USDC vault, so §6.2 needs a second asset path that the spec does not mention. Worse if it
is bolted on: `owed[id][to]` is a single `uint256` (line 125). A MAD-bonded accept has the worker owed
`R - fee` **USDC** and `D` **MAD** in the same `id`; `withdraw(id)` would send the sum in one token, minting
value out of the other side of the vault. The `retryBurn` path (`owed[id][BURN]`) has the same collision.

**Fix (spec).** Either (a) a second vault clone per bounty (`vaultMad`) created only when `allowMadBond`, with
its own `_burn`/`_pay`/`owed` namespace — cheapest and preserves "one frozen token touches one bounty" — or
(b) `owed[id][asset][to]` and `BountyVault.send(asset, to, amt)`. Do not put both assets in one vault without
(b); the accounting invariant "a vault holds exactly what its bounty owes" is the only thing making the
`owed` fallback safe.

---

## M-4 — the level-gated reward cap raises the blast radius instead of pricing it

§6.6: `reward <= 1,000` at level 0–1, `<= 25,000` at level 2–3. Three issues:

1. **The level is read at `post`, from a mutable registry** (H-5). The tier that unlocks 25× the damage is a
   value the poster *selects* by choosing the verifier, and it can change before the verdict.
2. **Level 2 is "a public oracle with a bond the poster does not control".** A UMA-style adapter is permissionless:
   the poster can be the asserter, bond his own USDC, and dispute his own assertion. The core cannot tell that
   adapter apart from a real oracle. So `$25,000` is reachable by a poster-controlled verdict.
3. **The stated rationale is defeated, not repriced.** v1's cap exists to bound what one bounty can lose "in an
   immutable contract [with] no admin, no appeal". At `$25,000` the loss ceiling is 25× and the fee is still 5%
   — the risk is *transferred to the pool of future posters*, not priced. A level-2 badge is not a bond the core
   can slash.

**Fix (spec).** Keep `MAX_REWARD = 1,000` in the core. Implement big bounties as N sub-bounties with a shared
`specHash` (the app can group them), or gate `> 1,000` on a verifier bond held *in the core* of `>= reward`
slashed on an overturned verdict (which is v2.1's appeal anyway). If the level-gated cap ships, at minimum make
the level immutable-per-bounty at post and require the verifier address to be in a constructor-fixed allowlist
for the 25k tier.

---

## M-5 — revision bookkeeping

- **Off by one, twice.** "≤ MAX_REVISIONS = 3" and "after the 3rd resubmission the verifier may only accept or
  reject" — is the 3rd revision allowed (3 requests, 3 resubmissions) or is it "3 submissions total"? Pin it as
  `requestRevision` requires `revisions < MAX_REVISIONS; revisions++` and `submit` does not touch the counter,
  and write the test.
- **The life bound is not what §6.1 says.** `3 × (work + review)` ignores `extendReview` (still once per
  bounty, `+reviewWindow`) and ignores that `openUntil` no longer bounds anything once the bounty is claimed.
  True max at parameter maxima: `3×60d + 30d = 210 days` (H-3).
- **Round-1 evidence is lost.** `evidenceHash` is overwritten on each `submit`; only the event survives. If
  v2.1 appeals are ever built, the round history is the evidence — store `mapping(uint256 id => bytes32[4])` or
  accept that appeals can only see the last round.
- **The worker holds the same lever in reverse.** Nothing stops a worker from resubmitting junk evidence in
  each round (one tx, ~56k gas) to keep `R` escrowed for the full 210 days at the cost of a `$1` bond — the
  poster cannot reclaim, cancel or force a verdict while the bounty is `Submitted` or `Revising`. v1 bounds
  this at `workWindow` (30 days) because the worker must keep a live deadline; v2 multiplies it by 4. A
  per-round resubmission fee (a slice of `D` released to the poster on each round that ends in a reject) or the
  `hardDeadline` in H-3 is the fix.
- **Adapter config survives `withdrawWhileRevising`.** After the bounty reopens, a *new* worker inherits the
  first worker's commitments (correct for `HashReveal`, questionable for `Fallback`/`Multi` signer sets). State
  it in the spec so it is a decision, not an accident.

---

## Low / informational

- **L-1 — `noteHash` does not make reasons signed for the paths that matter.** Each adapter has its own EIP-712
  domain and its own `VERDICT_TYPEHASH` (`MultiVerifier`, `FallbackVerifier`, `TeeMLVerifier`). Changing the
  core's typehash does not change theirs, so 4 of 5 verifiers can still reject with bare calldata. And a direct
  `settle(id,false)` by an EOA verifier — #36, the motivating case — carries no signature at all. §6.1's "reasons
  become signed, not calldata gossip" is only true for `settleWithSig`/`reverseWithSig`. If signed reasons are
  the goal, every adapter must gain the field (redeploy + new domains) *and* the core should require a non-empty
  `noteHash` on reject from an adapter.
- **L-2 — no `round` in the typehashes.** `evidenceHash` binds a verdict to a submission, but not to a round.
  A worker who resubmits identical evidence makes a signature issued in the previous round valid again (same
  `id`, `worker`, `evidenceHash`; only the deadline moved, and the deadline is not signed). Cheap: add
  `uint8 round` (or `submittedAt`) to both typehashes and to the struct hash. The same applies to `Reverse`.
- **L-3 — receipts.** Confirmed by code: `MADReceipts._record` counts every `Paid` as `accepted++`
  (MADReceipts.sol:107), so a Rejected→Reversed bounty is recorded as an **accept** and the reversal is lost —
  §6.3's diagnosis is right and `reversed` in storage is the right fix. Two things the doc misses: (a) the fix
  needs a **new** `MADReceipts` (it destructures the 15-field tuple, MADReceipts.sol:82), so all 46 live bounties
  have to be re-recorded into the v2 receipts or the reputation — §7's #3 moat — starts at zero; (b)
  `w.earned += reward - reward*feeBpsOf(id)/1e4` overstates the fee for MAD-bonded bounties (the charged fee is
  150 bps lower), so store `feePaid[id]` and read that.
- **L-4 — `parent()` / `PROTOCOL_ID` is forgeable.** Any contract can return the canonical `PROTOCOL_ID` with
  `parent() == 0`. As a self-describing convenience it is fine and cheap; as an anti-fork proof it is not.
  Don't market it as verification — nothing on-chain anchors the mapping from `PROTOCOL_ID` to an address.
  Also "the canonical address for any authorised successor" implies someone authorises; that is an admin key
  hiding in a getter. Keep it informational only.
- **L-5 — v2 needs all 5 adapters redeployed, and the registry must be keyed by core.** `AdapterBase` binds
  `MADBountyCore public immutable core` and destructures `core.bounties(id)` positionally. Any struct change
  forces recompilation, and every deployed adapter points at the v1 core. A v2 bounty whose verifier is a v1
  adapter can never be settled (`adapter → core.settle` hits the v1 core, which has no such id) — only
  `payOnTimeout` saves it. And a level allowlist shared across cores would bless v1-bound adapters on v2. Two
  consequences to pin: the immutable allowlist is per-core (constructor), and `post` should reject a
  `verifier` whose `core()` (if it has one) is not `address(this)`.
- **L-6 — the `onFee` hook cannot call the core.** `settle`/`payOnTimeout`/`finalizeReject` are `nonReentrant`,
  so any callback into the core from inside the hook reverts (`ReentrancyGuardReentrantCall`, including to a
  *different* bounty) and is swallowed by the catch — the router silently loses that fee. State is written
  before the hook, so there is no state-reentrancy on the bounty itself, but the hook contract must be
  documented as "observational: do not call the core". Views are fine.
- **L-7 — `lowerFee` becomes unreachable and `treasury` becomes a honeypot.** With `treasury = FeeRouter`,
  `lowerFee` can only be called by the router, and nothing in §5.2 says it does; the fee is therefore locked at
  500 forever (which is arguably right, but say so, and remove the function or pin it). Conversely, the router
  now holds all fees plus POL MAD and *is* the mutable thing in the system: §6.5's "no owner, no proxy, no
  pause" must be re-proved for the router, not just for the core.
- **Info — gas floor.** Because of the 63/64 rule the minimum gas for a settlement now depends on the sink, and
  the 1/64 residue is not guaranteed to cover the tail after the hook. Keepers that hard-code a gas limit
  (our own cron does) will hit a revert on a legitimately expensive sink. `estimateGas` is fine; hard-coded
  limits are not. One more reason to cap the hook's gas explicitly (H-4 fix 2).

---

## Claims in §1/§6 that the code does not support

| claim | verdict |
|---|---|
| "storage does not record `Reversed`" | **true** (R2 §4; `Bounty` has no such field) |
| "`MADReceipts` records a reversal as an accept" | **true** — `verifierStats.accepted++` on every `Paid` |
| "a broken sink must never be able to stall a settlement" | **true for stalling, false for accounting** — the settlement survives, the credit does not (H-4) |
| "a verifier can never win by doing nothing" | **false in v2** as specified — `requestRevision` outruns `payOnTimeout` (H-3) |
| "the worker gains nothing by `withdrawWhileRevising`, so it is never a lever against the poster" | **false** — the poster gains the work and the reward (H-1) |
| "1-wei-bond evasion is impossible because the amount is `minDeposit/p`" | **false in the limit** (`/p` truncates to 0) and **degrading over time** (`p` up-only) (M-1) |
| "each round costs the verifier a signed reason" | a signature is free and unread on-chain (H-3) |
| "bounty life is bounded by `3 × (work + review)`" | bounded, but by 210 days at the parameter maxima, and not by that expression (M-5) |
| "the core, not the app, enforces REFUND ⇒ level ≥ 1" | the core can only enforce "address ∈ allowlist"; the independence predicate is off-chain (H-5) |

---

## Pin before deploy (v2 core delta checklist)

1. `Revising` must not be a new terminal state — sub-state of `Claimed`, or add `reclaimRevising` (C-1).
2. `everSubmitted` gates `cancel` / `refundExpired` (H-1).
3. Store `submittedAt` in the struct; adapters read it instead of deriving it (H-2).
4. `requestRevision` requires `block.timestamp <= deadline` and a `hardDeadline` budget from claim (H-3).
5. Fee credit must be recomputable from storage (`feePaid[id]`), with the hook optional and gas-capped (H-4).
6. REFUND mode resolved and locked at `post`; allowlist immutable in the core; REFUND restricted to level 2+
   or dropped (H-5).
7. Bond asset: ceil-divide, `MIN_MAD_BOND`, separate vault + separate `owed` namespace (M-1, M-3).
8. `feeBps > 150 ? feeBps - 150 : 0` (M-2).
9. Reward cap stays at 1,000 unless a verifier bond inside the core covers the excess (M-4).
10. `round` in `VERDICT_TYPEHASH` / `REVERSE_TYPEHASH` / `requestRevision`; every adapter gets the same field
    (L-1, L-2).
11. `reversed` **and** `feePaid` in the struct; new `MADReceipts`; a plan to carry the 46 live bounties over
    (L-3).
12. Registry access must be per-core and non-reverting (L-5).

## What was not tested

- No v2 core exists, so C-1, H-1, H-3, H-5, M-1…M-5 are proven by state-machine reading against v1, not by
  execution. H-2 is proven by writing v2's exact storage into a real core and running the real adapter.
- The MAD asset, the minter, the router and the registry are all unspecified contracts; their own audit is out
  of scope and, given H-4/H-5, they are where the remaining trust lives.
- No gas measurements for the new paths; v1 numbers in R2 §1 are the baseline and the added paths are one
  SSTORE + one external call each, except `refPrice()` at claim (~5k warm / ~10k cold) and the registry read at
  post.

Artifacts: `test/redo/rt2/RT2.t.sol` (6 tests, all passing). `src/` and `periphery/src/` untouched.
