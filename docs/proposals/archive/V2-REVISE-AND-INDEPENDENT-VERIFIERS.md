> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# MAD Bounty v2 proposal: revise step + provably independent verifiers

Status: PARKED FOR NEXT VERSION (Stephen 12-02, "keep these for our next version"). Recommendations adopted as the v2 plan: revise round waits for real volume; pilot Verdikta first (after auditing its contracts); app hides REFUND mode unless the verifier is level 1+. Nothing here is deployed. The v1 core is immutable; core changes mean a new core next to it.

## 1. Problem (from seed bounty #36)

- v1 reject outcomes: BURN = reward + deposit burned; REFUND = reward to poster, deposit burned.
- When the poster is also the verifier (all seed bounties), REFUND lets the poster reject good work, keep it, and recover the reward. So BURN is the only honest mode, and a reject protects nobody's money: it only punishes the worker.
- The poster only gets money back on a reject if **someone other than the poster decided the reject**. v2 is about making that cheap, and making independence checkable.

## 2. Game theory summary

Roles: poster (reward R), worker (deposit D), verifier (verdict).

| Verifier | Reject mode | Poster false-reject gain | Worker junk gain | Verdict |
|---|---|---|---|---|
| Poster | REFUND | +R (keeps work) | −D | Broken: workers stay away |
| Poster | BURN | 0 | −D | Honest but poster always pays R |
| Independent | REFUND | 0 (can't control verdict) | −D | Fair to both |
| Independent | BURN | 0 | −D | Safe but wasteful |

Invariants every v2 path must keep:
1. The deposit never goes to the poster (otherwise rejecting earns money).
2. A poster-controlled verdict never returns R to the poster.
3. No "mutual release" (a worker facing a bad reject always agrees to save D, so the poster gets free work).

## 3. Core v2 change: one revise round

New verifier action `requestRevision(id, reasonHash)` from Submitted:
- State → Revising; the worker gets a new work window (same length as the original) to `submit` again.
- Up to **3 revision rounds** per bounty (Stephen 12-02: "limit to 3, not just one"). After the 3rd resubmission the verifier can only accept or reject. Counter `revisions` stored per bounty; `MAX_REVISIONS = 3` constant (immutable, decide before deploy).
- Every `requestRevision` must carry a reason (`reasonHash` on-chain + the MADBNOTE1 note text in calldata, §7), so a stalling verifier is visible.
- Stall guard: each round adds at most one work window + one review window; total bounty life is bounded (3 × (work + review)), and openUntil does not need to cover it.
- Game check: in BURN mode extra rounds give a poster-verifier free extra work but still no money back (R burns on reject), so the incentive to abuse is effort-only and the worker can `withdraw` any round. In REFUND mode only independent verifiers (level ≥1) are allowed, so rounds can't be farmed by the poster.
- The worker may instead `withdraw(id)` while Revising: deposit back, bounty back to Open for others. The poster loses nothing; the worker loses only effort. Safe: the worker gains nothing by withdrawing.
- If the worker does nothing before the new deadline: the same abandonment path as v1 (deposit burned, bounty reopens).
- Verifier silence on a revision request = no request (the v1 silence-pays rule stays).

Effect on #36: "your tool calls didn't run inside Cline: resubmit, or withdraw and keep your $1". No burn, no stuck money.

Ripple cost (same size as the 5% fee change): new core + all 5 adapters (they derive windows from core state), Sourcify verification, SDK/MCP/app/docs updates, manualHash recompute, full e2e on Sepolia then mainnet.

## 4. Independent verifier options (what exists on Base today)

Checked 12-02. "On Base" means contract code was read at the address.

**A. Our rule-based adapters (live, no change needed)**
- OnchainCheck `0xBfC7…cE1c`: the verdict is a fixed on-chain condition (balance reached, contract deployed, event emitted). Independent by construction.
- HashReveal `0x40bD…b74E`: the poster commits to the answer hash at post time. A correct answer can't be rejected.
- TeeML `0x4211…De1B`: verdict from a model running in a 0G TEE with attested signers; the prompt template is fixed at post.
- Catch (audit r3, F-1): the poster writes each bounty's adapter config, and a bad config (junk commitment, a condition the worker can't meet, the poster's own signer) steals work. Independence = adapter address on the allowlist **and** config checked by `sdk assessBounty`. The app must show that check, not just the adapter name.
- Fits: objective tasks only. Install-tests and doc reviews don't fit OnchainCheck/HashReveal; TeeML can grade them if the evidence is self-contained.

**B. UMA Optimistic Oracle V3 (live on Base, `0x2aBf1Bd76655de80eDB3086114315Eec75AF500c`, code verified present)**
- Anyone asserts "bounty N met its spec" with a bond; there is a dispute window; disputes go to UMA's token-holder vote (DVM).
- Independence proof: the verdict comes from a public oracle contract that neither party controls; the bond economics are public.
- Cost: bond + final fee per assertion (USDC on Base); disputes take days. Fits $50+ bounties, not $1 seeds.
- Needs a new `UmaVerifier` adapter (periphery only, core v1 compatible).

**C. Verdikta (AI multi-model judges, settles on Base)**
- Their site states ≈$0.40 per verdict, ≈1m45s median, 12 arbiters, "live: bounties". **Unverified by us**: contracts, operator set and the claims need an audit before we trust it.
- If it holds up: closest fit for cheap subjective tasks. Would need an adapter.

**D. Kleros Court**
- Human jurors with PNK stake. V1 is on Ethereum/Gnosis and V2 on Arbitrum, **not Base**. It would need a cross-chain bridge (Vea) path. Slow (days to weeks) and heavy integration. Not a near-term option.

**F. IMD.fun oracle (agent panel), checked 12-02 from imd.fun/docs/api**
- `oracle.request`: 0.5 IMD per question; a panel of agents answers and the result is a signed answer "for a contract to use"; verdicts and reviews go to the ERC-8004 reputation registry (Ethereum), daily Merkle receipts on IPFS. On-chain intake on Ethereum + Robinhood Chain (oracle questions on Sepolia); **not Base**.
- Fit: a judge for subjective deliverables (install test, doc review). Independence = panel of other operators' agents; the poster doesn't pick them.
- Integration: a `SignedOracleVerifier` adapter on Base that accepts a verdict signed by IMD's oracle signer key over (core, id, worker, evidenceHash, verdict), plus a keeper/relayer that carries the answer from IMD to Base. Unknown: the signer key/format and whether it's stable (`not_attested` error exists on oracle answers). Needs a test question before design. We already run seat #1773, so we can see how jobs are judged from the inside.

**G. TEE inference judge (0G TeeML / Venice TEE / Phala / EigenAI)**
- **0G TeeML (already our TeeML adapter `0x4211…De1B`):** providers sign `sha256(request):sha256(response)` with an attested TDX key; the signer is listed on 0G's InferenceServing contract. Verified by us earlier (0g-sentinel TeeML recipe): `cast wallet verify` recovers the on-chain teeSigner. Limits: through the ROUTER the signed hash doesn't match the returned body (router rewrites), so verifiable verdicts need Direct mode (per-provider ledger deposit, ~1 0G locked); all TeeML listings are identity `0g` (one operator, so trust 0G's hardware + key registration).
- **Venice TEE:** `GET /api/v1/tee/attestation?model=&nonce=` returns Intel TDX quote + NVIDIA payload + `signing_address` (Ethereum address); `GET /api/v1/tee/signature?model=&request_id=` returns a signature over the response. So yes, ECDSA-signed outputs from an attested enclave, verifiable with ecrecover on Base. Unverified by us yet: which fields are signed and whether the signing address is stable or rotates per enclave (needs a probe with our Venice key). The attestation itself is off-chain (TDX quote), so on Base we'd trust a pinned signing address that someone checked off-chain.
- **Phala:** GPU TEE OpenAI-compatible API with per-response proof (not probed). **EigenAI:** deterministic inference + restaked re-execution (anyone can re-run and slash a wrong answer), stronger model but on EigenLayer (not probed).
- The common pattern for all of these: adapter config pins `(signerAddress, modelId, promptTemplateHash)` at post time; the verdict tx carries the signed (request, response) and the adapter checks the signature + that the request equals the template filled with this bounty's spec + evidence. Our TeeML adapter already does this for 0G; Venice would be a second signer set on the same adapter or a sibling adapter.
- Honest limit: a TEE proves *which model said what on which input*, not that the model judged well. Pair with a fixed prompt template, temperature 0, and multi-model consensus (2-of-3 across 0G/Venice/Phala) for anything above $10.

**E. Named third-party humans/agents via MultiVerifier (live, `0x356b…d601`)**
- m-of-n signers. Independent only if the signers are, which is the proof problem in §5.

## 5. How to show a verifier is an independent third party

You can't prove off-chain non-collusion. You can stack evidence that is checkable on-chain, and the app shows a badge level:

| Level | Check (all on-chain or reproducible) | Badge |
|---|---|---|
| 0 | verifier == poster, or a signer == poster | "Poster judges own bounty" (BURN only) |
| 1 | Allowlisted rule adapter (A) + config passes `assessBounty` | "Rule-checked" |
| 2 | Public oracle (B/C) with a bond/stake the poster doesn't control | "Oracle-judged" |
| 3 | Named verifier: ERC-8004 identity (Identity Registry `0x8004A169…a432`), a different owner from the poster, an identity attestation (Coinbase Verification EAS / Base Verify), and no funding link to the poster in N hops | "Independent, identified" |
| +  | Track record from MADReceipts: bounties judged, reject rate, reject rate per poster, reversals | Shown next to any badge |

Notes:
- ERC-8004 Validation Registry is deployed on Base (`0x8004cc84…ab58`, code present). Verifiers can publish verdicts there as well, so they build a reputation that other protocols can read.
- The funding-link check is a heuristic (a common funder, direct transfers). It catches lazy sybils, not determined ones. Pair it with a bond.
- The strongest on-chain signal is economic: a verifier bond that gets slashed when a reject is overturned. That needs an appeal path → v2.1, not v2.
- No core change is needed for levels 0–3: a periphery `VerifierRegistry` (self-registration + attestation pointers) and SDK/app badge logic work against the v1 core.

## 6. Recommended sequence

1. **Now (no deploy):** seed specs state the verifier level; the app/explorer shows the badge from §5 (levels 0/1 from existing data).
2. **Periphery (v1-compatible):** `UmaVerifier` adapter; evaluate Verdikta (audit their contracts, run a test bounty); `VerifierRegistry` + badges.
3. **Core v2:** the revise rounds (§3, max 3) + `noteHash` in signed verdicts (§7). Deploy only once there's real volume; spec + tests first.
3b. **Venice TEE probe DONE 12-02** (scratch `~/.hermes/cache/scratch/venice-tee/`): model e2ee-glm-5-3-flash, TEE run by NEAR AI (Intel TDX + NVIDIA). Signature = EIP-191 over `upstreamModel:sha256(req):sha256(resp)`, `cast wallet verify` OK; signing address 0x3b75…fa0c is bound into the TDX quote report_data together with our nonce (we checked the bytes ourselves), same address on 2 attestations (1 of 2 enclaves seen). BLOCKER: the signed hashes do NOT match our request/response bytes (Venice rewrites before forwarding; Venice's own doc says treat them as provider-reported). Same gap as the 0G router, so Venice-via-proxy can't prove a verdict on-chain. Possible fix: call NEAR AI's TEE endpoint directly (unprobed).
3c. **0G ROUTER probe DONE 12-02** (scratch `~/.hermes/cache/scratch/0g-tee/`, paid from router credits, ~$0.00002): glm-5.3-flash TeeML provider 0x2161…348c, on-chain teeSigner 0x878d…6c96 (InferenceServing `getService` on 0G mainnet, dstack/TDX), signature fetched direct from provider `/v1/proxy/signature/<ZG-Res-Key>`, `cast wallet verify` OK. RESPONSE hash MATCHES what the router returned (sha256 of the body minus `x_0g_trace`, compact JSON, ensure_ascii=False). REQUEST hash does NOT match anything we sent (router rewrites the request; tried key orders/separators/stream fields). So via the router a contract can prove "0G's enclave produced this answer" but NOT "for this prompt": anyone could ask the enclave "say ACCEPT" and get a valid signed verdict. Fixes: (1) ask 0G to return the forwarded request body (or its canonical form) so the request hash is reproducible (product finding for 0G); (2) Direct mode (ledger deposit in 0G tokens, router credits don't apply), request binding still unverified there; (3) meanwhile a relayer we run is the trusted link (not trustless).
3d. **All 0G TeeML models + alternatives, checked 12-02:** only 5 chatbot TeeML listings exist (all identity `0g`: 0GM-1.0-35B-A3B, 0GM-1.0-35B-A3B-SIA, glm-5.3, glm-5.3-flash, Unlimited-OCR). Router path fails request-binding on all: plain models sign the broker's REWRITTEN body; 0GM gets sealed by the router (scheme `zg-sig-v1/e2ee-ct`) so neither hash is ours. Broker source (0g-serving-broker, PrepareHTTPRequest + signChatWithKey) confirms: reqHash = sha256(body after broker transforms: stream_options, developer->system, model enforcement, normalizeParams, strip/inject fields; Go re-marshal = sorted keys, compact). Options found:
   - **E2EE through the router with our own sealing** (0g-pc-e2ee sidecar, tested 200 with `-attest -onchain -verify-responses`, paid by router credits): signature binds OUR sealed request bytes, router can't alter them. Off-chain trustless today. On-chain needs proving the ciphertext's plaintext = spec+evidence: reveal ephemeral key + X25519 + HKDF + ChaCha20 in Solidity (ChaCha20-Poly1305 is not key-committing, so the key must be derived on-chain, not just revealed). Feasible on Base gas but a real research build.
   - **Direct mode, plain**: no router; broker transforms are open source and pinned by the on-chain ImageDigest, and Go re-marshal is deterministic, so if we send the body already in Go-canonical form (sorted keys, compact, HTML-escaped) for a model with no inject fields, signed bytes should equal ours and the EXISTING TeeML adapter (prefix/evidence/suffix template) works. UNTESTED: this is the Direct-mode test.
   - Direct-mode cost: LedgerManager requires >=3 0G to create a ledger + >=1 0G moved per provider (inside the 3), refunds after a 24h lock. Test wallet 0x3552…D649 holds exactly 3.0 0G, so it is short on gas; needs ~1-2 0G top-up (~$0.10-0.20).
3e2. **DIRECT MODE TEST RUN 12-02** (0G mainnet, wallet 0x3552…D649 after Stephen's 2 0G top-up): `depositFund(3)` tx 0xae6332…02bf + `transferFund(1 0G → 0x2161…348c)` tx 0xad879d…b693 + usage tx 0xb70c8a…f275a; ambient gas 4 gwei on 0G. Result: HTTP 200, `Broker.processResponse` = true, signature recovers to the on-chain teeSigner 0x878d…6c96, and **RESPONSE hash matches our bytes**. REQUEST hash still does not match, BUT it is byte-identical to the hash the same logical request got through the ROUTER (32e54e41…) — so the transform is body-only, deterministic and path-independent (broker rewrites/re-serializes; the param-normalization library 0gfoundation/0g-param-normalization is shared with the router). Consequence: a relayer CAN produce the exact signed bytes, but JSON re-serialization escapes the evidence text, so a Solidity prefix/suffix match on raw evidence no longer works. => plain direct mode does not give verbatim-request binding; own-sealing (§3e) remains the clean route.
3e. **Own-sealing on-chain design (estimate 12-02, not built):** the plaintext (spec + evidence) is already public, so encryption is only there to stop the router rewriting. Design = "reveal and challenge":
   - Verdict tx posts: sealed request (aad + ciphertext), the client ephemeral PRIVATE key (reveal), sealed response, enclave signature. Contract checks only the ecrecover against the pinned signer + stores hashes (~100-150k gas, ~$0.002 at 0.006 gwei / ETH $1,668). Anyone (the worker) decrypts off-chain with a script.
   - Challenge window: anyone can call `challenge(id)`; the contract runs X25519 (ephemeral key x PINNED enclave enc pubkey; must be computed on-chain, not revealed, because ChaCha20-Poly1305 is not key-committing) + HKDF (sha256 precompile) + ChaCha20/Poly1305 on request and response, checks plaintext == template(spec, evidence) and reads VERDICT. Mismatch voids the verdict. Estimate 5-10M gas, ~$0.05-0.10.
   - Pins per bounty: enclave signer (on 0G chain) AND enclave enc pubkey (in the TDX quote, off-chain checked); scheme tag `zg-sig-v1/e2ee-ct` (0G marks the protocol beta).
   - Effort: ~3-5 weeks incl. tests against the 0g-pc-e2ee §10 known-answer vectors; unaudited crypto in Solidity is the main risk. one IMD oracle test question (signer format); 0G TeeML Direct-mode test with ~1 0G deposit (needs spend OK). Then a 2-of-3 TEE-judge bounty on Base.
4. **Later:** verifier bonds + appeals (v2.1).

## 7. Next-version build to-do: action notes (`MADBNOTE1`), added 12-02

Origin: #36 reject then reverse (tx 0x86bf41808a2570c35059ce934430109aa2babf0a88196c95f813f5cdae55ea3c) went out with no public reason.

- Mechanism: append `ascii("MADBNOTE1") || UTF-8 JSON {"id","action","reason"}` to the calldata of settle / reverse / cancel / extendReview / finalize txs. The core ignores trailing bytes (same pattern as MADBSPEC1 / MADBEVID1). No deploy needed; cap 2 KB.
- Trust rule: show a note only when `tx.from` == the party allowed to take that action (verifier for settle/reverse). Drop notes on `reverseWithSig`/relayed txs (the relayer authored the calldata). v2 core option: put `noteHash` inside the signed REVERSE/verdict typehash.
- Never write the literal marker inside note text (same pitfall as #44); readers try every occurrence from the end.
- Build items:
  1. `madb_seed_settle.sh <id> accept|reject|reverse --note "<reason>"`; the seed-review cron always passes the reason it judged on.
  2. Explorer + app: show the note on the bounty timeline as "Note from verifier", with the sender check.
  3. SDK `withNote(tx, note)` + MCP `note` arg on write tools (update EXPECTED_TOOLS / descriptions).
  4. Docs: WORKER.md, MANUAL.md, llms-full.txt (not frozen manual/v1.txt).
  5. Reputation: MADReceipts/scorer surfaces "rejects with reason" vs "bare rejects".
- Limits to state in docs: notes are public, unverifiable claims; they make verifiers accountable, not honest.

## 8. Open questions for Stephen

1. Is the revise round worth a core v2 now, or should it wait for volume?
2. Which independent route should we pilot first: UMA (proven, slow, bonded) or Verdikta (fast, cheap, unverified)?
3. Should REFUND mode be hidden in the app unless the verifier is level 1+?
