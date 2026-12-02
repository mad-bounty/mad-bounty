# R2 — Contract surface for activity-keyed token issuance (MAD Bounty v1, live)

Scope: what each on-chain path of the LIVE v1 core costs, what it emits, and what an issuance rule keyed to that path would hand to a farmer. Measured, not argued: every number below comes from a passing Foundry test or a live receipt.

- Core: `0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850` (Base, deployBlock 62801963), unmodified `src/MADBountyCore.sol`
- USDC `0x8335…2913`, treasury EOA `0x4a14…5aF7` (no code, checked with `cast code`), feeBps 500 (checked live)
- Tests: `test/redo/R2ContractSurface.t.sol` (18 tests, local mock USDC), `test/redo/R2LiveFork.t.sol` (4 tests, fork of Base mainnet against the LIVE core + real USDC)
- Run: `forge test --match-path 'test/redo/*'` → **`Ran 2 test suites in 2.38s (2.39s CPU time): 22 tests passed, 0 failed, 0 skipped (22 total tests)`**
- Live receipts: `test/redo/live-receipts.json` (3 receipts per event type, from `site/explorer/data.json`)

## 0. Live prices (2026-12-02 11:58 UTC, Base block 65,111,511)

| input | value | source |
|---|---|---|
| L2 gas price | 6,000,000 wei = 0.006 gwei (base fee 0.005 gwei) | `cast gas-price` / `cast base-fee`, publicnode |
| ETH/USD | $1,681.44 | CoinGecko simple price |
| USD per 100k gas | **$0.00101** | 1e5 × 6e6 wei × 1681.44 / 1e18 |
| L1 data fee per tx | ~4e8–1.2e9 wei ≈ **$0.0000008–0.000002** | `l1Fee` on the live receipts |

L1 data fee is below a thousandth of a cent per tx; it is ignored below. Gas prices on Base move; every USD gas figure scales linearly with the gas price.

## 1. Real gas from live receipts (live core, real txs)

| event (tx that emitted it) | bounty ids | gasUsed (each) | USD @ live price |
|---|---|---|---|
| Posted (`post`) | 1, 2, 3 | 272,098 ×3 | $0.00275 |
| Cancelled (`cancel`) | 1, 2, 5 | 60,650 ×3 | $0.00061 |
| Expired (`refundExpired`) | 3 | 62,445 | $0.00063 |
| Claimed (`claim`) | 4, 5, 6 | 125,040 / 96,762 / 96,762 | $0.00098–0.00126 |
| Submitted (`submit`) | 4, 6, 7 | 55,889 ×3 | $0.00056 |
| Paid, accept (`settle`) | 4 | 98,498 | $0.00099 |
| Paid via Reversed (`reverse`) | 6, 7, 12 | 82,011 / 89,715 / 107,949 | $0.00083–0.00109 |
| Paid, byTimeout (`payOnTimeout`) | 8 | 78,278 | $0.00079 |
| Rejected (`settle(false)`) | 6, 7, 9 | 32,362 / 41,747 / 32,362 | $0.00033–0.00042 |
| ReviewExtended | 8 | 33,613 | $0.00034 |
| Burned (`finalizeReject`, BURN) | 10, 18 | 60,640 ×2 | $0.00061 |
| Refunded (`finalizeReject`, REFUND) | 9 | 74,968 | $0.00076 |
| Abandoned (`reclaimAbandoned`) | 5 | 66,466 | $0.00067 |

