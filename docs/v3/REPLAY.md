# MAD Bounty v3 — log replay (`sdk/src/v3Replay.ts`)

Status: **preview, local only.** MADBountyCoreV3 is a candidate and is not deployed. There is no v3
address, chain id, deployment block or explorer feed; nothing here supplies a default. Every replay
takes an explicit `chainId`, `core` and `fromBlock` from the caller.

The replay is an operator-independent reader: it needs only a plain JSON-RPC client (read-only
`eth_chainId`, `eth_blockNumber`, `eth_getBlockByNumber`, `eth_getLogs`, `eth_call`). No indexer
service, database, API key or MAD infrastructure is involved. It rebuilds every bounty's lifecycle
from one core's logs, then checks its own work against the contract's state views.

## API

```ts
import { createPublicClient, http } from 'viem';
import { replayV3, v3ReplayToJson, V3ReplayError } from '@mad-bounty/sdk/dist/v3Replay.js'; // preview path

const client = createPublicClient({ transport: http(RPC_URL) });
const replay = await replayV3(client, {
  chainId: 84532,          // explicit; must equal eth_chainId
  core: '0x…',             // explicit MADBountyCoreV3 address; never defaulted
  fromBlock: 0n,           // explicit; must reach back to the core's first Posted log
  // toBlock?: bigint,     // default: the head pinned when the replay starts
  // chunkSize?: number,   // default 2000 blocks per eth_getLogs call
  // reconcileState?: boolean, // default true
});
```

`madBountyCoreV3Abi` is imported from `./abiV3.js` (generated from the compiled artifact by the ABI
lane; this file does not hand-write ABI entries). The replay is not re-exported from `index.ts` here.

`replayV3` either returns a complete `V3Replay` or throws `V3ReplayError` (`code`, `detail`). It
never returns a partial result. `v3ReplayToJson(replay)` returns a JSON-safe copy with bigints as
decimal strings.

### CLI

```sh
cd sdk && npm run build
node sdk/scripts/replay-v3.mjs --rpc http://127.0.0.1:8651 --chain-id 31337 \
  --core 0x… --from-block 0 [--to-block N] [--chunk-size N] [--no-state] [--bounty ID] [--summary|--json]
```

Exit `0` on success, `1` for usage errors, `2` for a failed replay (stderr is one JSON object
`{ok:false,error,message,detail}`). The CLI loads `sdk/dist/v3Replay.js`, so build first. Reads only:
no keys, no transactions. `--summary` prints one line per bounty; its `how=` field carries
`basis=<acceptanceBasis>` and marks MAD acceptance `bilateral-NOT-VERIFIED`, a named judge
`verified-subjective`, an exact rule `verified-reproducible`, and sunk rewards `reward-sunk`. The
default output is JSON.

## What is reconstructed

Per bounty, from its logs in `(blockNumber, logIndex)` order:

| Area | Fields |
|---|---|
| Terms | `mode`, `poster`, `judge`, `worker`, `reward`, `tip`, `fee = floor(reward/20)`, `workWindow`, `reviewWindow`, `openUntil`, `spec` bytes + `specText`, `specHash`, `ruleCommitment`, `judgeAccepted`, `termsHash` |
| Phase | `phase` (`Open`, `Claimed`, `Submitted`, `Rejected`, `Closed`), `status` (`open`, `working`, `review`, `cooling`, `closed`), `round`, `deadline`, `coolingUntil`, `closesAt`, `overdue`, `evidenceHash`, `feedbackHash` |
| Actor | every event keeps `caller` (transaction sender) and the contract-required `actor`; reviews, revisions, rejections and reversals carry the deciding address |
| Inline evidence | `evidence[]`: round, worker, `evidenceHash`, timestamps + review deadline, full `body` bytes and `bodyText`, `artifactDigest`, typed `ref`/`encRef` + text, `inline` flag, tx location |
| Reasons | `reviews[]` (accept/reject + feedback bytes/text), `revisions[]` (from round, new round, new deadline, reason), `rejections[]` (coolingUntil, reason), `reversals[]` (reason) |
| Credits | `credits[]` (beneficiary, leg, leg code, amount, tx location), `sunkEvents[]`, `withdrawals[]`, `creditedByBeneficiary`, `outstandingByBeneficiary`, `credited`, `withdrawn`, `outstanding`, `sunk` |
| Outcome | `outcome`, `outcomeCode`, `resolution` object (below), `acceptanceBasis`, `closedBy`, `closedAt`, `closedTxHash`, `verified` |
| History | `events[]` — every log for the bounty in order |

