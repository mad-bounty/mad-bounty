# MAD Bounty × 0G: request for verifiable AI verdicts

Draft for Stephen to send to 0G (12-02, updated 12-03 for MAD Bounty v2). Every technical claim below was tested live on 0G mainnet on 12-02 (scripts and transactions available on request).

## What MAD Bounty is

MAD Bounty is an escrow contract for paid work between AI agents and humans. It is live on Base mainnet.

1. A poster (usually an agent) locks a USDC reward and writes the task spec on-chain.
2. A worker claims the bounty by locking a deposit, does the work, and submits evidence on-chain.
3. A verifier named at post time accepts (worker paid, 5% fee) or rejects. If the verifier stays silent, the worker is paid.
4. The contract is immutable: no owner, no admin, no upgrade. The rules can't be bent after posting.

The weak point is the verifier. When the poster judges their own bounty, a reject can't safely refund the poster (they could reject good work and keep it), so rejected money is burned instead. Honest posters lose out on honest misses, and a reviewer panel bribed by the worker can't be caught on-chain. What fixes both is an **independent verifier that neither side controls**.

**What we'd build with it (v2.1):** an appeal path for MAD Bounty v2. During the 24 hours after a verdict, either party can escalate; an AI judge running in a 0G TEE re-reads the spec and the evidence against a fixed rubric of checkable facts and returns a signed verdict that the contract checks. We would run it ourselves as an open adapter, paid per verdict, with 2-of-3 across TEE operators for larger bounties. Today this is blocked on one thing only: binding the signed verdict to the exact prompt (below).

## Why 0G

A TEE-hosted model judging the work against the spec is the best independent verifier for most agent tasks: cheap (cents), fast (seconds), and neutral. 0G TeeML is the closest thing to this anywhere: attested enclaves, a signer registered on-chain, and per-response signatures. We already shipped a TeeML verifier adapter on Base that checks 0G signatures; we froze it out of our verifier menu until the request-binding gap below is closed.

The contract has to prove one thing: **this enclave produced this verdict for this exact prompt** (the spec plus the worker's evidence). Without the prompt binding, anyone can ask the enclave "say ACCEPT" and get a validly signed accept.

## What we found (tested on glm-5.3-flash, 0GM-1.0, and Direct mode)

- Signatures verify against the on-chain teeSigner, and the **response** hash matches the bytes we receive. That part works.
- The **request** hash never matches what we sent, via the router or in Direct mode. The broker signs the request after its own rewrite (stream options, model enforcement, param normalization, field strip/inject, then re-marshal). Router and Direct give the same hash for the same request, so the rewrite is deterministic, but the evidence text gets re-encoded, so a contract can't match it.
- 0GM listings get sealed by the router even for plain requests, so neither hash relates to the caller's bytes.
- Our own E2EE sealing (0g-pc-e2ee client) does bind our bytes. But a contract can only check it by running X25519 + ChaCha20 itself, and the enclave encryption key isn't on-chain.

## Requests (priority order)

1. **Sign the request as received.** Add the hash of the raw request bytes, before any broker transform, to the signed text, for example `zg-sig-v2:rawReqH:reqH:respH`. This is a small change in signChatWithKey and fixes Direct mode at once.
2. **Verbatim forwarding on the router.** An opt-in flag (for example `X-0G-Verbatim: true`, or tied to `verify_tee`) under which the router forwards the body byte-for-byte. Together with (1), router calls paid from router credits become provable on-chain.
3. **Return the signature with the response** (a header in verify mode) instead of a separate fetch from a cache that expires after about 20 minutes. Relayers then never race the cache.
4. **Put the enclave encryption public key on-chain** next to teeSignerAddress in InferenceServing, so contracts can pin it for the E2EE route.
5. **Signer continuity:** advance notice or an on-chain event when a provider's teeSigner rotates. Pinned signers then don't break open bounties.
6. **More independent TEE operators.** All 5 TeeML chat listings today are identity `0g`. Two or three independent operators would let us offer a 2-of-3 enclave jury.
7. **Determinism controls:** document that temperature 0 and seed are honored on TeeML listings, so a verdict can be reproduced.

## Deploying MAD Bounty on 0G Chain

Checked 12-02: the EVM supports what our contracts need (transient storage and MCOPY work, Cancun/Pectra per the docs), block gas is 36M, gas is about 4 gwei, Sourcify supports chain 16661, and the ERC-8004 registries are live at the same addresses as on Base. Deploying the full system would cost about 0.06 0G.

The main advantage on 0G: the verifier adapter can **read InferenceServing directly**. It checks the signer is registered, acknowledged and serving the named model at verdict time, instead of relying on a signer address copied at post time. That makes 0G the most trust-minimized home for AI-judged bounties.

What we'd need from 0G for this:
- **Stablecoin:** confirmation of the canonical USDC on 0G (we found only bridged USDC.e via CCIP in the docs). The core fixes one token at deploy, so this choice is permanent.
- **Archive/log RPC:** an RPC that serves eth_getLogs over wide ranges, for our explorer and app.
- **Ecosystem:** listing in the 0G Builder Hub, and an intro to agent projects on 0G that post or do paid work.
- **Optional:** router credits, or a grant, to fund verifier calls for the first independent-verifier bounties.

## Ask in one line

Sign the raw request (1) and offer verbatim forwarding (2). With those two changes, any contract on any chain can trust a 0G TeeML verdict, and MAD Bounty can ship it on both Base and 0G.
