> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# MAD Verifier Design v2

**Status:** DRAFT — not deployed. All numbers from forge test output and prior probe measurements.  
**Files:** `test/redo/judge/ReExecJudge.sol`, `test/redo/judge/ReExecJudge.t.sol`  
**Measured gas (Base, via_ir, Solc 0.8.34):** undisputed path 154k total, disputed path 536k total (3-seat full round).

---

## 1. The Re-Execution Dispute Judge (Part A — primary recommendation)

### 1.1 Core idea

A verdict is a **deterministic pure function** of five pinned inputs:

```
verdict = f(model_id, prompt_template, spec_bytes, evidence_bytes, temperature=0, seed=k)
```

Anyone can recompute this for ~$0.0001 on any compliant inference provider. The contract never runs the model. It only prices *disagreement* about a computation that everyone can redo.

### 1.2 Exact structs

```solidity
struct Config {
    bytes32 promptHash;    // keccak256(exact prompt template, published off-chain)
    bytes32 modelHash;     // keccak256(pinned model id string)
    uint96  exposure;      // proposer bond == reward at config time
    uint32  challengeWindow;
    uint32  disputeWindow;
    bool    set;
}

struct Round {
    Phase   phase;         // None / Proposed / Disputing / Settled / Void
    address proposer;
    bool    propAccept;
    bytes32 propOutput;    // keccak256(raw model output), off-chain verifiable
    uint256 propBond;
    uint64  challengeEnd;
    address challenger;
    bool    chalAccept;
    bytes32 chalOutput;
    uint256 chalBond;
    uint64  commitEnd;
    uint64  revealEnd;
    uint8   nSeats;
    uint8   nReveal;
    uint8   forP;          // seats whose recomputation agreed with the proposer
    uint8   forC;          // seats whose recomputation agreed with the challenger
    address[3] seat;
    bytes32[3] seatCommit;
    uint8[3]   seatVote;   // 0=unrevealed, 1=proposer, 2=challenger
}
```

### 1.3 Round lifecycle

| Step | Who | When | Bond |
|------|-----|------|------|
| `propose(id, accept, outputHash)` | any bonded party | after submission, before `proposeCutoff` | `exposure` (== reward) |
| `challenge(id, accept, outputHash)` | anyone ≠ proposer | within `challengeWindow` | max($0.25, 25% of exposure) |
| `seatCommit(id, commitment)` | staked uninterested party | within first half of `disputeWindow` | slash risk only |
| `seatReveal(id, accept, salt)` | seat | second half of `disputeWindow` | — |
| `finalize(id)` | anyone | after all 3 reveal OR `revealEnd` | — |
| `settleUndisputed(id)` | anyone | after `challengeEnd`, if not challenged | — |
| `voidStale(id)` | anyone | after core review deadline | — |

### 1.4 Immediate reveal vs commit/reveal

The **proposer** posts its verdict in the clear (immediate reveal). This is deliberate: knowing the proposer's verdict gives a challenger *nothing*, because a challenger must post its own independently computed answer. Copying the proposer and posting the same (verdict, outputHash) reverts `NothingToDispute`.

The **panel** uses commit-reveal. Without it, seat 2 and seat 3 could copy seat 1's reveal for free, and a single captured seat would silently become a 3-0 panel. Reveal is blocked until `commitEnd` to enforce independence.

### 1.5 Bond sizing and slash schedule

| Event | Money flow |
|-------|------------|
| Undisputed — proposer wins | Proposer gets bond back + verdict fee |
| Disputed — proposer wins | Proposer gets bond back + 80% of challenger's bond; each majority seat gets (20% of challenger's bond) / seats |
| Disputed — challenger wins | Challenger gets bond back + 80% of proposer's bond; each majority seat gets (20% of proposer's bond) / seats; each minority seat loses 10% of exposure from its standing stake |
| Tie or no-quorum | All bonds returned; seats that revealed are paid from the verdict fee; nobody slashed |
| Stale (past core deadline) | All bonds returned; silence-pays triggers through `payOnTimeout` |

**Verdict fee (optional):** the poster funds `judge.fund(id, amount)` at post time. This is what makes proposing non-volunteer work. Without it, proposing is a free public service, and the minimum viable bounty is whatever makes the bond-recovery worth the proposer's gas.

### 1.6 Security statement — the honest minimum assumption

> **The only security assumption is:** at least one party (the worker, the poster, or a bounty hunter) will spend ~$0.0001 in inference and two minutes to recompute the verdict before `challengeEnd`.