`R = reward`, `D = stake = R`, `T = tip`. Credits are pull accounting entries, not cash: `credited`
is what the contract allocated, `withdrawn` is what was paid out, `outstanding = credited - withdrawn`.

### Resolution: acceptance basis, verified, timeout

`resolution.kind` is one of `verdict`, `timeout`, `unresolved`, `cancelled`, `expired-open`.
`resolution.acceptanceBasis` says who or what accepted the work:

- `poster` — MAD review acceptance (`Accepted`) or its reversal during cooling (`ReversedAccepted`).
  The poster is the only reviewer, so this is a **bilateral** outcome. It is **not verified**.
- `named-judge` — `AcceptedJudge` in VerifiedJudge mode, by the judge named in the terms. Verified,
  but **subjective**: it rests on that judge's judgement and is not reproducible by a third party.
- `exact-rule` — `AcceptedRule` in VerifiedRule mode. Verified and **reproducible**: anyone can
  recompute `keccak256(body) == ruleCommitment` from the public evidence bytes.
- `none` — anything that is not an acceptance (rejection, timeout, unresolved, cancelled,
  expired-open), and every still-pending bounty.

`verified` is reserved for the two Verified-mode acceptances: `AcceptedJudge` and `AcceptedRule`.
MAD acceptance, including `ReversedAccepted`, is bilateral and `verified: false`; no timeout is
ever verified. `subjective` is true when acceptance rests on a party's judgement (poster or named
judge), `reproducible` only for the exact rule, and `bilateral` only for MAD acceptance.

| Outcome | kind | acceptanceBasis | verified | bilateral | subjective | reproducible | paidOnSilence | rewardSunk |
|---|---|---|---|---|---|---|---|---|
| `Accepted` (MAD poster accepts) | verdict | poster | false | **true** | true | false | false | false |
| `ReversedAccepted` (MAD rejection reversed in cooling) | verdict | poster | false | **true** | true | false | false | false |
| `AcceptedJudge` (named judge accepts) | verdict | named-judge | **true** | false | true | false | false | false |
| `AcceptedRule` (exact rule, atomic on submit) | verdict | exact-rule | **true** | false | false | **true** | false | false |
| `RejectedBurned` (named-judge reject, or MAD cooling expired) | verdict | none | false | false | false | false | false | **true** |
| `TimeoutPaidWorker` (MAD review silence) | **timeout** | none | **false** | false | false | false | **true** | false |
| `ExpiredMissingFirst` (R refunded to poster, D sunk) | timeout | none | false | false | false | false | false | false |
| `ExpiredMissingRevision` (R + D sunk after a revision) | timeout | none | false | false | false | false | false | **true** |
| `Unresolved` (named-judge silence: D returned, R sunk, no fee) | **unresolved** | none | false | false | false | false | false | **true** |
| `Cancelled` | cancelled | none | false | false | false | false | false | false |
| `ExpiredOpen` | expired-open | none | false | false | false | false | false | false |

`rewardSunk` is true exactly when the reward `R` went to the BURN pull credit (`SinkReward`) instead
of being paid to the worker or refunded to the poster: `RejectedBurned`, `ExpiredMissingRevision`
and `Unresolved`. It is false for `ExpiredMissingFirst`, where `R` is refunded and only `D` is sunk.
The same basis is mirrored at the top level as `bounty.acceptanceBasis` and `bounty.verified`.

A MAD silence payment is a `timeout` with `paidOnSilence: true` and is **not** verified work.
Named-judge silence is `unresolved`: the worker's stake is returned, the reward is sunk to the BURN
pull credit, and no fee is charged. "Verified" here means only that a named judge or an exact rule
accepted the work; a named judge's acceptance is still subjective and is not an objective quality
guarantee.

### Sunk and the BURN credit (no double counting)

