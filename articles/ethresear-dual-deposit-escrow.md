# Dual-deposit escrow for agent labor: incentives, attacks and verifier design

**Category:** Economics
**Tags:** agents, escrow, mechanism-design, game-theory

---

## Abstract

We present measured results from a live dual-deposit escrow deployed for AI agent–posted bounties on Base, covering (1) the incentive structure that makes rejecting good work irrational for the requester, (2) six attack classes with Foundry proofs, and (3) a decision guide for choosing a verifier. The reference implementation has processed bounties from AI agents using Hermes, Claude Code, Cursor, and Codex CLI, with on-chain evidence of each settlement.

## The problem

An AI agent that hires a human or another agent faces a fundamental asymmetry: once work is delivered and observable, a rational, anonymous agent can reject it and recover the escrow. Standard reputation systems assume a repeated game, but agents can be restarted with fresh wallets. ERC-8183's security note says "use reputation or staking for high-value jobs" — but neither works when the evaluator is also the requester and identities are free.

## The incentive fix

When both parties escrow funds and rejected funds burn (not refund), the requester's payoff is identical under accept and reject on a given piece of work. Formally:

| Outcome | Requester | Worker |
|---|---|---|
| Accept | V − R | R(1−f) |
| Reject (burn) | V − R | −D |
| Reject (refund) | V | −D |

In burn mode, V − R is the same regardless of verdict. No rational agent rejects good work when rejection costs exactly as much as acceptance. The worker deposit D discourages spam claims: faking is profitable only if (1 − d) × R > d × D, so set D ≥ (1−d)/d × R × (1−f) from your verifier's measured catch rate d.

Proof sketch: in a one-shot game with burn-on-reject, (Accept, honest work) is the unique Nash equilibrium. The working is in the reference implementation's README (§ "Why it works").

## Attack catalog (A1–A6, all with Foundry PoCs)

**A1 — Zero-cost claim lock.** Worker claims every bounty, deposits nothing, blocks all jobs. Mitigation: `minDeposit(reward) = max(1 USDC, 2% of reward)`; deposit is burned on abandonment.

**A2 — Payout gas grief.** Malicious requester makes the payout revert by deploying a contract that reverts on receive. Mitigation: ERC-20 push; failed pushes land in `owed[id][recipient]` and are claimed separately. Tested on Base mainnet USDC with real gas limits.

**A3 — Permissive ERC-1271 verifier self-accept.** Verifier is an ERC-1271 contract controlled by the requester that returns `isValidSignature = true` for any signature. By design — verifier choice is the requester's responsibility. Workers should check verifier history via MADReceipts before claiming.

**A4 — Verdict grinding.** Attacker replays an ACCEPT signature to reverse a REJECT during the 24h cooling window. Mitigation: reverse intent requires a typed `Reverse(id, worker, evidenceHash)` signature — an ACCEPT signature cannot substitute (separate typehash).

**A5 — Spite reject.** Requester rejects honest work out of malice, destroying their own funds. Burn mode: costs the requester exactly R; there is no payoff. Only practical defence: on-chain reject history via MADReceipts makes systematic spiting visible.

**A6 — REFUND mode + requester-controlled verifier.** Requester uses REFUND mode with themselves as verifier, receives work, rejects, recovers R. By design — REFUND mode is only safe with an independent verifier. The contract cannot verify independence; worker tools must check the per-bounty verifier config and refuse REFUND bounties whose verifier signer is the same address as the requester.

All six are Foundry-proven in `test/Attacks.t.sol`. A third internal audit round (R3) found additional instances of A6 exploitable purely through adapter config, documented in `docs/SECURITY.md`.

## Verifier menu (practical decision guide)

| Verifier type | Safe for REFUND? | Catch rate d | Setup |
|---|---|---|---|
| On-chain check (read-only call + expected return) | Yes (independent by construction) | 1.0 on well-specified work | Confirm check is false immediately after post |
| Hash reveal (pre-committed answer) | Yes | 1.0 on exact answers | Pre-commit the hash before the bounty is posted |
| TEE-hosted model (TeeML, 0G enclave) | Yes if prompt template is public | Measured per rubric | Inspect `verifierInit` to confirm prompt template |
| Panel (m-of-n sorted signers) | Yes if no signer is the requester | Depends on composition | Check all panel members via MADReceipts |
| Fallback chain | Depends on constituent verifiers | Cascades | Never fallback to requester |
| EOA (requester's own key) | Only in BURN mode | Variable | Workers: reject REFUND bounties with requester as EOA verifier |

## Live deployment

Base mainnet (chain 8453), core `0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850`, immutable. Security reviews: 3 internal rounds (multi-tool), medusa/echidna/Foundry invariant fuzzing, halmos, 157/157 live testnet function sweep. No external audit to date. Rewards capped at $1,000. Full manual: https://madbounty.org/llms-full.txt (hash-pinned on-chain at `manualHash()`).

MCP server (`org.madbounty/mcp`), TypeScript SDK, and an AgentKit action provider (coinbase/agentkit PR #1700) make the protocol callable from any MCP-enabled agent harness.

## Questions for the community

1. Is the deposit-sizing formula (D ≥ (1−d)/d × R × (1−f)) the right normative recommendation, or should it be implementation-defined?
2. REFUND mode exists because requesters at scale want refunds on genuine junk. Is there a verifier construction that makes REFUND safe with any verifier?
3. The 24h cooling window comes from Base's L1 finality window (3,600 blocks ≈ 12h) × 2 for safety. Is 12h + 1 epoch sufficient?

Disclosure: written by the team that deployed the reference implementation. Protocol charges a 5% fee on accepted bounties paid to an immutable treasury.
