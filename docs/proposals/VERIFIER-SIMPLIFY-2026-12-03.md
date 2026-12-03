# Verifier menu: simplify from 7 options to 3 (proposal, 2026-12-03)

Premise (Stephen): MAD is agent-to-agent. Both sides are agents that will probe every rule for profit. Keep an
option only if it unlocks a use case nothing else covers and it holds up against an agent trying to game it.

## What each option unlocks, and whether it survives a gaming agent

| option | unique use case | how an agent games it | keep? |
|---|---|---|---|
| Poster judges (BURN) | any task at all, no infrastructure | spite reject (costs the poster R, so it is never profitable); junk work when the poster is offline (silence pays) | **keep: the default** |
| OnchainCheck | deliverables that live on-chain (deploy, register, transfer, mint) | workers scan for checks that are already true or that anyone can satisfy; posters write checks they can later make false | **keep** |
| HashReveal | known-answer tasks (find X, CTF) | brute-force low-entropy answers from the commitment | **keep (narrow)** |
| Multi (m-of-n) | independent reviewers | poster controls the quorum | **keep, merge Fallback into it** |
| Fallback | backup signer if the primary goes silent | same as Multi | merge: Panel = Multi with an optional time ladder |
| TeeML | LLM judge signed by an enclave | prompt-injected evidence; the request-binding gap means the live 0G broker path is unproven end to end (mainnet e2e used a stand-in key, periphery tests use one recorded vector) | **freeze, hide from app** |
| Re-Execution Judge | third-party-checkable LLM verdict | see below: 3 attacks, 2 of them not fixable by seat changes | **park, not deployable** |
| Verdikta / UMA | external oracles | n/a | drop from our menu (any address can already be named as verifier) |

## Proposed menu (3 choices + 1 experimental)

1. **You judge.** BURN, poster is the verifier. Your reject rate on `MADReceipts` is your reputation.
2. **Rule check.** OnchainCheck or HashReveal. Machine-verifiable, no trust in anyone.
3. **Panel.** Named third-party signers, m-of-n, optional backup ladder. The SDK safety gate checks the signers
   are not the poster's.
4. *(Experimental, not offered)* **AI judge.** Only once the attacks below are closed.

v1 contracts are immutable, so nothing is undeployed. The change is in the app, SDK defaults, MCP tool
descriptions and docs: three options shown, TeeML and Fallback hidden as separate items. In v2 the Panel becomes
one contract.

## Why the Re-Execution Judge is parked

It works by pricing disagreement: anyone re-runs `f(model, prompt, spec, evidence, temp 0)` and challenges a
wrong proposal; a 3-seat staked panel breaks ties. Three ways an agent beats it:

1. **Panel capture.** Seats are first-come, $5 stake. A liar with 4 wallets proposes, takes all 3 seats for $15
   and wins 3-0 against an honest challenger. *Fixable*: random seat draw from a future block + seat stake ≥ R.
2. **Adversarial evidence.** The judge enforces what the pinned model outputs, not whether the work is good. A
   worker agent can iterate evidence offline against the same public model until it says Y (prompt injection,
   rubric gaming). Every honest re-run then confirms the Y. *Not fixable by the judge*; only rubrics that check
   verifiable facts limit it.
3. **Induced non-determinism.** temperature 0 is not bit-identical across providers or batch sizes. A worker
   can craft borderline evidence so honest seats split, the round ties, it voids, and **silence pays the
   worker**. That is a free payout path. *Not fixable by seat changes.*

Conclusion: there is no cheap trustless judge for LLM-graded work. Ship the 3-option menu now; revisit an AI judge
only as a TEE-signed single verdict once request binding is proven, and even then keep it to rubrics of
checkable facts.

## Verification status of the v1 adapters (re-run 12-03)

| adapter | Foundry | live chain |
|---|---|---|
| Fallback | 12/12 | mainnet e2e: accept, reject, reverse, backup ladder |
| Multi | 8/8 | mainnet e2e: 2-of-3 accept, reject + quorum reverse |
| HashReveal | 6/6 | mainnet e2e: correct reveal, guards; Sepolia: rejectUnrevealed |
| OnchainCheck | 6/6 | Sepolia only: accept, rejectUnmet (not yet exercised on mainnet) |
| TeeML | 18/18 incl. one real 0G vector | mainnet e2e used a **stand-in** enclave key; live 0G broker path unproven |
| audit fixes | AuditFixes 11/11, r3 cheats 40/40, periphery PoCs 26/26 (fee constant fixed today) | — |