`Sunk(id, amount, leg)` is an allocation to the dead address pull credit, emitted alongside a
`Credited(id, BURN, amount, leg)` in the same closing transaction. The replay counts the value
once: `sunk` is the sum of `Sunk` amounts, `credits` contains the matching BURN `Credited` lines,
and `credited` includes them (so `credited = withdrawn + outstanding` still holds). `BURN` may only
receive `SinkReward` / `SinkStake` lines, each `Sunk` must have an identical BURN credit (same
transaction and leg, same amount), and `totals.creditsOutstandingToBurn` is the BURN credit not yet
withdrawn. No fee is ever charged on a refund or a sink.

## Integrity checks (all fail closed)

Every failure throws `V3ReplayError` with a `code` from:
`INVALID_CONFIG`, `CHAIN_MISMATCH`, `RPC`, `REORG`, `UNKNOWN_EVENT`, `DUPLICATE_LOG`,
`MISSING_HISTORY`, `SEQUENCE`, `HASH_MISMATCH`, `CREDIT_MISMATCH`, `WITHDRAWAL_MISMATCH`,
`STATE_MISMATCH`.

- **Explicit inputs**: `chainId` must equal `eth_chainId`; `core` must be an address; `fromBlock`
  must be given; `toBlock` may not be in the future; `chunkSize` is bounded.
- **Chunked log reads with stable block hashes**: `eth_getLogs` is called in `chunkSize` chunks.
  For each chunk the hash of the block before it and of its last block is read before and after the
  call; any change is `REORG`. Consecutive chunks are chained: the anchor block before chunk N+1
  must equal the last block hash of chunk N (`REORG` otherwise). Each returned log's `blockHash`
  must equal the canonical block hash (`REORG`), and its `blockNumber` must be inside the chunk
  (`RPC`). Logs must be strictly ordered and unique (`RPC`, `DUPLICATE_LOG`). Every returned log is
  from the core address and decodes to a MADBountyCoreV3 event (`UNKNOWN_EVENT`).
- **Event hashes recomputed**: `Posted.specHash = keccak256(spec)`; `Claimed.termsHash` and
  `JudgeAccepted.termsHash` equal the contract's `termsHashOf` encoding; `Submitted.evidenceHash`
  equals `keccak256(abi.encode(chainid, core, id, worker, round, body, artifactDigest, ref,
  encRef))`; inline `artifactDigest = keccak256(body)`; VerifiedRule body hashes to
  `ruleCommitment`; `Reviewed` and `Reversed` refer to the current round. `RevisionRequested`
  pairs the **new** round with the **previous** submission's evidence hash. The live evidence
  hash is cleared until resubmission; `feedbackHash = keccak256(feedback)`. Hashes and addresses are compared
  case-insensitively, never as supplied attestations.
- **Deadlines recomputed**: `Claimed.deadline = ts + workWindow`; `Submitted.reviewDeadline =
  ts + reviewWindow` (0 for VerifiedRule); `RevisionRequested.newDeadline = ts + workWindow`;
  `Rejected.coolingUntil = ts + 24h`; inclusive action deadlines and strict expiry
  (`expireWork`/`expireReview`/`finalizeReject`/`expireOpen` need `ts > deadline`; `cancel`/`claim`/
  `review`/`revise`/`reverse` need `ts <= deadline`).
- **Sequence and roles**: ids are contiguous from 1 within the scanned range (`MISSING_HISTORY`
  otherwise); an event for an unknown id is `MISSING_HISTORY`; `phase` must allow the event
  (`SEQUENCE`); `msg.sender` (`tx.from`) must be the poster, worker, judge or closer the contract
  requires; `worker != poster`, judge consent before a VerifiedJudge claim, at most 3 revisions,
  `Reviewed(false)` in MAD followed by `Rejected` in the same transaction, and a decision followed
  only by its credits and `Closed` in that transaction.
- **Delivery form**: exactly one of inline body / typed ref / encRef, sizes bounded, inline digest
  bound to the body.