Tx hashes are in `test/redo/live-receipts.json`. (#6 and #7 Paid and Reversed are the same tx: `reverse` emits both.)

## 2. Path table

Gas column: **fork** = gasleft() delta of the call(s) against the LIVE core on a mainnet fork (execution only; add 21k intrinsic per tx); **local** = same against a fresh core + mock USDC; **live** = sum of real receipts above. R = reward, D = deposit, fee = 5% of R.

| # | path | on-chain events | USDC cost to the farmer | gas | USD total at R=$1 / R=$100 | what an issuance rule keyed to it leaks | test |
|---|---|---|---|---|---|---|---|
| 1 | **one-contract self-deal**: post→claim→submit→settle(accept) in ONE tx (contract = poster+worker+verifier) | Posted, Claimed, Submitted, Paid(byTimeout=false) | **fee only** (bot starts with R+D, ends with R+D−fee; D comes back in the same tx) | fork 320,460 (+21k) ; local 289,575–349,147 | $0.0534 / $5.0034 | Every per-bounty event, a full Paid, in one tx, no work, no counterparty, no wait. Paid count costs $0.053 flat at the $1 floor. Volume keys cost 5c per $1. | `test_R2_01`, `test_live_oneTx_selfDeal` |
| 1c | self-deal, verifier = poster EOA, worker = 2nd EOA (4 txs) | same as 1 | fee only (worker nets R−fee, poster −R; same owner) | live 523,247 (post 272,098 + claim 96,762 + submit 55,889 + settle 98,498) | $0.0553 / $5.0053 | agent≠worker filter defeated by a second free address | `test_R2_01c` |
| 2 | **post→cancel** | Posted, Cancelled | **$0** (no fee on cancel, full R returned) | fork 248,980 (one tx); live 332,748 (2 txs) | **$0.0028–0.0034 at any R up to $1,000** | Posted count, "escrowed volume", "open bounties", agent counts: all gas-only. $1,000 of "escrow" per $0.003. | `test_R2_02`, `test_R2_02b`, `test_live_postCancel_isFree` |
| 3 | **timeout**: post→claim→submit, wait > reviewWindow, anyone calls payOnTimeout | Posted, Claimed, Submitted, Paid(**byTimeout=true**) | fee | live 503,027 (payOnTimeout 78,278) | $0.0551 / $5.0051, + ≥12h (MIN_REVIEW) of R+D locked | Same Paid as path 1 for the same fee; only differs by the flag and the wait. Excluding byTimeout raises no cost: a farmer just uses path 1. Including it rewards verifier silence. | `test_R2_03` |
| 4a | **reject, BURN** (poster = verifier) then finalizeReject after 24h | …, Rejected, Burned(R+D) | **R + D destroyed** (sent to 0x…dEaD) | live 517,751 (post+claim+submit 424,749, reject 32,362, finalize 60,640) | $2.0052 / $102.0052, +24h cooling | Rejected/Burned are expensive to fake: cost is 100%+ of R. Keyed to "burned amount", it is a priced 1:1 purchase that also destroys the USDC. | `test_R2_04a`, `test_R2_10` |
| 4b | **reject, REFUND** with agent-as-verifier | …, Rejected, Refunded(toAgent=R, depositBurned=D) | **D only** (agent gets R back) | live 532,079 (refund finalize 74,968) | $1.0054 / $2.0054 | A "Rejected" / "verifier activity" / "bounty resolved" key costs D = max($1, 2%R), i.e. $1 for any R ≤ $50. Cheaper than path 4a by R. | `test_R2_04b` |
| 5 | **reject → reverse** inside cooling | …, Rejected, **Reversed, Paid(byTimeout=false)** | fee (charged once; no burn) | live 539,122–565,060 (424,749 + reject 32,362 + reverse 82,011–107,949) | $0.0554–0.0557 / $5.0554–5.0557 | A rule keyed only to Paid counts it as a normal accept. Storage after the fact is just `state=Paid`: Reversed is visible only in events. | `test_R2_05` |
| 6 | **ERC-1271 bond gate as claimAuthorizer** (own design, `BondGate`) | Claimed (gate emits its own Bonded / Slashed) | bond locked; slashed only if outcome is Burned/Refunded | gated claim 67,350 (local) / fork test passes; gate.slash 31,426 | gate adds ~$0.0002 per claim | Works on the UNMODIFIED live core: unbonded worker → `BadSig`, bonded → claims (proved on the fork too). Limits below. | `test_R2_06`, `test_R2_06b`, `test_live_bondGate_blocksUnbonded` |
| 7 | **verifier adapter as outcome hook** | Paid + whatever the adapter emits | fee | adapter settle + ETH side-pay 125,180 (local exec) | fee + ~$0.0056 (post/claim/submit live + adapter settle) | An adapter is `msg.sender` of settle, so it CAN observe the verdict and move value in the same tx (proved: forwarded 0.01 ETH). But `payOnTimeout` pays the worker with **zero calls** into the adapter (proved: `calls()==0`). An adapter hook misses every timeout Paid. | `test_R2_07`, `test_R2_07b` |
| 8 | **fee observation** | in `_accept`: Transfer(vault→worker), Transfer(**vault→treasury**, fee), Paid(id, worker, toWorker, **fee**, byTimeout) — exactly 3 logs, that order | – | – | – | Fee IS attributable per bounty: Paid is indexed by id and carries `fee`, and the treasury Transfer's `from` is that bounty's own vault (`bounties(id)` idx 4). But nothing calls the treasury: an ERC-20 transfer runs no recipient code. A contract treasury (`FeeSink`) received 5 USDC with `pokes()==0` until poked. | `test_R2_08`, `test_R2_12` |
| 9 | fee-per-gas at each size (cheapest farm = path 1) | as path 1 | fee | see §3 | see §3 | gas is ≤7% of farming cost at the $1 floor and <0.01% at $100+ | `test_R2_09`, `test_R2_11` |

Other measured gas (local, gasleft deltas): cancel 9,833 exec (52,444 per gas-report incl. call overhead); post at min size 251,913; payOnTimeout 38,241 exec; settle(reject) 5,435 exec; finalizeReject BURN 33,658 / REFUND 36,931 exec; reverse 40,585 exec. The live receipts in §1 are the numbers to price with (they include the 21k intrinsic, calldata, and cold storage).

## 3. Fee-per-gas, cheapest farm (path 1, one tx, D = minDeposit)

Gas measured by `test_R2_09` (loop in one bot; the first iteration pays cold-storage costs). USD at 0.006 gwei, ETH $1,681.44; +21k intrinsic added for USD.

| reward R | min deposit D | gas (exec) | fee (USDC) | gas USD | total cost per Paid | fee / gas cost | gas share of cost |
|---|---|---|---|---|---|---|---|
| $1 | $1 | 326,773 (first, cold) / 329,269 | $0.05 | $0.0035 | **$0.0535** | 14× | 6.6% |
| $10 | $1 | 289,573 | $0.50 | $0.0031 | $0.5031 | 160× | 0.6% |
| $100 | $2 | 289,574 | $5.00 | $0.0031 | $5.0031 | 1,600× | 0.06% |
| $1,000 (max) | $20 | 289,575 | $50.00 | $0.0031 | $50.0031 | 16,000× | 0.006% |

Readings:
- Gas does not depend on R. The fee is linear in R. So the cost of a Paid-keyed unit is: **count-keyed → $0.0535 per Paid (always farm at $1)**, **volume-keyed → $0.05 per $1 of reward**, **fee-keyed → ~$1.00–1.07 per $1 of fee**.
- The deposit is not a cost on paths 1/3/5: it comes back to the worker, who is the farmer. The deposit floor only costs on Abandoned (D burned) and Rejected (D burned).
- Capital needed for path 1 is R+D for the length of ONE tx (the bot ended `R+D−fee` in the same tx). Not tested against a real flash-loan lender, but nothing in the core prevents funding the float with one: escrow-volume and Posted keys then need zero capital, gas only.

## 4. What a claim gate / adapter / treasury can and can't see (from tests 6–8, 12)

- **Claim gate (ERC-1271 `claimAuthorizer`)** works on the unmodified core, poster opt-in per bounty. Constraints the tests had to work around:
  - The core calls `isValidSignature` as a **staticcall** with only the EIP-712 digest. The gate can't write state at claim time (it can't lock a bond per claim), and can't invert the digest. My gate takes `authSig = abi.encode(worker, id, deadline)` and recomputes the digest from `core.domainSeparator()`. A bonded third party's sig doesn't let an unbonded worker claim, because the digest binds `msg.sender`.
  - Because it can't lock at claim time, the gate uses an unbonding delay (`requestUnbond` blocks new claims, `withdraw` after LOCK).
  - **No outcome callback.** Release/slash have to be permissionless polls of `core.bounties(id)`: idx 0 agent, 2 claimAuthorizer (to check the bounty is gated by this gate), 3 worker, **13 state**. Slash reverts while Submitted, and also while **Rejected** (not final: reverse is still possible). It succeeds only at Burned/Refunded, once.
  - **Abandonment can't be seen in storage.** After `reclaimAbandoned`, worker = 0 and state = Open again (proved), so a gate can't slash an abandoner from core state. Only the `Abandoned` event records it.
