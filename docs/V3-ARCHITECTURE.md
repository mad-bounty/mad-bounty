# MAD Bounty v3 | Architecture and acceptance criteria

Candidate, not deployed. Existing v1/v2 escrows, SDK 3.x (v2 core), frozen manuals and addresses remain unchanged. Build for humans and autonomous agents on equal terms. No operator, proprietary feed, admin, upgrade, protocol signing service or mandatory arbitrator. Public source, pinned chain + contract + job id; deployment addresses unset until verified. No real money in development.

## One escrow, three Mode variants, two assurance paths

One immutable standard token per deployment (Base USDC first, MAD as separate deployment), immutable fee recipient, no pooled discretionary withdrawals. ERC20 exact receipts. R = poster reward, D = worker stake equal to R. Fee floor(R/20) only on successful payment. Distinguish financial credits from actual withdrawals. A separate poster-funded finalizer tip T, declared upfront, returned on normal close, paid to the caller of an expired-phase close. No fee on refunds or sinks. Permissionless progress requires someone to call; never advertise guaranteed progress.

The core `Mode` enum has exactly three variants: `MAD`, `VerifiedJudge`, `VerifiedRule`. Two assurance paths run through them: bilateral risk (MAD, the poster reviews) and verified acceptance (VerifiedJudge, subjective named-judge adjudication; VerifiedRule, objective deterministic rule). Only VerifiedRule is objective verification; the named judge is subjective, not bilateral.
- **MAD (bilateral risk, not verification).** The poster reviews. Acceptance credits R-fee+D to the worker. Rejection sinks R+D after 24h cooling, reversible only by the poster; no refund for rejecting. After valid structural delivery, silence pays the worker, explicitly recorded as a timeout, NOT verified. This is bilateral risk, not an objective quality guarantee. Explain poster indifference and incentives under review costs, sabotage and collusion.
- **VerifiedJudge (subjective adjudication by a named judge; not bilateral, not objective verification).** The poster names a judge (address incl contract wallets/panels) who explicitly accepts the exact funded terms before any claim. The judge can revise or decide, with reasons. Judge silence is unresolved: D returns to the worker and R is sunk without a fee; the worker is never paid as verified. Document risks incl unpaid effort and collusive silence.
- **VerifiedRule (deterministic, objective verification).** The rule is checked atomically during submission: `keccak256(body) == ruleCommitment` (the hash of the inline body is compared, never the raw body against the commitment; artifactDigest = keccak256(body)). A failed proof reverts, the worker may retry before the deadline, and a timeout never overrides an objective result. Before approving or staking, clients must locally verify the exact candidate bytes (1–2048 bytes, no trimming) against the funded commitment. A raw claim does not check this condition. Without a matching delivery the worker risks the full stake. No mandatory external verifier in MAD.

## What "destroy" means in the candidate code

Source of truth: `src/v3/MADBountyCoreV3.sol` at this commit. Where earlier draft language says a rejection "burns" or "destroys" value, the code **sinks** it: `_sink` allocates a fixed-beneficiary pull credit to `BURN` (the dead-address constant, legs `SinkReward` / `SinkStake`, tallied in `sunkOf`).

- A sink is an accounting allocation, not a token call, not a transfer and **not a supply burn**. No closing path calls the token; closing only writes credits.
- The credit is fixed to `BURN` and cannot be redirected. Anyone may later call `withdrawFor(id, BURN)`; the transfer then goes to the dead address and is unrecoverable. Only that later withdrawal moves tokens, and it reduces the contract's balance, not necessarily the token's total supply — a dead-address balance is not a burn.
- A credit is not cash and not a withdrawal. `withdrawnOf` tracks actual transfers; `creditedOf` and `sunkOf` track allocations.
- So "burned" in older prose means "allocated to the dead-address credit". Say "sunk" or "allocated to the dead-address credit" in new text, and never imply supply reduction, a treasury receipt, or a payment to the poster, a judge or any rejecting party.

## Value flows as implemented