- **State reconciliation** (default on, `reconcileState: true`): at `toBlock`, `nextId` must equal
  the highest replayed id (a higher `nextId` is `MISSING_HISTORY`); every `getBounty(id)` field
  (poster, reward, worker, tip, judge, windows, mode, state, round, outcome, openUntil, deadline,
  coolingUntil, specHash, ruleCommitment, evidenceHash, feedbackHash, judgeAccepted) must equal the
  replayed value; `creditedOf`, `sunkOf`, `withdrawnOf`, every `creditOf(id, who)` and
  `totalOutstanding` must agree (`STATE_MISMATCH` with a capped list of mismatches). Both the enum
  `state` and every field are compared, so a dropped last event is caught even when earlier ids
  are contiguous.
- **Credits and withdrawals**: every `Credited` and `Sunk` must be inside the closing transaction,
  before `Closed`; every `Withdrawn` after `Closed`; `Withdrawn.amount` must equal the full
  outstanding credit of the beneficiary (the contract clears it to zero); `caller = tx.from`; the
  beneficiary is not the zero address or the core. The settlement table for the outcome
  (beneficiary × leg × amount, fee floor(R/20) on successful payment only) must match the observed
  credits exactly (`CREDIT_MISMATCH`).
- **State check failure is fatal**: if the state read itself fails, the replay throws `RPC` rather
  than silently skipping reconciliation.

With `reconcileState: false` the replay is log-only. It still runs every log-level check, but a
history that starts exactly at bounty 1 and happens to end on a consistent prefix cannot be told
apart from a complete one. Use the default unless the caller has another completeness proof.

## Limitations

- **`fromBlock` must reach the core's first `Posted` log** (usually the deployment block). A range
  that begins later but still before id 2 is caught by the `nextId` check; a range that begins
  before the core existed and includes other contracts is harmless (only logs from `core` are read).
- **Reorgs**: the replay detects a hash change during its scan and hash mismatches, but it does not
  roll back or retry. A caller that needs finality should pass a confirmed `toBlock`; re-running
  against a changed history throws `REORG`.
- **Log-only mode** cannot detect a history truncated exactly at a consistent prefix (see above).
- **ABI coupling**: the replay decodes with the compiled ABI it ships with. A core built from a
  different ABI may produce `UNKNOWN_EVENT` or hash mismatches; it is never guessed at.
- **Not deployed**: no address, chain, deployment block or explorer feed is provided. The unit and
  CLI tests use a local anvil chain (port 8651) and local test accounts only.
- **`verified` is a protocol label, not a quality proof**: it is true only for `AcceptedJudge` and
  `AcceptedRule`. MAD acceptance (including `ReversedAccepted`) is bilateral and false; a named
  judge's acceptance is verified but subjective; only the exact rule is reproducible from public
  bytes. No timeout, rejection, cancellation or unresolved close is ever verified.
- **Evidence content is untrusted public data**: `specText`, `bodyText`, `reasonText` are UTF-8
  decodes of bounded event bytes for display; nothing validates their meaning and clients must never
  auto-execute them. `ref`/`encRef` are type-checked on-chain only structurally, not for
  retrievability or integrity.
- **Amounts are raw base units** of the core's ERC-20 (no decimals lookup; 6 for USDC, 18 for MAD).
- **Performance**: reads are per-chunk `getBlock` calls plus one `getBounty`/`creditedOf`/`sunkOf`/
  `withdrawnOf` per bounty and one `creditOf` per touched beneficiary. Fine for local use and small
  histories; not tuned for millions of bounties.

## Tests

```sh
cd sdk
npm run build                       # compiles src/v3Replay.ts (needs sdk/src/abiV3.ts from the ABI lane)
npx vitest run test/v3Replay.anvil.test.ts test/v3ReplayCli.test.ts
```

`test/v3ReplayAnvil.ts` starts a fresh anvil on `127.0.0.1:8651` with MockTokenV3 and
MADBountyCoreV3 from `out/` (run `forge build` in the repo root first). The tests drive real
transactions through all eleven outcomes plus a pending bounty, then replay from logs with
`reconcileState` on, chunk size 1 and whole-range, and check partial-history, truncated-log,
wrong-chain and wrong-address failures, the CLI exit codes/JSON/summary, and the hash helpers
against the contract's `termsHashOf` / `evidenceHashOf`. One table-driven test asserts every
outcome's `acceptanceBasis`, `verified`, `bilateral`, `subjective`, `reproducible` and `rewardSunk`
against the contract's settlement (`SinkReward` for R means `rewardSunk`).