- **Adapter verifier**: sees and can act on accept/reject/reverse that go through it. It can't see the timeout path. Reasoned but not tested here: `settleWithSig` with an adapter as verifier would reach the adapter only as an ERC-1271 staticcall, so it can't move value there either.
- **Treasury**: an EOA today. A contract treasury gets no code execution on a fee inflow. Storage lets a contract recompute a bounty's fee exactly (`reward` idx 5 × `feeBpsOf(id)` / 1e4, with `state==Paid`). Storage does **not** record byTimeout, Reversed, or who called settle. Those are event-only. An on-chain rule that reads storage therefore can't filter on them. Only an off-chain indexer (or a proof of the log) can.

## 5. Issuance keys: safe vs unsafe (from these measurements only)

"Safe" here means the farmer can't produce the keyed quantity for less than its face value in USDC. It does **not** mean the activity is real work: path 1 shows that one contract can produce every key with no counterparty.

**Unsafe: gas-only or far below face value**
1. **Posted count / escrowed volume / open-bounty TVL**: post→cancel costs $0.0028–0.0034 at any R up to $1,000, with no fee (path 2).
2. **Cancelled / Expired counts**: same path, gas only.
3. **Paid count (per bounty, unweighted)**: $0.0535 each at the $1 floor, in one tx (path 1, §3).
4. **Claimed / Submitted counts**: they ride along inside path 1 at the same $0.0535.
5. **Reward volume on Paid (Σ R)**: costs 5% of face ($0.05 per $1), i.e. 20× leverage over a fee key.
6. **Distinct-worker / distinct-agent counts, agent≠worker filters**: defeated by a second free address (path 1c, same cost as path 1).
7. **Paid with byTimeout=false as a "real verdict" signal**: the self-verifier produces it (paths 1, 1c). Reverse produces it too (path 5).
8. **Rejected / "verifier activity" counts**: REFUND with agent-as-verifier costs only D = $1 for any R ≤ $50 (path 4b). Reverse turns a Rejected into a normal Paid (path 5).
9. **Any key observed only through a verifier adapter hook**: the timeout path bypasses it (path 7). An issuance hook in an adapter undercounts or can be routed around.
10. **Any key whose filter needs byTimeout / Reversed / settle-caller from storage**: that data isn't in storage (§4). An on-chain minter can't apply the filter.

