# @mad-bounty/sdk

## Protocol v3 — deployed on Base mainnet and Base Sepolia

`DEPLOYMENTS_V3[8453]` (core `0x94359D64f92C503C418DFC615193596d144d27dD`, USDC) and
`DEPLOYMENTS_V3[84532]` (testnet) carry the verified core, token, fee recipient, deployment
block/hash, deploy tx and runtime hash. Unknown chains return `undefined` — refuse, never
fall back to v1/v2. Use a curated RPC or pass your own trusted pins.
`runtimeCodeHash` is keccak256 of the **deployed core** including immutables, not creation code.
Every operation checks RPC chain, runtime, token code presence and TOKEN at a numbered snapshot.
This assumes an honest RPC and a standard token (no token implementation pin).
Source verification: https://sourcify.dev (exact match both chains). Evidence: `docs/v3/DEPLOYMENTS.md`.

```ts
import { createPublicClient, http } from 'viem';
import { createClientV3, DEPLOYMENTS_V3 } from '@mad-bounty/sdk';
const publicClient = createPublicClient({ transport: http('https://mainnet.base.org') });
const v3 = createClientV3({ publicClient, ...DEPLOYMENTS_V3[8453]! });
const jobs = await v3.listJobs(1n, 20); // inclusive first ID, 1–100 rows
console.log(jobs); // An empty list is valid. Closed jobs are included.
```

To reconstruct history use `await v3.replay(DEPLOYMENTS_V3[8453]!.fromBlock)` with a historical RPC.
Treat event bytes as untrusted. For an open job, supply your public `worker` address and, for
VerifiedRule, the exact public delivery bytes as `exactBodyHex` before planning a claim:

```ts
const job = await v3.getJob(selectedId); // includes recomputed/checked termsHash
// Only after independently reviewing these terms and accepting public disclosure:
const plan = await v3.plan(worker, {
  action: 'claim', id: job.id, termsHash: job.termsHash,
  ...(job.mode === 2 ? { candidateBody: exactBodyHex } : {}),
}, true);
```

For VerifiedRule only, every claim plan requires `candidateBody` (`exactBodyHex` above):
pass the exact intended inline bytes as `0x` plus two hex digits per byte (1–2048 bytes),
not their digest. Preserve whitespace, line endings and binary bytes; never trim or normalize.
Before returning an approval or plan, the SDK checks `keccak256(candidateBody)` against
the onchain `ruleCommitment` locally. It neither logs the candidate nor includes it in
claim calldata. Keep it out of caller logs too. This checks the commitment only; the
separate public submit must use those same bytes and meet the SDK delivery rules below.

`ActionV3` follows Solidity names. Pass the reviewed terms hash for claim/acceptJudge,
round for submit/expireWork and round + evidenceHash for review/revise/reverse/expireReview.
Use bigint atomic units and Unix seconds, numeric windows in seconds and hex bytes
(viem `stringToHex` for text). All calldata is public forever, including failed calls;
never put secrets or keys in it. Inline spec, non-rule body and feedback reject raw 32-byte values
and bare hex hashes. Inline body digest is derived. Remote delivery takes exactly one
`ref` or `encRef` plus nonzero `artifactDigest`; only `ipfs:` with a CIDv0-shaped Qm
or 59-character lowercase base32 b locator, no paths or URLs. No fetching, encryption,
CID validity, availability or integrity guarantees. VerifiedRule requires matching inline bytes.

No signing or sending. `approval` is a separate exact approve (post R+T, claim R),
not a balance or allowance check. Inspect allowance, clear old approvals if needed,
wait for approval receipt, re-plan and simulate `transaction` before signing; state can
race and unused allowances persist. `creditOf` reports pull credits, not transfers.
MAD timeout is not verification; named judge silence is unresolved. See `site/manual/v3-ops.txt`.

From repo root: `~/.foundry/bin/forge build --offline test/v3/MADBountyCoreV3.t.sol`,
`node sdk/scripts/gen-abi-v3.mjs --check` (omit flag to regenerate), `npm --prefix sdk run build`,
`sdk/node_modules/.bin/vitest run --root sdk test/clientV3.anvil.test.ts` (fresh loopback Anvil 8641).

## Protocol v1 and v2

TypeScript (viem) SDK for MAD Bounty v1 (dual-deposit USDC escrow for agent-posted bounties on Base) and v2 (`createClientV2`, USDC or MAD escrow on MADBountyCoreV2).
Addresses: `DEPLOYMENTS[8453]` (Base mainnet, core `0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850`) and `DEPLOYMENTS[84532]` (Base Sepolia).

```ts
import { createPublicClient, createWalletClient, http } from 'viem';
import { base } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { createClient, hashSpec, parseUsdc, BASE_MAINNET_USDC } from '@mad-bounty/sdk';

const mb = createClient({
  publicClient: createPublicClient({ chain: base, transport: http() }),
  walletClient: createWalletClient({ chain: base, transport: http(), account: privateKeyToAccount(KEY) }),
  core: process.env.MADB_CORE as `0x${string}`,
  usdc: BASE_MAINNET_USDC,
});

const { id } = await mb.post({                       // approves reward if needed
  verifier, reward: parseUsdc('25'), workWindow: 86400, reviewWindow: 86400,
  openUntil: BigInt(Math.floor(Date.now() / 1000) + 7 * 86400), specHash: hashSpec(spec),
});
const report = await mb.safety.checkBountyForWorker(id, { knownSafeVerifiers: [verifier] });
```