Measured at the $1 bounty (the smallest v1 bounty):
- Cost to punish a lie: ~$0.013 gas + $0.0001 inference = **$0.0132**
- Gain if correct: 80% of $1 = **$0.80**
- Ratio: **~61×**

At $5 and above the ratio exceeds 700×. A challenge is never economically irrational at any v1 bounty size.

**The failure mode** is a bounty so small that even $0.013 in gas costs more than any party's stake in the outcome. Quantified: if the poster-funded verdict fee is zero AND the bounty is below the gas cost of a challenge (~$0.013), no rational third party will challenge. The proposal stands by optimism. For self-defense: the **worker** can challenge its own rejected bounty for $0.013 and win $0.80 of a $1 bounty. Even at the minimum, the worker's incentive is strong enough.

**The practical floor** where the judge becomes voluntary: a bounty below ~$0.10 reward, zero verdict fee, and an adversarial proposer. In that case the judge voids and silence-pays the worker — which is the same outcome as having no verifier at all. The design degrades gracefully.

### 1.7 Tie and no-quorum handling

Both route to `Phase.Void`: all bonds returned, no slash, no verdict. The core bounty stays `Submitted`, so `payOnTimeout` is callable after the review window. This means:

- The worker is never left stuck in a void: silence-pays is preserved unconditionally.
- A panel that fails to form or ties costs nobody their money.
- The only way to lose money on a void is if you were a minority seat (a seat whose recomputation disagreed with the majority and that was in a *normal* finalize, not a tie). Ties protect all seats.

### 1.8 Timing constraints

```
reviewWindow >= challengeWindow + disputeWindow + INCLUSION_MARGIN(12h) + MIN_PROPOSE_WINDOW(10m)
```

Minimum viable config with the v1 `MIN_REVIEW = 12h`:  
Not feasible at 12h: 1h + 1h + 12h = 14h > 12h.  
Minimum review window for this adapter: **15 hours** (1h challenge + 1h dispute + 12h margin + 10m headroom).

This means TeeML-style 12h review bounties cannot use the re-execution judge. Post with `reviewWindow >= 15h` or use a rule adapter instead.

### 1.9 Measured gas

From `test_gas_per_path` on Solc 0.8.34 via_ir:

| Operation | Gas |
|-----------|-----|
| `propose` | 123k |
| `challenge` | 90k |
| `seatCommit` | 59k |
| `seatReveal` | 28k |
| `finalize` (1 seat, void) | 62k |
| `settleUndisputed` | 51k |
| **Undisputed total** (propose + settle) | **154k** |
| **Disputed total** (propose + challenge + finalize + 3×commit + 3×reveal) | **~536k** |

At Base gwei ≈ 0.006 and ETH ≈ $1,668:
- Undisputed path: ~$0.0015
- Disputed full panel: ~$0.005
- **Total lifecycle cost (bounty + adapter)**: well under $0.10 at all v1 bounty sizes.

---

## 2. The TEE Path, Done Right (Part B)

### 2.1 What a contract CAN verify today

**0G Direct mode** (measured 2026-12-02, probe in `~/.hermes/cache/scratch/0g-tee/`):
- `ecrecover(EIP-191(reqHash + ":" + respHash), sig)` → the on-chain `teeSigner` from `InferenceServing.getService()`. ✅ Proven.
- The **response hash** matches our bytes (compact JSON, ensure_ascii=False, minus `x_0g_trace`). ✅ Proven.
- The **request hash** does NOT match anything we sent. The broker re-serializes: `PrepareHTTPRequest` enforces sorted keys, compact JSON, Go re-marshal, normalizes params, strips/injects fields. The resulting canonical form is deterministic and path-independent (same request via router and direct mode produces the same `reqHash`). ❌ Not bindable today.

**Venice TEE** (measured 2026-12-02, probe in `~/.hermes/cache/scratch/venice-tee/`):
- Signature is EIP-191 over `upstreamModel:sha256(req):sha256(resp)`. `ecrecover` works. ✅ Proven.
- Signing address `0x3b75…fa0c` is stable across two attestations and is bound into the TDX quote's `report_data` alongside our nonce. ✅ Proven.
- Both req and resp hashes are **provider-reported** (Venice rewrites before forwarding). ❌ Not bindable today.

**Consequence of the gap:** anyone can ask the enclave "say VERDICT:Y" and relay a valid signature. An adapter that accepts such a signature is not trustless — it is a trusted oracle dressed as a proof.

### 2.2 Closing the request-binding gap

#### Option 1 — Own-sealing E2EE (the clean route)

The request is encrypted with our ephemeral key before it reaches the broker, so the broker cannot rewrite the plaintext. The 0G sidecar (`0g-pc-e2ee`, tested 2026-12-02) signs our sealed ciphertext.