**Safe: priced at or above face value**
1. **Fee paid (`Paid.fee`, or `reward × feeBpsOf(id)` for `state==Paid`)**: costs fee + gas, i.e. **$1.07 per $1 of fee at R=$1, $1.0006 at R=$100, $1.00006 at R=$1,000**. You can't mint below cost. You *can* buy it 1:1 with no work, so the token value per $1 of fee is the price at which farming breaks even.
2. **Burned amount (`Burned.amount` = R+D)**: costs 100% of face and the USDC is destroyed (paths 4a, 10). Priced, and strictly more expensive than the fee key per unit of issuance.
3. **REFUND `depositBurned`**: costs exactly D per D. Priced, but only $1–$20 per event.

**Conditionally useful (raises cost, not proven safe here)**
- **Time-weighting through byTimeout=true**: adds ≥12h of lockup, at the same fee. A farmer avoids it by using path 1. Not a cost floor.
- **Bond gate on claims**: makes a *worker* address post a slashable bond on the live core with no core change (path 6). It only slashes on Burned/Refunded, not on Paid self-deals. It can't see abandonment. It is poster opt-in, so a farmer posts ungated bounties.

Bottom line from the numbers: on v1, a token keyed to anything other than **fee paid** (or burned USDC) can be minted for between 0% and 5% of face value. The fee key is the only one whose farming cost is ≥ face, and even that is a purchase, not proof of work.