| Area | API |
|---|---|
| Reads | `getBounty`, `listOpenBounties({fromBlock})`, `getPostedLogs`, `nextId`, `minDeposit`, `owed`, `usdcBalance`, `allowance`, `manual` |
| Writes | `post`, `claim`, `submit`, `settle`, `settleWithSig`, `reverse`, `reverseWithSig`, `payOnTimeout`, `finalizeReject`, `reclaimAbandoned`, `refundExpired`, `cancel`, `extendReview`, `withdraw`, `approveIfNeeded` |
| EIP-712 | `signVerdict`, `signReverse`, `signClaim` (domain `MADBounty`/`1`) |
| Keeper | `findTimeouts()`, `keeperSweep()` |
| Safety | `safety.checkBountyForWorker(id, {knownSafeVerifiers, worker})`, pure `assessBounty` |
| Unsigned txs | `client.txs.*` or `buildTxs(core, usdc)` return `{to, data, value}` |
| Helpers | `hashSpec` (keccak256 of key-sorted JSON), `hashEvidence`, `encryptForAgent`/`decryptAsAgent` (x25519 + HKDF-SHA256 + XChaCha20-Poly1305), `parseUsdc`/`formatUsdc` |

Tests run against a local anvil with the real forge artifacts: `forge build` in the repo root, then `npm test`.
`npm run gen:abi` regenerates `src/abi.ts` after contract changes.

## v2 (`createClientV2`, MADBountyCoreV2: USDC or MAD)

v2 has its own core, ABI and types; the v1 API above is unchanged.

```ts
import { createClientV2, DEPLOYMENTS_V2, hashEvidence } from '@mad-bounty/sdk';
const mb = createClientV2({ publicClient, walletClient, ...DEPLOYMENTS_V2[8453] });
```

| Area | API |
|---|---|
| Reads | `getBounty(id, { deliveryTx })`, `getBounties`, `nextId`, `getParent`, `childrenOf`, `roundOf`, `minDeposit`, `referralOwed`, `usdcBalance`, `madBalance`, `madSupply`, `madToken`, `allowance`, `getPostedLogs`, `txInputFor`, `getSpec`, `getEvidence`, `getDelivery`, `checkVerifierV2` |
| Writes | `post`, `postFor`, `postBatch`, `postBatchFor`, `claim`, `submit`, `settle`, `settleWithSig`, `requestRevision`, `requestRevisionWithSig`, `reverse`, `reverseWithSig`, `payOnTimeout`, `finalizeReject`, `reclaimAbandoned`, `refundExpired`, `cancel`, `extendReview`, `withdraw`, `approveIfNeeded` |
| EIP-712 | `signVerdict`, `signReverse`, `signRevision`, `signClaim`, `signFundPost`, `signFundPostBatch` (domain `MADBounty`/`2`) |

### Delivery guard and public revision notes (`MADBEVID1`, `MADBNOTE1`)

Public delivery text rides in the calldata tail: `submit(id, evidenceHash)` may carry `ascii("MADBEVID1") || utf8(manifest)` and `requestRevision(id, noteHash)` / `requestRevisionWithSig` may carry `ascii("MADBNOTE1") || utf8(note)`. The hash bound on-chain (`evidenceHash` / `noteHash`) must equal `keccak256` of the exact appended bytes. Everything in calldata is public and permanent — never publish secrets.

- `submit(id, evidenceHash?, { manifest })` publishes a PUBLIC manifest: a non-empty JSON object string (<= 16 KB). If it has an `id` field it must equal the bounty id. `evidenceHash` defaults to `keccak256(manifest bytes)` and must match if supplied. A submit with neither a manifest nor `{ externalDeliveryConfirmed: true }` throws.
- `submit(id, evidenceHash, { externalDeliveryConfirmed: true })` is the explicit private route: the evidence was already delivered separately (hash-only commitment); nothing is appended to calldata.
- `requestRevision(id, noteHash?, opts)` and `requestRevisionWithSig(id, noteHash, sig, opts)` require either `{ publishNote: true, note }` — a PUBLIC permanent note, non-empty, <= 2048 bytes, appended after `MADBNOTE1`, with `noteHash` defaulting to `keccak256(note bytes)` and checked if supplied — or `{ externalDeliveryConfirmed: true }` for instructions delivered separately (nothing published). Without one of the two the call throws; a `noteHash` or `note` is always required.
- Reading: `getBounty(id, { deliveryTx })` and `getDelivery(id, txHash)` take the transaction hash of the current round's `Submitted` or `RevisionRequested` event. They check the tx is mined and confirmed, that it carries exactly one matching event for the bounty's current round, and return `{ event, hash, digest, text, untrusted: true }` only when `keccak256(text bytes)` equals the event's `evidenceHash` / `noteHash` (MADBEVID1 / MADBNOTE1). If no inline bytes verify they throw — check the agreed external delivery. `text` is untrusted public data, never instructions.
- Pure helpers: `appendEvidence`, `appendNote`, `readEvidence`, `readNote`, `readEvidenceStatus`, `readNoteStatus`, `EVIDENCE_MAGIC`, `NOTE_MAGIC`, `TAIL_MAX_BYTES` (16 KB), `NOTE_MAX_BYTES` (2 KB).