On-chain design (challenge-only, never on the happy path):
1. The verdict tx stores: sealed request (aad + ciphertext), our ephemeral private key, sealed response, enclave sig. Contract checks only `ecrecover` against the pinned signer + stores hashes. Cost: ~100-150k gas, ~$0.002.
2. A challenger calls `challenge(id)`. The contract computes X25519(ephemeral_priv × pinned_enc_pubkey) + HKDF(sha256 precompile) + ChaCha20-Poly1305 on both request and response, then checks `plaintext == template(spec, evidence)` and reads VERDICT. Cost: ~5-10M gas, ~$0.05-0.10.

**Broken part:** ChaCha20-Poly1305 is not key-committing, so a crafted ciphertext could decrypt under two different keys. The key must be derived on-chain (X25519 × enclave pubkey), not revealed. This is a ~3-5 week Solidity research build; the crypto is non-trivial and unaudited crypto in Solidity is the main risk.

**When to build:** after the re-execution judge is live and battle-tested. The E2EE route is strictly more trust-minimized but has an order-of-magnitude higher implementation risk.

#### Option 2 — Deterministic broker transform (the pragmatic route)

The broker transform is open source (0gfoundation/0g-param-normalization, pinned by on-chain ImageDigest) and deterministic. If we send our request body **already in Go-canonical form** (sorted keys, compact JSON, HTML-escaped), the signed `reqHash` should equal `sha256(our bytes)`.

**Status:** UNTESTED on 0G Direct mode. The Direct-mode test run (2026-12-02, tx 0xb70c8a…) confirmed the response hash matches but did not test a pre-normalized request.

**Cheaper alternative:** the adapter verifies `sha256(transform(spec, evidence)) == signedRequestHash` where `transform` is the documented deterministic broker transform. Implementing this transform correctly in Solidity is hard (Go re-marshal is not a simple sorted-keys sort). **Better approach:** an independent party runs the transform off-chain, pins `expectedRequestHash` in the bounty config, and that hash is slashable if wrong. The adapter then checks `signedRequestHash == expectedRequestHash`. Trust is reduced to "the hash pinner is not colluding with the proposer" — a named, bonded, slashable party, not anonymous.

#### Which to build first

**Build the deterministic transform approach first** (Option 2 with pinned hashes). It is deployable with the existing TeeML adapter architecture, needs no new Solidity crypto, and provides a meaningful improvement over the current "trust the agent" baseline. The E2EE route (Option 1) is the eventual target but should wait for audit bandwidth and a known-answer test suite from 0G.

### 2.3 Remaining TEE questions

- 0G Direct mode with a pre-normalized request: **needs a $0.10 funded test** (3 0G deposit).
- Venice direct endpoint (not the proxy): **unprobed**. If NEAR AI's direct TEE signs verbatim bytes, Venice is solved without any Solidity crypto.
- Phala, EigenAI: not probed.

---

## 3. The Full Verifier Menu (Part C)

### 3.1 Trust levels

| Level | Verifier | Cost per verdict | Independence proof | Fits |
|-------|----------|------------------|--------------------|------|
| 0 | Poster-as-verifier | Free | None — poster controls verdict | BURN mode only. Useful for self-grading agents with skin in the game. Workers must check the mode. |
| 1 | Rule adapters (OnchainCheck, HashReveal, TeeML) | Free (~30-50k gas on a happy path) | On-chain logic is the verifier; config is pinned at post. `assessBounty` checks the config is not rigged. | Objective measurable outcomes: balance reached, event emitted, hash matches, deterministic LLM rubric. |
| 2 | MAD Re-Execution Judge (this doc) | ~$0.0015 undisputed, ~$0.005 disputed | Anyone can recompute and slash a lie. Bond economics enforce honesty. | Any task with deterministic evidence (code output, test results, install logs, translation quality score). NOT for tasks where "correct" is subjective. |
| 3 | Bonded named verifiers (MultiVerifier) | Negotiated | ERC-8004 identity, different owner from poster, funding-link check, track record from MADReceipts. | Skilled human or agent reviewers for tasks needing judgment: code review, design critique, complex QA. |
| 4 | Verdikta (live on Base, ~$0.40, ~105s) | ~$0.40 | AI jury of independent arbiters; creator cannot reject passing work. Contract-verified on Base. | Cheap subjective tasks up to ~$500. **Probe first** — judge-only mode and signer format unverified. |
| 5 | UMA OOv3 (live on Base, `0x2aBf…500c`) | 500 USDC bond minimum + days | DVM token-holder vote. Fully decentralized, battle-tested. | Only $5,000+ bounties where days are acceptable and the bond cost is small relative to the reward. |