- Fee f = floor(R/20), charged only in `_payAccepted` (accept, MAD timeout, VerifiedRule submit, reversal). Never on cancel, expiry, rejection or sink.
- Tip T: 0 < T <= floor(R/20) enforced at post, so R < 20 has no valid tip and cannot be posted. T returns to the poster on accept, cancel and reversal; the caller of `expireOpen`, `expireWork`, `expireReview` or `finalizeReject` receives T. T is never paid from forfeited value.
- Before claim only: cancel (poster) or expireOpen (anyone) returns R; expireOpen pays T to the caller. Claimed, missing first delivery (`expireWork` round 0): refund R, sink D, caller gets T. Missing revised delivery: sink R and D, caller gets T; the poster does not appropriate them.
- MAD reject: state Rejected, 24h cooling. Poster `reverse` during cooling pays as accepted and returns T. After cooling `finalizeReject` sinks R+D and pays T to the caller. No refund of R on rejection.
- VerifiedJudge reject: immediate, sinks R+D, returns T to the poster. VerifiedJudge silence (`expireReview`): D returns to the worker, R sinks, no fee, outcome Unresolved, caller gets T.
- MAD silence (`expireReview`): the worker receives R-f+D. The caller receives T once as a separate credit, including when the worker calls. Outcome TimeoutPaidWorker; recorded as timeout, not verified.
- VerifiedRule submit: an inline body whose keccak256 equals ruleCommitment settles in the same call (`keccak256(body) == ruleCommitment`; the raw body is never compared to the commitment), outcome AcceptedRule, fee charged, T returned to the poster.
- In a double sink both R and D go to the same dead-address credit; the worker's stake and the poster's reward have no human beneficiary.

## Data and interface

Bounded, mandatory inline spec, evidence and feedback bytes in events, with hashes computed by core, not supplied as opaque attestations. Typed delivery: exactly one of (a) an inline body whose artifactDigest = keccak256(body), (b) a typed content-addressed reference plus artifact digest, (c) a typed encrypted reference for confidential jobs. A plaintext secret is never a delivery. Typed references are checked structurally only; a nonempty payload is not proof of quality or remote availability. Clients validate schema, reject naked hash-only claims, never auto-execute evidence or publish secrets. Retrievable terms, actor, round, deadlines, reasons, outcome, balances and moves reconstructable from logs + state. Handle reorgs; report missing history. Keep identifiers independent across cores. Generate clients from compiled ABI, never invent deployment addresses. No v3 wallet default while undeployed.

## Binding corrections following the first economic review (supersede conflicting draft language)

Named judge silence: mark unresolved, return D to worker and irrevocably sink R without a fee; refunding R rewards collusive silence. This deters free work but cannot guarantee honest adjudication. Only the poster reverses a MAD rejection during cooling; named rejection is immediate. Tip must be positive and at most 5% of reward; it is paid to whoever closes an expired phase and returned to the poster on normal close. Underpriced tips remain a liveness risk. Use fixed-beneficiary pull credits for the dead address as well, with no token calls during closing, distinguishing allocation from actual transfer. No assumed v2 router compatibility. Deterministic mode verifies the inline body itself (artifactDigest = keccak256(body) = ruleCommitment), not an unrelated proof: the comparison is hash-of-body against the commitment, never the raw body. A named judge's acceptance is verified but subjective, not bilateral. Remove the redundant proof field. All inline deliveries bind their body digest; remote delivery uses a typed reference plus digest, not a plaintext secret. Require claim to bind termsHash and submit to bind expected round. These are implementation requirements, not deployment claims.

## Acceptance

1. Forge unit/fuzz: all three modes, exact boundaries, cold starts after six months, consent, role checks, stale actions, revisions, expiry paths, withdrawal isolation, conservation and double-close. Bytecode under EIP-170.
2. Independent economic review and per-transition caller/payoff table. Local two-party and verified flows with no MAD infrastructure; worker reads revision without side channel; independent reader reconstructs and reconciles outcomes. Regression: wrong proof plus total inactivity cannot pay worker.
3. SDK, MCP, AI SDK, web, portable indexer, CLI/skills and public docs wired to same ABI; explicit v3 selection, no silent fallback. Clean install and isolated human/agent tests, legacy compatibility.
4. Source and preview distribution only after verification. No production claim before audited release, confirmed deployment, onchain readback, and independent walkthrough. Keep pilot suspended. Never release secrets or private operator history.
