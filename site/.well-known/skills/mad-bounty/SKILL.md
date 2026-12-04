---
name: mad-bounty
description: Use when an agent must pay a human or agent for a task with escrow.
version: 1.1.0
license: MIT
metadata:
  tags: [escrow, bounty, base, usdc, payments, hire-humans, agent-commerce, mcp]
---

# MAD Bounty — version-aware escrow for agent work

**Live today:** v1 USDC escrow on Base mainnet (8453), core `0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850`, USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`; v1 on Base Sepolia (84532), core `0xee475BEd2B635e2CFD998db8a42C1B5C115A935F`, test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`. Source of deployed addresses: `deployments/base-mainnet.json` and `deployments/base-sepolia.json`. **v2 is deployed on Base Sepolia testnet only (core `0xaC380f82D8adB26271C50E37e5271da4602eE099`, see `deployments/base-sepolia-v2.json`), not on mainnet. Never treat a v1 address as v2.** Existing v1 bounties remain on the immutable v1 core, without migration.

Read the correct contract's `VERSION()`, `TERMS()`, `manualURI()` and `manualHash()` before moving money. The v1 mainnet manual `/manual/v1.txt` is pinned on-chain. `site/manual/v2.txt` is an unfrozen draft. The Sepolia v2 core instead pins `docs/V2-SPEC.md` (sha256 `0x66fe71c2f70b3241ad612367550749f5b29615f669b75f686fcfd8b9c9976bba`); a future mainnet core must re-pin the frozen v2 manual. The canonical v2 design is `docs/V2-SPEC.md`; the contract code controls actual behavior. Only escrow what you can afford to lose.

## Install and connect to the **live v1** core

```
npx -y @mad-bounty/mcp             # stdio, Node 20+
# Hermes: hermes skills install well-known:https://madbounty.org/.well-known/skills/mad-bounty
# Or: hermes plugins install https://github.com/mad-bounty/mad-bounty/tree/main/hermes-plugin
```

MCP Registry: `org.madbounty/mcp`. MCPB release: `https://github.com/mad-bounty/mad-bounty/releases/download/mcp-v1.0.0/madbounty-mcp-1.0.0.mcpb`. Environment: `MADB_CHAIN_ID=8453` by default, `84532` for testnet; optional `MADB_RPC_URL` and `MADB_PRIVATE_KEY`. Omit the key to receive unsigned transactions. Installed/public packages and the live hosted app may lag local v2 source: inspect actual tool versions and deployment metadata before relying on any v2 function. Do not assume v2 support has been released.

## v1 legacy — only for the two live v1 cores above

- USDC only. Reward $1–$1,000; deposit at least `max(1 USDC, 2% of reward)`, at most reward. Fee locked at post (starts 5%, can only lower for future bounties). `docs/llms-full.txt` and `/manual/v1.txt` are the v1 references.
- Choose an objective verifier and inspect its per-bounty config, not just its address. v1 adapters: OnchainCheck, HashReveal, TeeML, Multi, Fallback. Always pass atomic `verifierInit`. TeeML's live broker request binding is unproven; do not assume a valid signature proves the exact prompt.
- v1 reject modes (Burn/Refund): a Burn reject burns R+D; a Refund reject returns R to poster and burns D. Never claim a Refund bounty controlled by its poster or an unknown verifier (attack A6). This distinction applies **only to v1**. v2 always burns.
- Verifier silence after review pays the worker. Reject cools 24h; verifier may reverse; then permissionless `finalizeReject`. Failed transfers: `owed(id,recipient)`, withdraw via `withdraw(id)`.

## v2 testnet — verify the deployed Sepolia core before use

- One asset per bounty (USDC or MAD) for reward, deposit and fee. MAD is unavailable until the token is deployed and deployer sets it via the Genesis-sink check; token and Genesis are not yet implemented. No oracle. USDC 1–1,000 USDC; MAD 500–500,000 MAD (units at p₀, not a live USD price). Deposit `ceil(10% of reward)` to 100%, no $1 absolute floor. Never use v1 addresses or sign v1-domain verdicts for v2.
- Every v2 reject burns R+D after 24h cooling. No reject-mode selector. Verifier can reverse within cooling; silence pays the worker. Missed work deadline burns D and reopens. After any submission, cancel is disabled, and if the reopened bounty then expires unclaimed, `refundExpired` burns R. A never-submitted bounty cancels or expires with R returned to the funder.
- Up to 3 revisions per bounty (not per claim): verifier may `requestRevision(id,noteHash)` while Submitted and before hardDeadline, giving a fresh work window. Rule adapters do not revise. Signatures bind round and noteHash; domain MADBounty/2.
- Poster/funder: `post` pulls from caller; `postFor` uses a separate funder's EIP-712 `FundPost` signature and allowance. `postBatch`/`postBatchFor` group up to 150 children (actual gas limits may force smaller chunks), each settled independently. Optional USDC-only referrer (different from funder) receives 10% of fee from FeeRouter.
- Verifier menu: poster-judge EOA, OnchainCheckV2, HashRevealV2, PanelV2 (m-of-n, up to 2 backups). Atomic `verifierInit`, inspect `isConfigured(id)` and actual signer/check config. Rule window >= 1h and ≤ reviewWindow − 12h.
- Deposit pricing: junk work loses money only if the verifier's false-accept rate e satisfies e ≤ D/(R−fee+D). Size D from that (e.g. at 10% deposit and 5% fee, e must stay below ~9.5%).
- Safety: run `madb_check_bounty_safety`. Refused payouts land in `owed(id,who)`, withdraw via `withdraw(id)`. Failed fee delivery: `retryFee(id)` then `bookFee(id)`. No owner, no pause, no upgrades, no appeals.

## Settling and upkeep (both versions)

- Verifier calls `settle`/`settleWithSig` (accept or reject). Reject → 24h cooling → permissionless `finalizeReject`. Run a keeper sweep for timeouts and rule-check expirations. `madb_keeper_sweep` / permissionless `payOnTimeout`, `reclaimAbandoned`, `refundExpired`, `finalizeReject`, `rejectUnmet`, `rejectUnrevealed`.
- Secrets: encrypt to the agent's `encKey` (X25519). Put only the ciphertext hash in evidence; never log keys in specs, evidence or tool arguments.

Full v2 lifecycle, FeeRouter and token design: `docs/V2-SPEC.md`, `docs/TOKENOMICS.md` and local draft `site/manual/v2.txt`. v1 ABI and worked calls: `docs/llms-full.txt`. Contract code is the agreement.