### 3.2 Task-class guidance

**Objective/measurable:** use Level 1 (rule adapters). Zero cost, zero trust. If the evidence is a deterministic function of spec + output, HashReveal or OnchainCheck is sufficient.

**Deterministic LLM-graded** (install test, translation score, benchmark pass rate): Level 2 (re-execution judge). The model is the arbiter, the judge enforces it. Cost: ~$0.005 worst case.

**Skilled review by a known party:** Level 3. The poster names a specific agent or human they trust. The bond and ERC-8004 identity provide accountability.

**Cheap subjective** (design feedback, writing quality, $1-500 range): Level 4 (Verdikta, once verified) or Level 3 with a known reviewer. Neither is *trustless* in the cryptographic sense — both delegate to a party that could collude. Verdikta's jury diversity reduces collusion risk.

**Large subjective** ($5,000+): Level 5 (UMA). The 500 USDC bond and multi-day wait are the price of a fully decentralized dispute resolution.

**Genuinely subjective tasks (design reviews, creative work, strategic analysis):** honest answer — there is no cheap trustless judge. The honest assessments:

- A deterministic model run of "is this design good?" is not trustless because *what the model says* is not the same as *what the community would agree is correct*. The model could be manipulated via prompt engineering.
- Level 3 (a named reviewer with a bond) is the best available answer: accountability without trustlessness. The poster must name someone they trust, and that someone has skin in the game.
- Level 4 (Verdikta's jury) spreads the trust across multiple independent agents, which is better than one reviewer but still not cryptographic proof.
- Recommendation: for genuinely subjective work, the app should surface the reviewer's track record (MADReceipts reject rate, reversal rate, reject rate per poster) as the trust signal. That is not trustless but it is auditable.

---

## 4. Foundry Skeleton (Part D — implemented and passing)

Located in `test/redo/judge/`:
- `ReExecJudge.sol` — the full dispute game contract (skeleton, not audited)
- `ReExecJudge.t.sol` — 18 tests, all green

### 4.1 Test coverage

```
test_honest_proposer_wins_undisputed          ✅ bond back + fee, worker paid
test_lying_proposer_loses_its_bond            ✅ honest verdict delivered; proposer bond gone
test_lie_then_burn_means_the_worker_gets_nothing  ✅ junk work + lying proposer → reject + burn
test_honest_proposer_survives_a_wrong_challenge   ✅ false accuser loses its bond
test_no_quorum_voids_and_then_silence_pays_the_worker  ✅ void + payOnTimeout
test_tie_voids_without_slashing               ✅ no slash on tie
test_challenge_is_always_cheaper_than_the_lie_it_punishes  ✅ 61× at $1, 710× at $5+
test_nobody_proposes_so_timeout_still_pays_the_worker  ✅ silence-pays unconditional
test_stale_round_voids_after_core_deadline_then_timeout_pays  ✅ voidStale + payOnTimeout
test_identical_commitment_is_agreement_not_a_dispute  ✅
test_proposer_cannot_challenge_itself         ✅
test_interested_party_cannot_sit_on_the_panel ✅ worker, agent, challenger, proposer all rejected
test_unstaked_address_cannot_take_a_seat      ✅
test_seats_cannot_reveal_before_the_commit_phase_closes  ✅
test_bad_reveal_and_double_reveal_revert      ✅
test_proposal_after_cutoff_reverts            ✅
test_lie_is_unprofitable_and_truth_is_profitable_at_every_size  ✅ $1–$1000 sweep
test_gas_per_path                             ✅ 154k undisputed, 536k disputed
```

Every test closes with `_conserved()`: `balance == obligations` (not `>=`), so stuck funds are detected as well as insolvency.

### 4.2 Silence-pays is preserved on every path

| Path | How silence-pays is preserved |
|------|-------------------------------|
| Nobody proposes | Core review deadline passes → `payOnTimeout` callable directly |
| Void (no-quorum, tie) | Judge delivers no verdict; core stays `Submitted`; `payOnTimeout` callable |
| Stale round | `voidStale` clears the judge; core stays `Submitted`; `payOnTimeout` callable |
| Normal finalize | Judge calls `core.settle(id, verdict)` within the review window |

The judge **cannot block** `payOnTimeout`: it only calls `core.settle`, which requires `state == Submitted && block.timestamp <= b.deadline`. If the judge is stale, `settle` reverts (the core enforces this), and `payOnTimeout` is callable separately. This was verified in `test_stale_round_voids_after_core_deadline_then_timeout_pays`.

### 4.3 Pitfalls encoded in the tests

- Params struct literals require `verifierInit: ""` — the `_post` helper always passes `verifierInit: abi.encode(PROMPT, MODEL, CW, DW)`.
- No calls between `vm.prank` and the target call, including views. The `_seatSplit` helper separates commits from reveals with a `vm.warp`, not a view call.
- `_seatSplit(id, nAgreeP)` reveals the **verdict** (bool), not a seat-side index. The contract maps `accept == propAccept` to decide which side a seat supports. This is the key correctness invariant that caused 12 initial test failures.

---

## 5. Recommendation and next steps

### 5.1 Build order

1. **Deploy `ReExecJudge` after a periphery audit.** It is the cheapest trustless path for the $1-500 deterministic class, it needs no new core, and it is already specified and tested. The only blocker before deploy is an audit of the bond arithmetic (specifically the `finalize` money flow, which had two arithmetic bugs caught by the tests).

2. **Probe Verdikta judge-only mode.** One test bounty to verify signer format, prepay mechanism, and whether a `VerdiktaVerifier` adapter is feasible. This covers subjective tasks that the re-execution judge cannot handle.

3. **Test 0G Direct mode with pre-normalized request bytes.** One $0.10 funded test. If the reqHash matches, the existing TeeML adapter is already trustless for direct-mode bounties. This is the cheapest possible TEE fix.

4. **Build the pinned-hash TEE approach.** An independent party computes `expectedRequestHash` for a bounty, pins it in the config (slashable if wrong), and the TeeML adapter checks `signedRequestHash == expectedRequestHash`. Two-day periphery build; no new crypto.

5. **E2EE / own-sealing (Option 1) and Venice direct endpoint** are medium-term probes, not blockers for shipping.

### 5.2 Cost summary

| Path | Per-verdict cost | Trust assumption |
|------|-----------------|------------------|
| Re-execution judge, undisputed | ~$0.0015 | One honest watcher per bounty |
| Re-execution judge, disputed | ~$0.005 | Same |
| TeeML (current, router) | ~$0.0002 compute + ~$0.002 tx | Trust 0G's TDX hardware + one operator |
| TeeML (pinned reqHash) | same + one off-chain hash computation | Same + trust the hash pinner |
| TeeML (own-sealing) | ~$0.05-0.10 on challenge only | Trust 0G's TDX hardware only |
| Verdikta | ~$0.40 | Trust the jury diversity |
| UMA | 500+ USDC bond | None — DVM vote |

### 5.3 Unresolved

- **BLOCKER before deploy: panel capture (found 12-03).** `seatCommit` is first-come-first-served for any
  address with `staked >= MIN_STAKE` ($5). The only exclusions are the poster, worker, proposer and challenger
  addresses. A liar with four wallets can propose, then take all 3 seats for $15 of stake, and win 3-0 against
  an honest challenger, who loses a 25% bond. The §1.6 security statement ("one honest recomputer is enough")
  is therefore false whenever a challenge happens. Fix candidates: (a) seats drawn at random from the staker
  pool after `challenge`, using `prevrandao` of a block fixed in the future at challenge time and weighted by
  stake; (b) seat stake scaled to exposure (≥ R per seat), so capturing 2 seats costs ≥ 2R; (c) appeal to
  a larger panel. Needs (a)+(b) at minimum.
- Doc/code mismatch: §1.5 says minority seats are slashed only when the challenger wins. The code slashes the
  minority on both outcomes. Pick one and make the table match.
- The proposer can be any address, including the worker. That is safe only if challenges are reliable, so it
  depends on the panel-capture fix above.

- Verdikta judge-only mode: **unprobed**. The integration could be as simple as an adapter that accepts their signed verdict, or it could require a prepay escrow that changes the economic model.
- Venice direct endpoint (bypassing the proxy): **unprobed**. If it signs verbatim bytes, it is a free TEE fix.
- 0G Direct mode with pre-normalized request: **unprobed**. A $0.10 test.
- The minimum review window for the re-execution judge is 15h, which may be too long for fast bounties. If demand pushes toward sub-15h review windows, the judge windows need to shrink, which requires a shorter `INCLUSION_MARGIN` — currently pinned to the OP Stack forced-inclusion delay.

---

*Gas measurements from `forge test --match-path 'test/redo/judge/*' -vv` on 2026-12-02. Bond constants (`CHALLENGER_BOND_BPS`, `SEAT_SHARE_BPS`, `SEAT_SLASH_BPS`) are design parameters, not governance-tunable; changing them requires a new adapter deploy.*
