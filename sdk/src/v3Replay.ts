/**
 * MAD Bounty v3 — lightweight, operator-independent log replay.
 *
 * Rebuilds the full lifecycle of every voucher (bounty) from a single core's logs, using only a
 * standard JSON-RPC client: chunked `eth_getLogs`, stable block-hash checks, hash verification of
 * every self-describing event, credit / withdrawal reconstruction and an optional state readback
 * that must agree with the logs. Any gap, reorg, hash mismatch or accounting disagreement throws a
 * `V3ReplayError` with a machine-readable `code`; nothing is silently repaired.
 *
 * Preview code: no v3 core is deployed. Nothing here contains or assumes an address or chain id for
 * a deployment — `chainId`, `core` and `fromBlock` are always explicit caller inputs.
 */
import {
  encodeAbiParameters,
  keccak256,
  parseEventLogs,
  type Address,
  type Hex,
} from 'viem';
import { madBountyCoreV3Abi } from './abiV3.js';

// ---------------------------------------------------------------------------------------------
// Constants mirrored from MADBountyCoreV3.sol (event/state/outcome/leg enums and fixed rules).
// ---------------------------------------------------------------------------------------------

export const V3_MODE_NAMES = ['MAD', 'VerifiedJudge', 'VerifiedRule'] as const;
export type V3ModeName = (typeof V3_MODE_NAMES)[number];

export const V3_STATE_NAMES = ['None', 'Open', 'Claimed', 'Submitted', 'Rejected', 'Closed'] as const;

export const V3_OUTCOME_NAMES = [
  'None',
  'Cancelled',
  'ExpiredOpen',
  'Accepted',
  'ReversedAccepted',
  'RejectedBurned',
  'TimeoutPaidWorker',
  'ExpiredMissingFirst',
  'ExpiredMissingRevision',
  'AcceptedJudge',
  'Unresolved',
  'AcceptedRule',
] as const;
export type V3OutcomeName = (typeof V3_OUTCOME_NAMES)[number];

export const V3_LEG_NAMES = [
  'RewardRefund',
  'StakeRefund',
  'WorkerReward',
  'WorkerStakeReturn',
  'Fee',
  'TipReturn',
  'TipCaller',
  'SinkReward',
  'SinkStake',
] as const;
export type V3LegName = (typeof V3_LEG_NAMES)[number];

export const V3_EVENT_NAMES = [
  'Posted',
  'JudgeAccepted',
  'Claimed',
  'Submitted',
  'Reviewed',
  'RevisionRequested',
  'Rejected',
  'Reversed',
  'Credited',
  'Sunk',
  'Withdrawn',
  'Closed',
] as const;
export type V3EventName = (typeof V3_EVENT_NAMES)[number];

export const V3_ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;
export const V3_ZERO_HASH = '0x0000000000000000000000000000000000000000000000000000000000000000' as const;
export const V3_BURN_ADDRESS = '0x000000000000000000000000000000000000dEaD' as const;
export const V3_COOLING_SECONDS = 86_400n;
export const V3_MAX_REVISIONS = 3;

/** Fee is floor(reward / 20), charged only on a successful payment. */
export function v3FeeOn(reward: bigint): bigint {
  return reward / 20n;
}

const OUT = {
  None: 0,
  Cancelled: 1,
  ExpiredOpen: 2,
  Accepted: 3,
  ReversedAccepted: 4,
  RejectedBurned: 5,
  TimeoutPaidWorker: 6,
  ExpiredMissingFirst: 7,
  ExpiredMissingRevision: 8,
  AcceptedJudge: 9,
  Unresolved: 10,
  AcceptedRule: 11,
} as const;

const STATE_CODE: Record<V3Phase, number> = { Open: 1, Claimed: 2, Submitted: 3, Rejected: 4, Closed: 5 };
const MAX_CODE = 11;

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type V3ReplayErrorCode =
  | 'INVALID_CONFIG'
  | 'CHAIN_MISMATCH'
  | 'RPC'
  | 'REORG'
  | 'UNKNOWN_EVENT'
  | 'DUPLICATE_LOG'
  | 'MISSING_HISTORY'
  | 'SEQUENCE'
  | 'HASH_MISMATCH'
  | 'CREDIT_MISMATCH'
  | 'WITHDRAWAL_MISMATCH'
  | 'STATE_MISMATCH';

export class V3ReplayError extends Error {
  readonly code: V3ReplayErrorCode;
  readonly detail: Record<string, unknown>;

  constructor(code: V3ReplayErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(`${code}: ${message}`);
    this.name = 'V3ReplayError';
    this.code = code;
    this.detail = detail;
  }
}

function fail(code: V3ReplayErrorCode, message: string, detail: Record<string, unknown> = {}): never {
  throw new V3ReplayError(code, message, detail);
}

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** The minimal read-only client surface the replay needs (a viem PublicClient satisfies it). */
export interface V3ReplayClient {
  getChainId(): Promise<number>;
  getBlockNumber(args?: { cacheTime?: number }): Promise<bigint>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getBlock(args: any): Promise<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getLogs(args: any): Promise<any[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readContract(args: any): Promise<any>;
}

export interface ReplayV3Options {
  /** Chain id the caller expects. Must equal the RPC's chain id or the replay throws CHAIN_MISMATCH. */
  chainId: number;
  /** The MADBountyCoreV3 address whose logs are replayed. Never defaulted. */
  core: Address;
  /** First block to read, inclusive. Explicit; history earlier than this is never guessed. */
  fromBlock: bigint | number;
  /** Last block to read, inclusive. Defaults to the head pinned at the start of the replay. */
  toBlock?: bigint | number;
  /** Max blocks per eth_getLogs call. Default 2_000. */
  chunkSize?: number;
  /**
   * Verify against on-chain state read at `toBlock` (default true): nextId completeness, every
   * bounty field, creditedOf / sunkOf / withdrawnOf / creditOf / totalOutstanding.
   * When false the replay is log-only; completeness then rests on the observed id sequence alone
   * and a partial history that happens to begin at id 1 cannot be detected.
   */
  reconcileState?: boolean;
}

export type V3Phase = 'Open' | 'Claimed' | 'Submitted' | 'Rejected' | 'Closed';
export type V3Status = 'open' | 'working' | 'review' | 'cooling' | 'closed';

export interface V3EventRecord {
  name: V3EventName;
  id: bigint;
  blockNumber: bigint;
  logIndex: number;
  blockHash: Hex;
  transactionHash: Hex;
  timestamp: bigint;
  /** msg.sender (tx.from) of the transaction that carried the event. */
  caller: Address;
  /** The address the contract requires as actor for this event, when the event names one. */
  actor: Address | null;
  round?: number;
  args: Record<string, unknown>;
}

export interface V3EvidenceRecord {
  round: number;
  worker: Address;
  evidenceHash: Hex;
  submittedAt: bigint;
  reviewDeadline: bigint;
  body: Hex;
  /** UTF-8 text of an inline body, only when the bytes are valid UTF-8. Untrusted public data. */
  bodyText: string | null;
  artifactDigest: Hex;
  ref: Hex;
  refText: string | null;
  encRef: Hex;
  encRefText: string | null;
  inline: boolean;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3Revision {
  /** Round opened by this revision (the event carries the new round number). */
  round: number;
  fromRound: number;
  actor: Address;
  previousEvidenceHash: Hex;
  newDeadline: bigint;
  reason: Hex;
  reasonText: string | null;
  timestamp: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3Review {
  round: number;
  actor: Address;
  evidenceHash: Hex;
  accepted: boolean;
  reason: Hex;
  reasonText: string | null;
  timestamp: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3Rejection {
  round: number;
  actor: Address;
  evidenceHash: Hex;
  coolingUntil: bigint;
  reason: Hex;
  reasonText: string | null;
  timestamp: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3Reversal {
  round: number;
  actor: Address;
  evidenceHash: Hex;
  reason: Hex;
  reasonText: string | null;
  timestamp: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3CreditLine {
  beneficiary: Address;
  leg: V3LegName;
  legCode: number;
  amount: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3SunkLine {
  amount: bigint;
  leg: V3LegName;
  legCode: number;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

export interface V3Withdrawal {
  beneficiary: Address;
  caller: Address;
  amount: bigint;
  /** Outstanding credit for the beneficiary immediately before this withdrawal (must equal amount). */
  creditBefore: bigint;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

/**
 * How a closed bounty resolved.
 *  - verdict:    a decision was recorded (poster or named judge review, or the exact rule):
 *                accepted, rejected, or rejected then reversed. Use acceptanceBasis / verified to
 *                tell a bilateral MAD acceptance from a verified one.
 *  - timeout:    a deadline passed with no decision. MAD review silence pays the worker as
 *                TimeoutPaidWorker, which is NOT verified work; missed-delivery expiries burn or return.
 *  - unresolved: a named judge stayed silent; worker stake returned, reward sunk, no fee.
 *  - cancelled:  poster cancelled before claim.
 *  - expired-open: unclaimed bounty closed after its open deadline.
 */
export type V3ResolutionKind = 'verdict' | 'timeout' | 'unresolved' | 'cancelled' | 'expired-open';

/**
 * Who or what accepted the work. Only accepted outcomes have a basis other than 'none':
 *  - poster:       MAD acceptance (Accepted) or its reversal (ReversedAccepted). The poster is the
 *                  only reviewer, so this is a bilateral outcome — never verified by a third party.
 *  - named-judge:  VerifiedJudge acceptance (AcceptedJudge) by the judge named in the terms.
 *                  Verified, but subjective: it rests on that judge's judgement.
 *  - exact-rule:   VerifiedRule acceptance (AcceptedRule). Verified and reproducible: anyone can
 *                  recompute keccak256(body) == ruleCommitment from public bytes.
 *  - none:         not an acceptance (rejection, timeout, unresolved, cancelled, expired-open).
 */
export type V3AcceptanceBasis = 'poster' | 'named-judge' | 'exact-rule' | 'none';

export interface V3Resolution {
  kind: V3ResolutionKind;
  outcome: V3OutcomeName;
  /** Who or what accepted the work; see V3AcceptanceBasis. */
  acceptanceBasis: V3AcceptanceBasis;
  /**
   * True only for acceptance by a named judge or an exact rule (AcceptedJudge, AcceptedRule).
   * MAD acceptance, including ReversedAccepted, is bilateral and NOT verified; no timeout is verified.
   */
  verified: boolean;
  /** True when acceptance rests on a party's judgement: poster (MAD) or the named judge. Never true for an exact rule. */
  subjective: boolean;
  /** True only for AcceptedRule: the acceptance can be recomputed from public bytes by anyone. */
  reproducible: boolean;
  /** True only for MAD acceptance (Accepted, ReversedAccepted): a two-party outcome, not third-party verification. */
  bilateral: boolean;
  /** True only for TimeoutPaidWorker: worker paid on poster silence. Never verified. */
  paidOnSilence: boolean;
  /** True when the reward R was sunk to BURN instead of paid or refunded: RejectedBurned, ExpiredMissingRevision, Unresolved. */
  rewardSunk: boolean;
  /** The account that closed (Closed.actor == tx.from of the closing transaction). */
  by: Address;
  at: bigint;
  transactionHash: Hex;
}

export interface V3BountyReplay {
  id: bigint;
  mode: V3ModeName;
  modeCode: number;
  poster: Address;
  judge: Address | null;
  worker: Address | null;
  reward: bigint;
  tip: bigint;
  /** floor(reward / 20): the fee charged only on a successful payment. */
  fee: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  spec: Hex;
  specText: string | null;
  specHash: Hex;
  ruleCommitment: Hex;
  /** keccak256(abi.encode(chainid, core, id, mode, poster, judge, reward, tip, workWindow, reviewWindow, openUntil, specHash, ruleCommitment)). */
  termsHash: Hex;
  judgeAccepted: boolean;
  phase: V3Phase;
  status: V3Status;
  round: number;
  /** Contract `deadline`: openUntil while Open; work deadline while Claimed; review deadline while Submitted; last value otherwise. */
  deadline: bigint;
  coolingUntil: bigint;
  evidenceHash: Hex;
  feedbackHash: Hex;
  outcome: V3OutcomeName | null;
  outcomeCode: number | null;
  resolution: V3Resolution | null;
  /** Acceptance basis of the closed outcome ('none' while pending or when not accepted). */
  acceptanceBasis: V3AcceptanceBasis;
  /**
   * True only for a verified acceptance: AcceptedJudge (named judge) or AcceptedRule (exact rule).
   * MAD acceptance, including ReversedAccepted, is bilateral and false here.
   */
  verified: boolean;
  /** Status is not closed and the block at `toBlock` is past the current deadline (or coolingUntil). */
  overdue: boolean;
  /** The deadline that currently matters: coolingUntil while Rejected, otherwise deadline. */
  closesAt: bigint;
  revised: boolean;
  evidence: V3EvidenceRecord[];
  revisions: V3Revision[];
  reviews: V3Review[];
  rejections: V3Rejection[];
  reversals: V3Reversal[];
  closedBy: Address | null;
  closedAt: bigint | null;
  closedTxHash: Hex | null;
  credits: V3CreditLine[];
  sunkEvents: V3SunkLine[];
  withdrawals: V3Withdrawal[];
  /** Sum of Credited amounts per beneficiary (includes the BURN pull credit). */
  creditedByBeneficiary: Record<string, bigint>;
  /** Credited minus withdrawn per beneficiary (pull credit still claimable). */
  outstandingByBeneficiary: Record<string, bigint>;
  credited: bigint;
  withdrawn: bigint;
  outstanding: bigint;
  /** Sum of Sunk allocations. Equals the BURN pull credit; counted once, never added again to credits. */
  sunk: bigint;
  events: V3EventRecord[];
}

export interface V3ReplayTotals {
  bounties: number;
  closed: number;
  pending: number;
  credited: bigint;
  withdrawn: bigint;
  outstanding: bigint;
  sunk: bigint;
  byLeg: Record<V3LegName, bigint>;
  creditsOutstandingToBurn: bigint;
}

export interface V3ReplayIntegrity {
  chainId: number;
  core: Address;
  fromBlock: bigint;
  toBlock: bigint;
  headAtStart: bigint;
  chunks: number;
  logs: number;
  /** Hash of the block at fromBlock-1 when fromBlock > 0 (the anchor before the scanned range). */
  anchorBlockHash: Hex | null;
  firstBlockHash: Hex;
  lastBlockHash: Hex;
  stateReconciled: boolean;
  stateChecked: boolean;
  asOf: bigint;
  feeRecipient: Address | null;
  token: Address | null;
}

export interface V3Replay {
  schema: 'mad-bounty-v3-replay/1';
  chainId: number;
  core: Address;
  fromBlock: bigint;
  toBlock: bigint;
  asOf: bigint;
  bounties: V3BountyReplay[];
  totals: V3ReplayTotals;
  integrity: V3ReplayIntegrity;
}

// ---------------------------------------------------------------------------------------------
// Hash helpers (mirror MADBountyCoreV3.termsHashOf and the evidenceHash computed in submit).
// ---------------------------------------------------------------------------------------------

const TERMS_TYPES = [
  { type: 'uint256' },
  { type: 'address' },
  { type: 'uint256' },
  { type: 'uint8' },
  { type: 'address' },
  { type: 'address' },
  { type: 'uint96' },
  { type: 'uint96' },
  { type: 'uint32' },
  { type: 'uint32' },
  { type: 'uint64' },
  { type: 'bytes32' },
  { type: 'bytes32' },
] as const;

export const EVIDENCE_HASH_TYPES = [
  { type: 'uint256' },
  { type: 'address' },
  { type: 'uint256' },
  { type: 'address' },
  { type: 'uint8' },
  { type: 'bytes' },
  { type: 'bytes32' },
  { type: 'bytes' },
  { type: 'bytes' },
] as const;

export interface V3Terms {
  chainId: bigint;
  core: Address;
  id: bigint;
  mode: number;
  poster: Address;
  judge: Address;
  reward: bigint;
  tip: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  specHash: Hex;
  ruleCommitment: Hex;
}

/** keccak256(abi.encode(...)) exactly as MADBountyCoreV3.termsHashOf. */
export function computeTermsHashV3(t: V3Terms): Hex {
  return keccak256(
    encodeAbiParameters(TERMS_TYPES as never, [
      t.chainId,
      t.core,
      t.id,
      t.mode,
      t.poster,
      t.judge,
      t.reward,
      t.tip,
      t.workWindow,
      t.reviewWindow,
      t.openUntil,
      t.specHash,
      t.ruleCommitment,
    ] as never),
  );
}

export interface V3EvidenceInput {
  chainId: bigint;
  core: Address;
  id: bigint;
  worker: Address;
  round: number;
  body: Hex;
  artifactDigest: Hex;
  ref: Hex;
  encRef: Hex;
}

/** keccak256(abi.encode(...)) exactly as the evidenceHash computed by MADBountyCoreV3.submit. */
export function computeEvidenceHashV3(e: V3EvidenceInput): Hex {
  return keccak256(
    encodeAbiParameters(EVIDENCE_HASH_TYPES as never, [
      e.chainId,
      e.core,
      e.id,
      e.worker,
      e.round,
      e.body,
      e.artifactDigest,
      e.ref,
      e.encRef,
    ] as never),
  );
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  return a.toLowerCase() === b.toLowerCase();
}

function lower(a: string): string {
  return a.toLowerCase();
}

function utf8OrNull(hex: Hex): string | null {
  if (hex === '0x') return null;
  try {
    const bytes = new Uint8Array((hex.length - 2) / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function toBig(v: bigint | number | string): bigint {
  return typeof v === 'bigint' ? v : BigInt(v);
}

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

function sum(values: Iterable<bigint>): bigint {
  let s = 0n;
  for (const v of values) s += v;
  return s;
}

// ---------------------------------------------------------------------------------------------
// Log scanning: chunked getLogs with stable block-hash checks
// ---------------------------------------------------------------------------------------------

interface RawChunk {
  logs: number;
  fromBlock: bigint;
  toBlock: bigint;
}

interface DecodedEvent {
  name: V3EventName;
  id: bigint;
  blockNumber: bigint;
  logIndex: number;
  blockHash: Hex;
  transactionHash: Hex;
  args: Record<string, unknown>;
}

interface ScannedLogs {
  events: DecodedEvent[];
  chunks: RawChunk[];
  anchorBlockHash: Hex | null;
  firstBlockHash: Hex;
  lastBlockHash: Hex;
  asOf: bigint;
  blockTimestamps: Map<string, bigint>;
  txFrom: Map<string, Address>;
}

async function scanLogs(
  client: V3ReplayClient,
  chainId: number,
  core: Address,
  from: bigint,
  to: bigint,
  chunkSize: number,
  head: bigint,
): Promise<ScannedLogs> {
  const coreLc = lower(core);
  const allLogs: Array<Record<string, unknown>> = [];
  const chunks: RawChunk[] = [];
  let lockedEndHash: Hex | null = null;
  let lockedEndNumber: bigint | null = null;
  let anchorBlockHash: Hex | null = null;
  let firstBlockHash: Hex = V3_ZERO_HASH;
  let lastBlockHash: Hex = V3_ZERO_HASH;

  let cursor = from;
  while (cursor <= to) {
    const end = minBig(cursor + BigInt(chunkSize) - 1n, to);

    // Anchor = the block just before this chunk; end = this chunk's last block.
    const anchorBefore = cursor > 0n ? ((await client.getBlock({ blockNumber: cursor - 1n })).hash as Hex) : null;
    const endBefore = (await client.getBlock({ blockNumber: end })).hash as Hex;
    if (cursor === 0n) firstBlockHash = endBefore;

    if (lockedEndHash !== null && lockedEndNumber !== null) {
      if (cursor - 1n !== lockedEndNumber || anchorBefore !== lockedEndHash) {
        fail('REORG', `block hash at ${cursor - 1n} changed between chunks; chain history is not stable`, {
          blockNumber: cursor - 1n,
          expected: lockedEndHash,
          observed: anchorBefore,
        });
      }
    } else if (anchorBefore !== null) {
      anchorBlockHash = anchorBefore; // anchor before the very first chunk
    }

    let raw: Array<Record<string, unknown>>;
    try {
      raw = (await client.getLogs({ address: core, fromBlock: cursor, toBlock: end })) as Array<Record<string, unknown>>;
    } catch (e) {
      fail('RPC', `eth_getLogs failed for [${cursor}, ${end}]: ${(e as Error).message}`, { fromBlock: cursor, toBlock: end });
    }

    // The chain must not have moved under the chunk while we read it.
    const anchorAfter = cursor > 0n ? ((await client.getBlock({ blockNumber: cursor - 1n })).hash as Hex) : null;
    const endAfter = (await client.getBlock({ blockNumber: end })).hash as Hex;
    if (anchorAfter !== anchorBefore || endAfter !== endBefore) {
      fail('REORG', `block hash changed while reading logs for [${cursor}, ${end}]`, {
        fromBlock: cursor,
        toBlock: end,
        anchorBefore,
        anchorAfter,
        endBefore,
        endAfter,
      });
    }

    for (const l of raw) {
      const addr = String(l.address ?? '');
      if (lower(addr) !== coreLc) {
        fail('UNKNOWN_EVENT', `rpc returned a log from ${addr}, not the core ${core}`, { log: l });
      }
      const bn = toBig(l.blockNumber as bigint | string);
      if (bn < cursor || bn > end) {
        fail('RPC', `rpc returned a log at block ${bn} outside [${cursor}, ${end}]`, { blockNumber: bn });
      }
      allLogs.push(l);
    }
    chunks.push({ logs: raw.length, fromBlock: cursor, toBlock: end });
    lockedEndHash = endAfter;
    lockedEndNumber = end;
    lastBlockHash = endAfter;
    if (cursor === 0n && firstBlockHash === V3_ZERO_HASH) firstBlockHash = endAfter;
    cursor = end + 1n;
  }

  // Decode. Any log from the core that the ABI cannot explain is an error, not something to skip.
  const parsed = parseEventLogs({ abi: madBountyCoreV3Abi, logs: allLogs as never, strict: false }) as Array<Record<string, any>>;
  if (parsed.length !== allLogs.length) {
    const known = new Set(parsed.map((p) => `${String(p.transactionHash)}:${Number(p.logIndex)}`));
    const unknown = allLogs.filter((l) => !known.has(`${String(l.transactionHash)}:${Number(l.logIndex)}`));
    fail('UNKNOWN_EVENT', `${unknown.length} log(s) from the core do not match the MADBountyCoreV3 ABI (wrong core or wrong ABI)`, {
      count: unknown.length,
      first: unknown[0],
    });
  }

  // Sort, reject duplicates and non-monotonic order.
  parsed.sort((a, b) => {
    const an = toBig(a.blockNumber as bigint), bn = toBig(b.blockNumber as bigint);
    if (an !== bn) return an < bn ? -1 : 1;
    return Number(a.logIndex) - Number(b.logIndex);
  });
  const seen = new Set<string>();
  const events: DecodedEvent[] = [];
  let prevPos: [bigint, number] | null = null;
  for (const p of parsed) {
    const blockNumber = toBig(p.blockNumber as bigint);
    const logIndex = Number(p.logIndex);
    const key = `${String(p.transactionHash).toLowerCase()}:${logIndex}`;
    if (seen.has(key)) fail('DUPLICATE_LOG', `duplicate log ${key}`, { key });
    seen.add(key);
    if (prevPos && (blockNumber < prevPos[0] || (blockNumber === prevPos[0] && logIndex <= prevPos[1]))) {
      fail('RPC', 'logs are not in strictly increasing (blockNumber, logIndex) order', { blockNumber, logIndex });
    }
    prevPos = [blockNumber, logIndex];
    const name = String(p.eventName) as V3EventName;
    if (!(V3_EVENT_NAMES as readonly string[]).includes(name)) {
      fail('UNKNOWN_EVENT', `decoded event ${name} is not a MADBountyCoreV3 event`, { name });
    }
    const args = p.args as Record<string, unknown>;
    events.push({
      name,
      id: toBig(args.id as bigint),
      blockNumber,
      logIndex,
      blockHash: p.blockHash as Hex,
      transactionHash: p.transactionHash as Hex,
      args,
    });
  }

  // Fetch each block that carries an event: timestamp, hash and transaction senders.
  const blockTimestamps = new Map<string, bigint>();
  const txFrom = new Map<string, Address>();
  const byBlock = new Map<string, Array<DecodedEvent>>();
  for (const ev of events) {
    const k = ev.blockNumber.toString();
    const arr = byBlock.get(k);
    if (arr) arr.push(ev);
    else byBlock.set(k, [ev]);
  }
  for (const [k, evs] of byBlock) {
    const block = await client.getBlock({ blockNumber: BigInt(k), includeTransactions: true });
    const hash = block.hash as Hex | null;
    if (!hash) fail('REORG', `block ${k} has no hash (pending?)`, { blockNumber: k });
    for (const ev of evs) {
      if (ev.blockHash !== hash) {
        fail('REORG', `log blockHash ${ev.blockHash} for block ${k} does not match the canonical block hash ${hash}`, {
          blockNumber: k,
          logBlockHash: ev.blockHash,
          blockHash: hash,
        });
      }
    }
    blockTimestamps.set(k, toBig(block.timestamp as bigint));
    for (const tx of (block.transactions ?? []) as Array<{ hash?: string; from?: string } | string>) {
      if (typeof tx === 'string') continue;
      if (tx.hash && tx.from) txFrom.set(tx.hash.toLowerCase(), tx.from as Address);
    }
  }

  const asOfBlock = await client.getBlock({ blockNumber: to });
  const asOf = toBig(asOfBlock.timestamp as bigint);

  return { events, chunks, anchorBlockHash, firstBlockHash, lastBlockHash, asOf, blockTimestamps, txFrom };
}

// ---------------------------------------------------------------------------------------------
// State reconstruction
// ---------------------------------------------------------------------------------------------

interface SettlementLeg {
  to: string;
  leg: V3LegName;
  amount: bigint;
}

interface PendingClose {
  outcome: number;
  txHash: string;
  actor: string;
}

interface PendingReject {
  txHash: string;
  round: number;
  evidenceHash: string;
  timestamp: bigint;
}

interface BountyState {
  id: bigint;
  mode: number;
  poster: string;
  judge: string | null;
  worker: string | null;
  reward: bigint;
  tip: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  spec: Hex;
  specText: string | null;
  specHash: Hex;
  ruleCommitment: Hex;
  termsHash: Hex;
  judgeAccepted: boolean;
  phase: V3Phase;
  round: number;
  deadline: bigint;
  coolingUntil: bigint;
  evidenceHash: Hex;
  feedbackHash: Hex;
  outcome: number | null;
  evidence: V3EvidenceRecord[];
  revisions: V3Revision[];
  reviews: V3Review[];
  rejections: V3Rejection[];
  reversals: V3Reversal[];
  closedBy: string | null;
  closedAt: bigint | null;
  closedTxHash: Hex | null;
  closedEvent: V3EventRecord | null;
  credits: V3CreditLine[];
  sunkEvents: V3SunkLine[];
  withdrawals: V3Withdrawal[];
  creditedBy: Map<string, bigint>;
  outstandingBy: Map<string, bigint>;
  credited: bigint;
  withdrawn: bigint;
  sunk: bigint;
  events: V3EventRecord[];
  pendingClose: PendingClose | null;
  pendingReject: PendingReject | null;
  /** Transactions that carried a Reviewed event for this bounty (classifies an immediate judge rejection). */
  reviewTxHashes: Set<string>;
}

interface Ctx {
  chainId: bigint;
  core: string;
  feeRecipient: string;
  blockTimestamps: Map<string, bigint>;
  txFrom: Map<string, Address>;
}

interface Runner {
  bounties: Map<string, BountyState>;
  maxId: bigint;
}

function requirePhase(s: BountyState, expected: V3Phase, what: string, ev: DecodedEvent): void {
  if (s.phase !== expected) {
    fail('SEQUENCE', `${what} for bounty ${s.id} requires phase ${expected} but history is ${s.phase}`, {
      id: s.id.toString(),
      event: ev.name,
      blockNumber: ev.blockNumber.toString(),
      logIndex: ev.logIndex,
      phase: s.phase,
    });
  }
}

function validFeedback(feedback: Hex, what: string, ev: DecodedEvent): void {
  const n = (feedback.length - 2) / 2;
  if (n < 1 || n > 512) {
    fail('HASH_MISMATCH', `${what} for bounty ${ev.id} has feedback length ${n} outside 1..512`, { id: ev.id.toString() });
  }
}

function validateDelivery(
  s: BountyState,
  d: { body: Hex; artifactDigest: Hex; ref: Hex; encRef: Hex },
  ev: DecodedEvent,
): void {
  const bodyLen = (d.body.length - 2) / 2;
  const refLen = (d.ref.length - 2) / 2;
  const encLen = (d.encRef.length - 2) / 2;
  if (bodyLen > 2048 || refLen > 256 || encLen > 256) {
    fail('HASH_MISMATCH', `delivery for bounty ${s.id} exceeds a size bound`, { id: s.id.toString() });
  }
  if (d.artifactDigest === V3_ZERO_HASH) fail('HASH_MISMATCH', `delivery for bounty ${s.id} has a zero artifactDigest`, { id: s.id.toString() });
  const hasBody = bodyLen > 0, hasRef = refLen > 0, hasEnc = encLen > 0;
  const forms = (hasBody ? 1 : 0) + (hasRef ? 1 : 0) + (hasEnc ? 1 : 0);
  if (forms !== 1) {
    fail('HASH_MISMATCH', `delivery for bounty ${s.id} has ${forms} substantive forms (must be exactly one)`, {
      id: s.id.toString(),
      blockNumber: ev.blockNumber.toString(),
    });
  }
  if (hasBody && keccak256(d.body) !== d.artifactDigest) {
    fail('HASH_MISMATCH', `inline body digest does not equal artifactDigest for bounty ${s.id}`, {
      id: s.id.toString(),
      computed: keccak256(d.body),
      artifactDigest: d.artifactDigest,
    });
  }
}

function newBountyFromPosted(ev: DecodedEvent, ctx: Ctx): BountyState {
  const a = ev.args as Record<string, any>;
  const id = a.id as bigint;
  const mode = Number(a.mode);
  const poster = lower(a.poster as string);
  const judgeRaw = (a.judge as string).toLowerCase();
  const judge = judgeRaw === V3_ZERO_ADDRESS ? null : judgeRaw;
  const reward = a.reward as bigint;
  const tip = a.tip as bigint;
  const workWindow = Number(a.workWindow);
  const reviewWindow = Number(a.reviewWindow);
  const openUntil = a.openUntil as bigint;
  const spec = a.spec as Hex;
  const specHash = a.specHash as Hex;
  const ruleCommitment = a.ruleCommitment as Hex;
  const ts = ctx.blockTimestamps.get(ev.blockNumber.toString())!;

  if (mode < 0 || mode > 2) fail('HASH_MISMATCH', `Posted mode ${mode} is unknown`, { id: id.toString() });
  if (keccak256(spec) !== specHash) {
    fail('HASH_MISMATCH', `Posted specHash does not equal keccak256(spec) for bounty ${id}`, {
      id: id.toString(),
      computed: keccak256(spec),
      event: specHash,
    });
  }
  const specLen = (spec.length - 2) / 2;
  if (specLen < 1 || specLen > 2048) fail('HASH_MISMATCH', `Posted spec length ${specLen} outside 1..2048`, { id: id.toString() });
  if (reward <= 0n) fail('HASH_MISMATCH', `Posted reward is zero for bounty ${id}`, { id: id.toString() });
  if (tip <= 0n || tip > v3FeeOn(reward)) fail('HASH_MISMATCH', `Posted tip ${tip} outside 1..floor(reward/20) for bounty ${id}`, { id: id.toString() });
  if (workWindow < 86_400 || workWindow > 2_592_000) fail('HASH_MISMATCH', `Posted workWindow out of range for bounty ${id}`, { id: id.toString() });
  if (reviewWindow < 86_400 || reviewWindow > 2_592_000) fail('HASH_MISMATCH', `Posted reviewWindow out of range for bounty ${id}`, { id: id.toString() });
  if (openUntil <= ts || openUntil > ts + 2_592_000n) fail('HASH_MISMATCH', `Posted openUntil out of range for bounty ${id}`, { id: id.toString() });
  if (mode === 0 || mode === 2) {
    if (judge !== null) fail('HASH_MISMATCH', `Posted judge must be zero for mode ${V3_MODE_NAMES[mode]} (bounty ${id})`, { id: id.toString() });
  } else {
    if (judge === null || judge === poster || judge === ctx.feeRecipient || judge === lower(V3_BURN_ADDRESS) || judge === ctx.core) {
      fail('HASH_MISMATCH', `Posted judge is invalid for bounty ${id}`, { id: id.toString() });
    }
  }
  if (mode === 2) {
    if (ruleCommitment === V3_ZERO_HASH) fail('HASH_MISMATCH', `VerifiedRule bounty ${id} has a zero ruleCommitment`, { id: id.toString() });
  } else if (ruleCommitment !== V3_ZERO_HASH) {
    fail('HASH_MISMATCH', `non-rule bounty ${id} has a nonzero ruleCommitment`, { id: id.toString() });
  }

  const termsHash = computeTermsHashV3({
    chainId: ctx.chainId,
    core: ctx.core as Address,
    id,
    mode,
    poster: a.poster as Address,
    judge: a.judge as Address,
    reward,
    tip,
    workWindow,
    reviewWindow,
    openUntil,
    specHash,
    ruleCommitment,
  });

  return {
    id,
    mode,
    poster,
    judge,
    worker: null,
    reward,
    tip,
    workWindow,
    reviewWindow,
    openUntil,
    spec: spec as Hex,
    specText: utf8OrNull(spec as Hex),
    specHash,
    ruleCommitment,
    termsHash,
    judgeAccepted: false,
    phase: 'Open',
    round: 0,
    deadline: openUntil,
    coolingUntil: 0n,
    evidenceHash: V3_ZERO_HASH,
    feedbackHash: V3_ZERO_HASH,
    outcome: null,
    evidence: [],
    revisions: [],
    reviews: [],
    rejections: [],
    reversals: [],
    closedBy: null,
    closedAt: null,
    closedTxHash: null,
    closedEvent: null,
    credits: [],
    sunkEvents: [],
    withdrawals: [],
    creditedBy: new Map(),
    outstandingBy: new Map(),
    credited: 0n,
    withdrawn: 0n,
    sunk: 0n,
    events: [],
    pendingClose: null,
    pendingReject: null,
    reviewTxHashes: new Set(),
  };
}

function reviewerRole(s: BountyState, actor: string): boolean {
  if (s.mode === 0) return sameAddress(actor, s.poster);
  if (s.mode === 1) return s.judge !== null && sameAddress(actor, s.judge);
  return false;
}

function processEvent(ev: DecodedEvent, runner: Runner, ctx: Ctx): void {
  const idKey = ev.id.toString();
  const ts = ctx.blockTimestamps.get(ev.blockNumber.toString())!;
  const caller = ctx.txFrom.get(ev.transactionHash.toLowerCase());
  if (!caller) fail('RPC', `missing transaction sender for ${ev.transactionHash}`, { transactionHash: ev.transactionHash });
  const callerLc = lower(caller);
  const a = ev.args as Record<string, any>;

  if (ev.name === 'Posted') {
    if (runner.bounties.has(idKey)) {
      fail('SEQUENCE', `duplicate Posted for bounty ${idKey}`, { id: idKey, blockNumber: ev.blockNumber.toString() });
    }
    const expected = runner.maxId + 1n;
    if (ev.id !== expected) {
      fail(
        'MISSING_HISTORY',
        `Posted ids are not contiguous from 1: expected id ${expected} but saw ${ev.id}. Logs before fromBlock are missing or another core shares the range.`,
        { expected: expected.toString(), observed: ev.id.toString(), blockNumber: ev.blockNumber.toString() },
      );
    }
    if (!sameAddress(a.poster as string, caller)) {
      fail('SEQUENCE', `Posted poster ${a.poster} is not the transaction sender ${caller}`, { id: idKey });
    }
    if (sameAddress(a.poster as string, ctx.feeRecipient) || sameAddress(a.poster as string, V3_BURN_ADDRESS)) {
      fail('HASH_MISMATCH', `Posted poster is the fee recipient or BURN (bounty ${idKey})`, { id: idKey });
    }
    const s = newBountyFromPosted(ev, ctx);
    runner.bounties.set(idKey, s);
    runner.maxId = ev.id;
    pushEvent(s, ev, ctx, caller, lower(a.poster as string), undefined);
    return;
  }

  const s = runner.bounties.get(idKey);
  if (!s) {
    fail('MISSING_HISTORY', `event ${ev.name} for bounty ${idKey} appears before its Posted event (history starts too late or is incomplete)`, {
      id: idKey,
      event: ev.name,
      blockNumber: ev.blockNumber.toString(),
      logIndex: ev.logIndex,
    });
  }

  // A decision taken in a review/submit/reverse must be followed, in the same transaction and after
  // its credit allocations, by the matching Closed event. Nothing else may come in between.
  if (s.pendingClose !== null) {
    const sameTx = ev.transactionHash.toLowerCase() === s.pendingClose.txHash;
    const allowed = sameTx && (ev.name === 'Closed' || ev.name === 'Credited' || ev.name === 'Sunk');
    if (!allowed) {
      fail('SEQUENCE', `bounty ${idKey}: decision ${V3_OUTCOME_NAMES[s.pendingClose.outcome as number]} is not followed by its credits and Closed event in the same transaction`, {
        id: idKey,
        event: ev.name,
        transactionHash: ev.transactionHash,
      });
    }
    if (ev.name === 'Closed') {
      const outcome = Number((ev.args as Record<string, unknown>).outcome);
      if (outcome !== s.pendingClose.outcome) {
        fail('SEQUENCE', `bounty ${idKey}: Closed outcome ${V3_OUTCOME_NAMES[outcome] ?? outcome} does not match the pending ${V3_OUTCOME_NAMES[s.pendingClose.outcome as number]}`, { id: idKey });
      }
      if (lower((ev.args as Record<string, unknown>).actor as string) !== s.pendingClose.actor) {
        fail('SEQUENCE', `bounty ${idKey}: Closed actor does not match the deciding actor`, { id: idKey });
      }
    }
  }
  if (s.pendingReject !== null) {
    if (ev.name !== 'Rejected' || ev.transactionHash.toLowerCase() !== s.pendingReject.txHash) {
      fail('SEQUENCE', `bounty ${idKey}: MAD rejection is not followed by its Rejected event in the same transaction`, {
        id: idKey,
        event: ev.name,
        transactionHash: ev.transactionHash,
      });
    }
  }
  if (s.phase === 'Closed' && ev.name !== 'Withdrawn') {
    fail('SEQUENCE', `bounty ${idKey}: ${ev.name} appears after the bounty is Closed`, {
      id: idKey,
      event: ev.name,
      blockNumber: ev.blockNumber.toString(),
    });
  }

  switch (ev.name) {
    case 'JudgeAccepted': {
      requirePhase(s, 'Open', 'JudgeAccepted', ev);
      if (s.mode !== 1) fail('SEQUENCE', `JudgeAccepted on non-VerifiedJudge bounty ${idKey}`, { id: idKey });
      if (!sameAddress(a.judge as string, caller) || !sameAddress(a.judge as string, s.judge)) {
        fail('SEQUENCE', `JudgeAccepted caller ${caller} is not the named judge ${s.judge}`, { id: idKey });
      }
      if (s.judgeAccepted) fail('SEQUENCE', `JudgeAccepted repeated for bounty ${idKey}`, { id: idKey });
      if ((a.termsHash as string).toLowerCase() !== s.termsHash.toLowerCase()) {
        fail('HASH_MISMATCH', `JudgeAccepted termsHash does not equal computed termsHash for bounty ${idKey}`, {
          id: idKey,
          event: a.termsHash,
          computed: s.termsHash,
        });
      }
      if (ts > s.openUntil) fail('SEQUENCE', `JudgeAccepted after openUntil for bounty ${idKey}`, { id: idKey });
      s.judgeAccepted = true;
      pushEvent(s, ev, ctx, caller, callerLc, undefined);
      return;
    }

    case 'Claimed': {
      requirePhase(s, 'Open', 'Claimed', ev);
      const worker = lower(a.worker as string);
      if (!sameAddress(a.worker as string, caller)) fail('SEQUENCE', `Claimed worker is not the transaction sender for bounty ${idKey}`, { id: idKey });
      if (worker === s.poster || worker === ctx.feeRecipient || worker === lower(V3_BURN_ADDRESS) || worker === ctx.core) {
        fail('SEQUENCE', `Claimed worker ${worker} is not allowed for bounty ${idKey}`, { id: idKey });
      }
      if (s.judge !== null && worker === s.judge) fail('SEQUENCE', `judge cannot claim bounty ${idKey}`, { id: idKey });
      if (s.mode === 1 && !s.judgeAccepted) fail('SEQUENCE', `VerifiedJudge bounty ${idKey} claimed before judge acceptance`, { id: idKey });
      if (ts > s.openUntil) fail('SEQUENCE', `Claimed after openUntil for bounty ${idKey}`, { id: idKey });
      if ((a.termsHash as string).toLowerCase() !== s.termsHash.toLowerCase()) {
        fail('HASH_MISMATCH', `Claimed termsHash does not equal computed termsHash for bounty ${idKey}`, {
          id: idKey,
          event: a.termsHash,
          computed: s.termsHash,
        });
      }
      if (Number(a.round) !== 0) fail('SEQUENCE', `Claimed round must be 0 for bounty ${idKey}`, { id: idKey });
      if ((a.stake as bigint) !== s.reward) fail('HASH_MISMATCH', `Claimed stake does not equal reward for bounty ${idKey}`, { id: idKey });
      if ((a.deadline as bigint) !== ts + BigInt(s.workWindow)) {
        fail('HASH_MISMATCH', `Claimed deadline does not equal timestamp + workWindow for bounty ${idKey}`, {
          id: idKey,
          event: a.deadline as bigint,
          computed: ts + BigInt(s.workWindow),
        });
      }
      s.worker = worker;
      s.round = 0;
      s.phase = 'Claimed';
      s.deadline = a.deadline as bigint;
      pushEvent(s, ev, ctx, caller, callerLc, 0);
      return;
    }

    case 'Submitted': {
      requirePhase(s, 'Claimed', 'Submitted', ev);
      if (!sameAddress(a.worker as string, caller) || !sameAddress(a.worker as string, s.worker)) {
        fail('SEQUENCE', `Submitted worker is not the bound worker / transaction sender for bounty ${idKey}`, { id: idKey });
      }
      if (Number(a.round) !== s.round) fail('SEQUENCE', `Submitted round ${a.round} is stale (current ${s.round}) for bounty ${idKey}`, { id: idKey });
      if (ts > s.deadline) fail('SEQUENCE', `Submitted after the work deadline for bounty ${idKey}`, { id: idKey });

      const d = {
        body: a.body as Hex,
        artifactDigest: a.artifactDigest as Hex,
        ref: a.ref as Hex,
        encRef: a.encRef as Hex,
      };
      validateDelivery(s, d, ev);

      const evidenceHash = computeEvidenceHashV3({
        chainId: ctx.chainId,
        core: ctx.core as Address,
        id: s.id,
        worker: a.worker as Address,
        round: s.round,
        body: d.body,
        artifactDigest: d.artifactDigest,
        ref: d.ref,
        encRef: d.encRef,
      });
      if ((a.evidenceHash as string).toLowerCase() !== evidenceHash.toLowerCase()) {
        fail('HASH_MISMATCH', `Submitted evidenceHash does not equal the contract's evidence hash for bounty ${idKey}`, {
          id: idKey,
          event: a.evidenceHash,
          computed: evidenceHash,
        });
      }
      s.evidenceHash = evidenceHash;

      const inline = d.body.length > 2;
      s.evidence.push({
        round: s.round,
        worker: a.worker as Address,
        evidenceHash,
        submittedAt: ts,
        reviewDeadline: a.reviewDeadline as bigint,
        body: d.body,
        bodyText: utf8OrNull(d.body),
        artifactDigest: d.artifactDigest,
        ref: d.ref,
        refText: utf8OrNull(d.ref),
        encRef: d.encRef,
        encRefText: utf8OrNull(d.encRef),
        inline,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });

      if (s.mode === 2) {
        // Deterministic rule: the inline body must hash to the poster's commitment and the call settles atomically.
        if (!inline || keccak256(d.body) !== s.ruleCommitment) {
          fail('HASH_MISMATCH', `VerifiedRule submission does not match ruleCommitment for bounty ${idKey}`, { id: idKey });
        }
        if ((a.reviewDeadline as bigint) !== 0n) {
          fail('HASH_MISMATCH', `VerifiedRule Submitted reviewDeadline must be 0 for bounty ${idKey}`, { id: idKey });
        }
        s.pendingClose = { outcome: OUT.AcceptedRule, txHash: ev.transactionHash.toLowerCase(), actor: lower(a.worker as string) };
      } else {
        const expectedDeadline = ts + BigInt(s.reviewWindow);
        if ((a.reviewDeadline as bigint) !== expectedDeadline) {
          fail('HASH_MISMATCH', `Submitted reviewDeadline does not equal timestamp + reviewWindow for bounty ${idKey}`, {
            id: idKey,
            event: a.reviewDeadline as bigint,
            computed: expectedDeadline,
          });
        }
        s.phase = 'Submitted';
        s.deadline = expectedDeadline;
      }
      pushEvent(s, ev, ctx, caller, lower(a.worker as string), s.round);
      return;
    }

    case 'Reviewed': {
      requirePhase(s, 'Submitted', 'Reviewed', ev);
      if (s.mode === 2) fail('SEQUENCE', `Reviewed on VerifiedRule bounty ${idKey}`, { id: idKey });
      const actor = lower(a.actor as string);
      if (!sameAddress(a.actor as string, caller)) fail('SEQUENCE', `Reviewed actor is not the transaction sender for bounty ${idKey}`, { id: idKey });
      if (!reviewerRole(s, actor)) {
        fail('SEQUENCE', `Reviewed caller ${actor} is not the ${s.mode === 0 ? 'poster' : 'judge'} for bounty ${idKey}`, { id: idKey });
      }
      if (Number(a.round) !== s.round) fail('SEQUENCE', `Reviewed round ${a.round} is stale (current ${s.round}) for bounty ${idKey}`, { id: idKey });
      if ((a.evidenceHash as string).toLowerCase() !== s.evidenceHash.toLowerCase()) {
        fail('HASH_MISMATCH', `Reviewed evidenceHash does not equal the current round's evidenceHash for bounty ${idKey}`, {
          id: idKey,
          event: a.evidenceHash,
          current: s.evidenceHash,
        });
      }
      if (ts > s.deadline) fail('SEQUENCE', `Reviewed after the review deadline for bounty ${idKey}`, { id: idKey });
      const feedback = a.feedback as Hex;
      validFeedback(feedback, 'Reviewed', ev);
      const accepted = Boolean(a.accepted);
      s.feedbackHash = keccak256(feedback);
      s.reviewTxHashes.add(ev.transactionHash.toLowerCase());
      s.reviews.push({
        round: s.round,
        actor: a.actor as Address,
        evidenceHash: a.evidenceHash as Hex,
        accepted,
        reason: feedback,
        reasonText: utf8OrNull(feedback),
        timestamp: ts,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      if (accepted) {
        s.pendingClose = {
          outcome: s.mode === 0 ? OUT.Accepted : OUT.AcceptedJudge,
          txHash: ev.transactionHash.toLowerCase(),
          actor,
        };
      } else if (s.mode === 0) {
        s.pendingReject = { txHash: ev.transactionHash.toLowerCase(), round: s.round, evidenceHash: s.evidenceHash, timestamp: ts };
      } else {
        s.pendingClose = { outcome: OUT.RejectedBurned, txHash: ev.transactionHash.toLowerCase(), actor };
      }
      pushEvent(s, ev, ctx, caller, actor, s.round);
      return;
    }

    case 'Rejected': {
      if (!s.pendingReject || ev.transactionHash.toLowerCase() !== s.pendingReject.txHash) {
        fail('SEQUENCE', `Rejected without a preceding MAD Reviewed(false) in the same transaction (bounty ${idKey})`, { id: idKey });
      }
      if (s.mode !== 0) fail('SEQUENCE', `Rejected event only exists in MAD mode (bounty ${idKey})`, { id: idKey });
      if (s.phase !== 'Submitted') fail('SEQUENCE', `Rejected outside Submitted phase for bounty ${idKey}`, { id: idKey });
      if (!sameAddress(a.poster as string, caller) || !sameAddress(a.poster as string, s.poster)) {
        fail('SEQUENCE', `Rejected poster is not the poster / transaction sender for bounty ${idKey}`, { id: idKey });
      }
      if (Number(a.round) !== s.round) fail('SEQUENCE', `Rejected round is stale for bounty ${idKey}`, { id: idKey });
      if ((a.evidenceHash as string).toLowerCase() !== s.evidenceHash.toLowerCase()) {
        fail('HASH_MISMATCH', `Rejected evidenceHash does not equal the current evidenceHash for bounty ${idKey}`, { id: idKey });
      }
      const feedback = a.feedback as Hex;
      validFeedback(feedback, 'Rejected', ev);
      if ((a.coolingUntil as bigint) !== ts + V3_COOLING_SECONDS) {
        fail('HASH_MISMATCH', `Rejected coolingUntil does not equal timestamp + 24h for bounty ${idKey}`, {
          id: idKey,
          event: a.coolingUntil as bigint,
          computed: ts + V3_COOLING_SECONDS,
        });
      }
      s.coolingUntil = a.coolingUntil as bigint;
      s.feedbackHash = keccak256(feedback);
      s.phase = 'Rejected';
      s.pendingReject = null;
      s.rejections.push({
        round: s.round,
        actor: a.poster as Address,
        evidenceHash: a.evidenceHash as Hex,
        coolingUntil: s.coolingUntil,
        reason: feedback,
        reasonText: utf8OrNull(feedback),
        timestamp: ts,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      pushEvent(s, ev, ctx, caller, lower(a.poster as string), s.round);
      return;
    }

    case 'RevisionRequested': {
      requirePhase(s, 'Submitted', 'RevisionRequested', ev);
      if (s.mode === 2) fail('SEQUENCE', `RevisionRequested on VerifiedRule bounty ${idKey}`, { id: idKey });
      const actor = lower(a.actor as string);
      if (!sameAddress(a.actor as string, caller)) fail('SEQUENCE', `RevisionRequested actor is not the transaction sender for bounty ${idKey}`, { id: idKey });
      if (!reviewerRole(s, actor)) fail('SEQUENCE', `RevisionRequested caller is not the reviewer for bounty ${idKey}`, { id: idKey });
      if (ts > s.deadline) fail('SEQUENCE', `RevisionRequested after the review deadline for bounty ${idKey}`, { id: idKey });
      if (Number(a.round) !== s.round + 1) {
        fail('SEQUENCE', `RevisionRequested round ${a.round} is not current round ${s.round} + 1 for bounty ${idKey}`, { id: idKey });
      }
      if (s.round >= V3_MAX_REVISIONS) fail('SEQUENCE', `RevisionRequested beyond ${V3_MAX_REVISIONS} revisions for bounty ${idKey}`, { id: idKey });
      if ((a.evidenceHash as string).toLowerCase() !== s.evidenceHash.toLowerCase()) {
        fail('HASH_MISMATCH', `RevisionRequested evidenceHash does not equal the submission it refers to for bounty ${idKey}`, { id: idKey });
      }
      const feedback = a.feedback as Hex;
      validFeedback(feedback, 'RevisionRequested', ev);
      const newDeadline = a.newDeadline as bigint;
      if (newDeadline !== ts + BigInt(s.workWindow)) {
        fail('HASH_MISMATCH', `RevisionRequested newDeadline does not equal timestamp + workWindow for bounty ${idKey}`, {
          id: idKey,
          event: newDeadline,
          computed: ts + BigInt(s.workWindow),
        });
      }
      const fromRound = s.round;
      s.round = Number(a.round);
      s.phase = 'Claimed';
      s.deadline = newDeadline;
      s.evidenceHash = V3_ZERO_HASH;
      s.feedbackHash = keccak256(feedback);
      s.revisions.push({
        round: s.round,
        fromRound,
        actor: a.actor as Address,
        previousEvidenceHash: a.evidenceHash as Hex,
        newDeadline,
        reason: feedback,
        reasonText: utf8OrNull(feedback),
        timestamp: ts,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      pushEvent(s, ev, ctx, caller, actor, s.round);
      return;
    }

    case 'Reversed': {
      requirePhase(s, 'Rejected', 'Reversed', ev);
      if (s.mode !== 0) fail('SEQUENCE', `Reversed only exists in MAD mode (bounty ${idKey})`, { id: idKey });
      if (!sameAddress(a.poster as string, caller) || !sameAddress(a.poster as string, s.poster)) {
        fail('SEQUENCE', `Reversed poster is not the poster / transaction sender for bounty ${idKey}`, { id: idKey });
      }
      if (ts > s.coolingUntil) fail('SEQUENCE', `Reversed after coolingUntil for bounty ${idKey}`, { id: idKey });
      if (Number(a.round) !== s.round) fail('SEQUENCE', `Reversed round is stale for bounty ${idKey}`, { id: idKey });
      if ((a.evidenceHash as string).toLowerCase() !== s.evidenceHash.toLowerCase()) {
        fail('HASH_MISMATCH', `Reversed evidenceHash does not equal the rejected evidenceHash for bounty ${idKey}`, { id: idKey });
      }
      const feedback = a.feedback as Hex;
      validFeedback(feedback, 'Reversed', ev);
      s.feedbackHash = keccak256(feedback);
      s.reversals.push({
        round: s.round,
        actor: a.poster as Address,
        evidenceHash: a.evidenceHash as Hex,
        reason: feedback,
        reasonText: utf8OrNull(feedback),
        timestamp: ts,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      s.pendingClose = { outcome: OUT.ReversedAccepted, txHash: ev.transactionHash.toLowerCase(), actor: lower(a.poster as string) };
      pushEvent(s, ev, ctx, caller, lower(a.poster as string), s.round);
      return;
    }

    case 'Credited': {
      const beneficiary = lower(a.beneficiary as string);
      const amount = a.amount as bigint;
      const legCode = Number(a.leg);
      if (amount <= 0n) fail('CREDIT_MISMATCH', `Credited amount must be positive (bounty ${idKey})`, { id: idKey });
      if (legCode < 0 || legCode >= V3_LEG_NAMES.length) fail('CREDIT_MISMATCH', `Credited leg ${legCode} is unknown`, { id: idKey });
      s.creditedBy.set(beneficiary, (s.creditedBy.get(beneficiary) ?? 0n) + amount);
      s.outstandingBy.set(beneficiary, (s.outstandingBy.get(beneficiary) ?? 0n) + amount);
      s.credited += amount;
      s.credits.push({
        beneficiary: a.beneficiary as Address,
        leg: V3_LEG_NAMES[legCode]!,
        legCode,
        amount,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      pushEvent(s, ev, ctx, caller, null, s.round);
      return;
    }

    case 'Sunk': {
      const amount = a.amount as bigint;
      const legCode = Number(a.leg);
      if (amount <= 0n) fail('CREDIT_MISMATCH', `Sunk amount must be positive (bounty ${idKey})`, { id: idKey });
      if (legCode !== 7 && legCode !== 8) {
        fail('CREDIT_MISMATCH', `Sunk leg must be SinkReward or SinkStake, got ${V3_LEG_NAMES[legCode] ?? legCode}`, { id: idKey });
      }
      s.sunk += amount;
      s.sunkEvents.push({
        amount,
        leg: V3_LEG_NAMES[legCode]!,
        legCode,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      pushEvent(s, ev, ctx, caller, null, s.round);
      return;
    }

    case 'Withdrawn': {
      if (s.phase !== 'Closed') fail('SEQUENCE', `Withdrawn before the bounty is Closed (bounty ${idKey})`, { id: idKey });
      const beneficiary = lower(a.beneficiary as string);
      if (!sameAddress(a.caller as string, caller)) fail('SEQUENCE', `Withdrawn caller is not the transaction sender for bounty ${idKey}`, { id: idKey });
      if (beneficiary === V3_ZERO_ADDRESS || beneficiary === ctx.core) {
        fail('WITHDRAWAL_MISMATCH', `Withdrawn beneficiary ${beneficiary} is not allowed for bounty ${idKey}`, { id: idKey });
      }
      const amount = a.amount as bigint;
      const outstanding = s.outstandingBy.get(beneficiary) ?? 0n;
      if (amount <= 0n || amount !== outstanding) {
        fail('WITHDRAWAL_MISMATCH', `Withdrawn amount ${amount} does not equal the outstanding credit ${outstanding} for ${beneficiary} (bounty ${idKey})`, {
          id: idKey,
          beneficiary,
          amount: amount.toString(),
          outstanding: outstanding.toString(),
        });
      }
      s.outstandingBy.set(beneficiary, 0n);
      s.withdrawn += amount;
      s.withdrawals.push({
        beneficiary: a.beneficiary as Address,
        caller: a.caller as Address,
        amount,
        creditBefore: outstanding,
        blockNumber: ev.blockNumber,
        logIndex: ev.logIndex,
        transactionHash: ev.transactionHash,
      });
      pushEvent(s, ev, ctx, caller, null, s.round);
      return;
    }

    case 'Closed': {
      const outcome = Number(a.outcome);
      const actor = lower(a.actor as string);
      if (!sameAddress(a.actor as string, caller)) fail('SEQUENCE', `Closed actor is not the transaction sender for bounty ${idKey}`, { id: idKey });
      if (outcome <= 0 || outcome > MAX_CODE) fail('SEQUENCE', `Closed outcome ${outcome} is unknown for bounty ${idKey}`, { id: idKey });

      if (s.pendingClose !== null) {
        if (outcome !== s.pendingClose.outcome) {
          fail('SEQUENCE', `Closed outcome ${V3_OUTCOME_NAMES[outcome]} does not match the pending ${V3_OUTCOME_NAMES[s.pendingClose.outcome as number]} for bounty ${idKey}`, {
            id: idKey,
          });
        }
        if (actor !== s.pendingClose.actor) {
          fail('SEQUENCE', `Closed actor ${actor} does not match the deciding actor ${s.pendingClose.actor} for bounty ${idKey}`, { id: idKey });
        }
        s.pendingClose = null;
      } else {
        // Deadline / cancellation paths emit only Closed; the preceding phase fixes the outcome.
        if (s.phase === 'Open') {
          if (outcome === OUT.Cancelled) {
            if (actor !== s.poster) fail('SEQUENCE', `cancel must come from the poster (bounty ${idKey})`, { id: idKey });
            if (ts > s.openUntil) fail('SEQUENCE', `cancel after openUntil for bounty ${idKey}`, { id: idKey });
          } else if (outcome === OUT.ExpiredOpen) {
            if (ts <= s.openUntil) fail('SEQUENCE', `expireOpen before openUntil is strict for bounty ${idKey}`, { id: idKey });
          } else {
            fail('SEQUENCE', `Closed outcome ${V3_OUTCOME_NAMES[outcome]} is impossible from phase Open for bounty ${idKey}`, { id: idKey });
          }
        } else if (s.phase === 'Claimed') {
          const expected = s.round === 0 ? OUT.ExpiredMissingFirst : OUT.ExpiredMissingRevision;
          if (outcome !== expected) {
            fail('SEQUENCE', `Closed outcome ${V3_OUTCOME_NAMES[outcome]} is impossible from phase Claimed (round ${s.round}) for bounty ${idKey}`, { id: idKey });
          }
          if (ts <= s.deadline) fail('SEQUENCE', `expireWork before the work deadline is strict for bounty ${idKey}`, { id: idKey });
        } else if (s.phase === 'Submitted') {
          if (s.mode === 0) {
            if (outcome !== OUT.TimeoutPaidWorker) fail('SEQUENCE', `Closed outcome ${V3_OUTCOME_NAMES[outcome]} is impossible from MAD Submitted for bounty ${idKey}`, { id: idKey });
          } else {
            if (outcome !== OUT.Unresolved) fail('SEQUENCE', `Closed outcome ${V3_OUTCOME_NAMES[outcome]} is impossible from VerifiedJudge Submitted for bounty ${idKey}`, { id: idKey });
          }
          if (ts <= s.deadline) fail('SEQUENCE', `expireReview before the review deadline is strict for bounty ${idKey}`, { id: idKey });
        } else if (s.phase === 'Rejected') {
          if (outcome !== OUT.RejectedBurned) fail('SEQUENCE', `Closed outcome ${V3_OUTCOME_NAMES[outcome]} is impossible from phase Rejected for bounty ${idKey}`, { id: idKey });
          if (ts <= s.coolingUntil) fail('SEQUENCE', `finalizeReject before coolingUntil is strict for bounty ${idKey}`, { id: idKey });
        } else {
          fail('SEQUENCE', `Closed in phase ${s.phase} for bounty ${idKey}`, { id: idKey });
        }
      }

      s.outcome = outcome;
      s.phase = 'Closed';
      s.closedBy = actor;
      s.closedAt = ts;
      s.closedTxHash = ev.transactionHash;
      pushEvent(s, ev, ctx, caller, actor, s.round);
      s.closedEvent = s.events[s.events.length - 1]!;
      return;
    }

    default:
      fail('UNKNOWN_EVENT', `unhandled event ${ev.name}`, { id: idKey });
  }
}

function pushEvent(
  s: BountyState,
  ev: DecodedEvent,
  ctx: Ctx,
  caller: Address,
  actor: string | null,
  round: number | undefined,
): void {
  const args: Record<string, unknown> = { ...(ev.args as Record<string, unknown>) };
  s.events.push({
    name: ev.name,
    id: ev.id,
    blockNumber: ev.blockNumber,
    logIndex: ev.logIndex,
    blockHash: ev.blockHash,
    transactionHash: ev.transactionHash,
    timestamp: ctx.blockTimestamps.get(ev.blockNumber.toString())!,
    caller,
    actor: actor as Address | null,
    ...(round === undefined ? {} : { round }),
    args,
  });
}

// ---------------------------------------------------------------------------------------------
// Post-history audits: credit placement, Sunk vs BURN credit, settlement expectations
// ---------------------------------------------------------------------------------------------

function expectedSettlement(s: BountyState, ctx: Ctx): SettlementLeg[] {
  const out: SettlementLeg[] = [];
  const push = (to: string, leg: V3LegName, amount: bigint) => {
    if (amount > 0n) out.push({ to: lower(to), leg, amount });
  };
  const r = s.reward;
  const fee = v3FeeOn(r);
  const tip = s.tip;
  const closer = s.closedBy!;
  const payAccepted = () => {
    push(s.worker!, 'WorkerReward', r - fee);
    push(s.worker!, 'WorkerStakeReturn', r);
    push(ctx.feeRecipient, 'Fee', fee);
  };
  switch (s.outcome as number) {
    case OUT.Accepted:
    case OUT.AcceptedJudge:
    case OUT.ReversedAccepted:
      payAccepted();
      push(s.poster, 'TipReturn', tip);
      break;
    case OUT.AcceptedRule:
      payAccepted();
      push(s.poster, 'TipReturn', tip);
      break;
    case OUT.TimeoutPaidWorker:
      push(closer, 'TipCaller', tip);
      payAccepted();
      break;
    case OUT.Unresolved:
      push(closer, 'TipCaller', tip);
      push(V3_BURN_ADDRESS, 'SinkReward', r);
      push(s.worker!, 'StakeRefund', r);
      break;
    case OUT.RejectedBurned: {
      // A named judge's rejection closes immediately (no Rejected event, tip returns to poster);
      // a MAD finalizeReject after cooling pays the caller the tip and never refunds the poster.
      const closedEvent = s.closedEvent!;
      const judgeImmediate = s.reviewTxHashes.has(closedEvent.transactionHash.toLowerCase());
      push(closer, 'TipCaller', tip);
      if (judgeImmediate) {
        out.pop();
        push(s.poster, 'TipReturn', tip);
      }
      push(V3_BURN_ADDRESS, 'SinkReward', r);
      push(V3_BURN_ADDRESS, 'SinkStake', r);
      break;
    }
    case OUT.ExpiredMissingFirst:
      push(s.poster, 'RewardRefund', r);
      push(V3_BURN_ADDRESS, 'SinkStake', r);
      push(closer, 'TipCaller', tip);
      break;
    case OUT.ExpiredMissingRevision:
      push(V3_BURN_ADDRESS, 'SinkReward', r);
      push(V3_BURN_ADDRESS, 'SinkStake', r);
      push(closer, 'TipCaller', tip);
      break;
    case OUT.Cancelled:
      push(s.poster, 'RewardRefund', r);
      push(s.poster, 'TipReturn', tip);
      break;
    case OUT.ExpiredOpen:
      push(s.poster, 'RewardRefund', r);
      push(closer, 'TipCaller', tip);
      break;
    default:
      fail('SEQUENCE', `bounty ${s.id}: outcome ${s.outcome} has no settlement table`, { id: s.id.toString() });
  }
  return out;
}

function posLess(a: { blockNumber: bigint; logIndex: number }, b: { blockNumber: bigint; logIndex: number }): boolean {
  return a.blockNumber < b.blockNumber || (a.blockNumber === b.blockNumber && a.logIndex < b.logIndex);
}

function auditBounty(s: BountyState, ctx: Ctx): void {
  const closed = s.closedEvent;
  const idStr = s.id.toString();

  // 1. Credits and Sunk allocations only exist inside the closing transaction, before Closed.
  for (const c of s.credits) {
    if (!closed || c.transactionHash.toLowerCase() !== closed.transactionHash.toLowerCase() || !posLess(c, closed)) {
      fail('CREDIT_MISMATCH', `Credited outside the closing transaction for bounty ${idStr}`, {
        id: idStr,
        transactionHash: c.transactionHash,
        closedTxHash: closed?.transactionHash ?? null,
      });
    }
  }
  for (const k of s.sunkEvents) {
    if (!closed || k.transactionHash.toLowerCase() !== closed.transactionHash.toLowerCase() || !posLess(k, closed)) {
      fail('CREDIT_MISMATCH', `Sunk outside the closing transaction for bounty ${idStr}`, {
        id: idStr,
        transactionHash: k.transactionHash,
        closedTxHash: closed?.transactionHash ?? null,
      });
    }
  }
  // 2. Every withdrawal happens after Closed.
  for (const w of s.withdrawals) {
    if (!closed || !posLess(closed, w)) {
      fail('WITHDRAWAL_MISMATCH', `Withdrawn before the bounty was Closed for bounty ${idStr}`, { id: idStr });
    }
  }

  // 3. Sunk is an allocation to the BURN pull credit: each Sunk must be mirrored one-for-one by a
  //    Credited(BURN, same leg, same amount) in the same transaction, and BURN may receive nothing
  //    else. Sunk is never added to credits a second time.
  const burnCredits = s.credits.filter((c) => lower(c.beneficiary) === lower(V3_BURN_ADDRESS));
  for (const c of burnCredits) {
    if (c.leg !== 'SinkReward' && c.leg !== 'SinkStake') {
      fail('CREDIT_MISMATCH', `BURN received a non-sink credit leg ${c.leg} on bounty ${idStr}`, { id: idStr });
    }
  }
  const key = (tx: string, leg: string) => `${tx.toLowerCase()}:${leg}`;
  const burnBy = new Map<string, bigint>();
  for (const c of burnCredits) burnBy.set(key(c.transactionHash, c.leg), (burnBy.get(key(c.transactionHash, c.leg)) ?? 0n) + c.amount);
  const sunkBy = new Map<string, bigint>();
  for (const k of s.sunkEvents) sunkBy.set(key(k.transactionHash, k.leg), (sunkBy.get(key(k.transactionHash, k.leg)) ?? 0n) + k.amount);
  const keys = new Set([...burnBy.keys(), ...sunkBy.keys()]);
  for (const k of keys) {
    if ((burnBy.get(k) ?? 0n) !== (sunkBy.get(k) ?? 0n)) {
      fail('CREDIT_MISMATCH', `Sunk allocation and BURN pull credit disagree for bounty ${idStr} (${k})`, {
        id: idStr,
        key: k,
        burnCredit: (burnBy.get(k) ?? 0n).toString(),
        sunk: (sunkBy.get(k) ?? 0n).toString(),
      });
    }
  }

  // 4. Observed credits must equal exactly what the contract's settlement table says for this
  //    outcome, beneficiary and leg (fee floor(R/20) on success only, no fee on refunds/burns).
  if (closed) {
    const expected = expectedSettlement(s, ctx);
    const mapKey = (to: string, leg: string) => `${lower(to)}|${leg}`;
    const exp = new Map<string, bigint>();
    for (const e of expected) exp.set(mapKey(e.to, e.leg), (exp.get(mapKey(e.to, e.leg)) ?? 0n) + e.amount);
    const act = new Map<string, bigint>();
    for (const c of s.credits) act.set(mapKey(c.beneficiary, c.leg), (act.get(mapKey(c.beneficiary, c.leg)) ?? 0n) + c.amount);
    const all = new Set([...exp.keys(), ...act.keys()]);
    for (const k of all) {
      if ((exp.get(k) ?? 0n) !== (act.get(k) ?? 0n)) {
        fail('CREDIT_MISMATCH', `credit settlement mismatch for bounty ${idStr} on ${k}`, {
          id: idStr,
          key: k,
          expected: (exp.get(k) ?? 0n).toString(),
          observed: (act.get(k) ?? 0n).toString(),
          outcome: V3_OUTCOME_NAMES[s.outcome as number],
        });
      }
    }
  } else if (s.credits.length > 0 || s.sunkEvents.length > 0 || s.withdrawals.length > 0) {
    fail('CREDIT_MISMATCH', `bounty ${idStr} has credits or withdrawals but no Closed event`, { id: idStr });
  }

  if (s.pendingClose !== null) {
    fail('SEQUENCE', `bounty ${idStr}: ${V3_OUTCOME_NAMES[(s.pendingClose as PendingClose).outcome as number]} decision never closed`, { id: idStr });
  }
  if (s.pendingReject !== null) {
    fail('SEQUENCE', `bounty ${idStr}: MAD rejection never emitted Rejected`, { id: idStr });
  }
}

// ---------------------------------------------------------------------------------------------
// State reconciliation (optional but on by default)
// ---------------------------------------------------------------------------------------------

function pick(r: any, name: string, idx: number): any {
  if (r == null) return undefined;
  if (r[name] !== undefined) return r[name];
  if (Array.isArray(r) || typeof r === 'object') return r[idx];
  return undefined;
}

function resolutionOf(s: BountyState): V3Resolution | null {
  if (s.outcome === null || s.closedBy === null || s.closedAt === null || s.closedTxHash === null) return null;
  const name = V3_OUTCOME_NAMES[s.outcome]!;
  const base = { outcome: name, by: s.closedBy as Address, at: s.closedAt, transactionHash: s.closedTxHash };
  // Non-acceptance defaults; each acceptance branch overrides what it is.
  const none = {
    acceptanceBasis: 'none' as V3AcceptanceBasis,
    verified: false,
    subjective: false,
    reproducible: false,
    bilateral: false,
    paidOnSilence: false,
    rewardSunk: false,
  };
  switch (s.outcome) {
    case OUT.Accepted:
    case OUT.ReversedAccepted:
      // MAD: the poster is the only reviewer. Acceptance (or its reversal) is a bilateral outcome,
      // NOT verified by any third party, and it rests on the poster's judgement.
      return { ...base, kind: 'verdict', ...none, acceptanceBasis: 'poster', subjective: true, bilateral: true };
    case OUT.AcceptedJudge:
      // VerifiedJudge: verified by the named judge, but subjective (that judge's judgement).
      return { ...base, kind: 'verdict', ...none, acceptanceBasis: 'named-judge', verified: true, subjective: true };
    case OUT.AcceptedRule:
      // VerifiedRule: verified and reproducible — anyone can recompute keccak256(body) == ruleCommitment.
      return { ...base, kind: 'verdict', ...none, acceptanceBasis: 'exact-rule', verified: true, reproducible: true };
    case OUT.RejectedBurned:
      // Named-judge immediate rejection or MAD finalizeReject after cooling: R and D are sunk.
      return { ...base, kind: 'verdict', ...none, rewardSunk: true };
    case OUT.TimeoutPaidWorker:
      return { ...base, kind: 'timeout', ...none, paidOnSilence: true };
    case OUT.ExpiredMissingFirst:
      // R refunded to the poster, D sunk: the reward is not sunk.
      return { ...base, kind: 'timeout', ...none };
    case OUT.ExpiredMissingRevision:
      // After a revision, missing the revised delivery sinks both R and D.
      return { ...base, kind: 'timeout', ...none, rewardSunk: true };
    case OUT.Unresolved:
      // Named-judge silence: D returned, R sunk, no fee.
      return { ...base, kind: 'unresolved', ...none, rewardSunk: true };
    case OUT.Cancelled:
      return { ...base, kind: 'cancelled', ...none };
    case OUT.ExpiredOpen:
      return { ...base, kind: 'expired-open', ...none };
    default:
      return null;
  }
}

function statusOf(s: BountyState): V3Status {
  switch (s.phase) {
    case 'Open':
      return 'open';
    case 'Claimed':
      return 'working';
    case 'Submitted':
      return 'review';
    case 'Rejected':
      return 'cooling';
    default:
      return 'closed';
  }
}

async function readV3(client: V3ReplayClient, core: Address, fn: string, args: unknown[], blockNumber: bigint): Promise<any> {
  return client.readContract({ address: core, abi: madBountyCoreV3Abi, functionName: fn, args, blockNumber });
}

// ---------------------------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------------------------

/**
 * Replay a MADBountyCoreV3 from logs with explicit chain, core and fromBlock.
 * Throws V3ReplayError (never returns a partial result) on gaps, reorgs, hash mismatches or any
 * accounting disagreement. See docs/v3/REPLAY.md.
 */
export async function replayV3(client: V3ReplayClient, opts: ReplayV3Options): Promise<V3Replay> {
  if (!opts || typeof opts !== 'object') fail('INVALID_CONFIG', 'options are required');
  if (!Number.isInteger(opts.chainId) || opts.chainId <= 0) fail('INVALID_CONFIG', 'chainId must be a positive integer (explicit, never defaulted)');
  if (typeof opts.core !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(opts.core)) fail('INVALID_CONFIG', 'core must be an explicit 0x address');
  if (opts.fromBlock === undefined || opts.fromBlock === null) fail('INVALID_CONFIG', 'fromBlock must be explicit');
  const from = toBig(opts.fromBlock);
  if (from < 0n) fail('INVALID_CONFIG', 'fromBlock must be >= 0');
  const chunkSize = opts.chunkSize ?? 2_000;
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 100_000) fail('INVALID_CONFIG', 'chunkSize must be an integer in 1..100000');
  const reconcileState = opts.reconcileState ?? true;

  let rpcChainId: number;
  try {
    rpcChainId = await client.getChainId();
  } catch (e) {
    fail('RPC', `eth_chainId failed: ${(e as Error).message}`);
  }
  if (Number(rpcChainId) !== opts.chainId) {
    fail('CHAIN_MISMATCH', `rpc chain id ${rpcChainId} does not equal the explicitly requested chainId ${opts.chainId}`, {
      rpcChainId,
      chainId: opts.chainId,
    });
  }

  const head = await client.getBlockNumber({ cacheTime: 0 });
  const to = opts.toBlock === undefined || opts.toBlock === null ? head : toBig(opts.toBlock);
  if (to < from) fail('INVALID_CONFIG', `toBlock ${to} is before fromBlock ${from}`);
  if (to > head) fail('INVALID_CONFIG', `toBlock ${to} is ahead of the current head ${head}; refusing to guess future history`);

  const core = opts.core as Address;
  const scanned = await scanLogs(client, opts.chainId, core, from, to, chunkSize, head);

  // Fee recipient is immutable; read it at toBlock for settlement expectations.
  let feeRecipient: string;
  let token: string | null = null;
  try {
    feeRecipient = lower(String(await readV3(client, core, 'FEE_RECIPIENT', [], to)));
    token = String(await readV3(client, core, 'TOKEN', [], to));
  } catch (e) {
    fail('RPC', `could not read immutable FEE_RECIPIENT/TOKEN at block ${to}: ${(e as Error).message}`);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(feeRecipient) || feeRecipient === V3_ZERO_ADDRESS) {
    fail('INVALID_CONFIG', `FEE_RECIPIENT read at ${to} is not an address; is ${core} a MADBountyCoreV3?`);
  }

  const ctx: Ctx = {
    chainId: BigInt(opts.chainId),
    core: lower(core),
    feeRecipient: feeRecipient!,
    blockTimestamps: scanned.blockTimestamps,
    txFrom: scanned.txFrom,
  };
  const runner: Runner = { bounties: new Map(), maxId: 0n };
  for (const ev of scanned.events) processEvent(ev, runner, ctx);

  // Audit every bounty and render the public shape.
  const bounties: V3BountyReplay[] = [];
  for (const [, s] of runner.bounties) {
    auditBounty(s, ctx);
    bounties.push(renderBounty(s, scanned.asOf));
  }
  bounties.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Totals.
  const byLeg = Object.fromEntries(V3_LEG_NAMES.map((l) => [l, 0n])) as Record<V3LegName, bigint>;
  for (const b of bounties) {
    for (const c of b.credits) byLeg[c.leg] += c.amount;
  }
  let creditsOutstandingToBurn = 0n;
  for (const b of bounties) {
    for (const [addr, amt] of Object.entries(b.outstandingByBeneficiary)) {
      if (lower(addr) === lower(V3_BURN_ADDRESS)) creditsOutstandingToBurn += amt;
    }
  }
  const totals: V3ReplayTotals = {
    bounties: bounties.length,
    closed: bounties.filter((b) => b.phase === 'Closed').length,
    pending: bounties.filter((b) => b.phase !== 'Closed').length,
    credited: sum(bounties.map((b) => b.credited)),
    withdrawn: sum(bounties.map((b) => b.withdrawn)),
    outstanding: sum(bounties.map((b) => b.outstanding)),
    sunk: sum(bounties.map((b) => b.sunk)),
    byLeg,
    creditsOutstandingToBurn,
  };

  let stateChecked = false;
  if (reconcileState) {
    stateChecked = true;
    await reconcileStateWithLogs(client, core, to, opts.chainId, bounties, totals, runner.maxId);
  }

  return {
    schema: 'mad-bounty-v3-replay/1',
    chainId: opts.chainId,
    core,
    fromBlock: from,
    toBlock: to,
    asOf: scanned.asOf,
    bounties,
    totals,
    integrity: {
      chainId: opts.chainId,
      core,
      fromBlock: from,
      toBlock: to,
      headAtStart: head,
      chunks: scanned.chunks.length,
      logs: scanned.events.length,
      anchorBlockHash: scanned.anchorBlockHash,
      firstBlockHash: scanned.firstBlockHash,
      lastBlockHash: scanned.lastBlockHash,
      stateReconciled: reconcileState,
      stateChecked,
      asOf: scanned.asOf,
      feeRecipient: feeRecipient as Address,
      token: token as Address | null,
    },
  };
}

function renderBounty(s: BountyState, asOf: bigint): V3BountyReplay {
  const creditedByBeneficiary: Record<string, bigint> = {};
  const outstandingByBeneficiary: Record<string, bigint> = {};
  for (const [k, v] of s.creditedBy) creditedByBeneficiary[k] = v;
  for (const [k, v] of s.outstandingBy) outstandingByBeneficiary[k] = v;
  const resolution = resolutionOf(s);
  const status = statusOf(s);
  const closesAt = s.phase === 'Rejected' ? s.coolingUntil : s.deadline;
  const overdue = s.phase !== 'Closed' && asOf > closesAt;
  const outcomeName = s.outcome === null ? null : V3_OUTCOME_NAMES[s.outcome]!;
  return {
    id: s.id,
    mode: V3_MODE_NAMES[s.mode]!,
    modeCode: s.mode,
    poster: s.poster as Address,
    judge: s.judge as Address | null,
    worker: s.worker as Address | null,
    reward: s.reward,
    tip: s.tip,
    fee: v3FeeOn(s.reward),
    workWindow: s.workWindow,
    reviewWindow: s.reviewWindow,
    openUntil: s.openUntil,
    spec: s.spec,
    specText: s.specText,
    specHash: s.specHash,
    ruleCommitment: s.ruleCommitment,
    termsHash: s.termsHash,
    judgeAccepted: s.judgeAccepted,
    phase: s.phase,
    status,
    round: s.round,
    deadline: s.deadline,
    coolingUntil: s.coolingUntil,
    evidenceHash: s.evidenceHash,
    feedbackHash: s.feedbackHash,
    outcome: outcomeName,
    outcomeCode: s.outcome,
    resolution,
    acceptanceBasis: resolution?.acceptanceBasis ?? 'none',
    verified: resolution?.verified ?? false,
    overdue,
    closesAt,
    revised: s.revisions.length > 0,
    evidence: s.evidence,
    revisions: s.revisions,
    reviews: s.reviews,
    rejections: s.rejections,
    reversals: s.reversals,
    closedBy: s.closedBy as Address | null,
    closedAt: s.closedAt,
    closedTxHash: s.closedTxHash,
    credits: s.credits,
    sunkEvents: s.sunkEvents,
    withdrawals: s.withdrawals,
    creditedByBeneficiary,
    outstandingByBeneficiary,
    credited: s.credited,
    withdrawn: s.withdrawn,
    outstanding: s.credited - s.withdrawn,
    sunk: s.sunk,
    events: s.events,
  };
}

interface Mismatch {
  id: string;
  field: string;
  log: string;
  state: string;
}

async function reconcileStateWithLogs(
  client: V3ReplayClient,
  core: Address,
  to: bigint,
  chainId: number,
  bounties: V3BountyReplay[],
  totals: V3ReplayTotals,
  observedMaxId: bigint,
): Promise<void> {
  // Completeness: the contract's nextId must equal the ids the logs covered, contiguous from 1.
  const nextIdRaw = await readV3(client, core, 'nextId', [], to);
  const nextId = toBig(nextIdRaw);
  if (nextId > observedMaxId) {
    fail(
      'MISSING_HISTORY',
      `contract nextId is ${nextId} at block ${to} but logs only cover ids 1..${observedMaxId}: fromBlock is too late or logs are incomplete`,
      { nextId: nextId.toString(), observedMaxId: observedMaxId.toString(), fromBlock: undefined },
    );
  }
  if (nextId < observedMaxId) {
    fail('STATE_MISMATCH', `contract nextId ${nextId} is below the highest id ${observedMaxId} seen in logs`, {
      nextId: nextId.toString(),
      observedMaxId: observedMaxId.toString(),
    });
  }
  if (bounties.length > 0) {
    for (let i = 0; i < bounties.length; i++) {
      if (bounties[i]!.id !== BigInt(i + 1)) {
        fail('MISSING_HISTORY', `bounty ids are not contiguous from 1 near id ${i + 1}`, { index: i });
      }
    }
  }

  const totalOutstanding = toBig(await readV3(client, core, 'totalOutstanding', [], to));
  if (totalOutstanding !== totals.outstanding) {
    fail('STATE_MISMATCH', `totalOutstanding ${totalOutstanding} does not equal replayed outstanding ${totals.outstanding}`, {
      state: totalOutstanding.toString(),
      logs: totals.outstanding.toString(),
    });
  }

  const mismatches: Mismatch[] = [];
  const cmp = (id: string, field: string, log: unknown, state: unknown) => {
    const l = normalise(log);
    const st = normalise(state);
    if (l !== st) mismatches.push({ id, field, log: l, state: st });
  };
  const normalise = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'string') return v.toLowerCase();
    if (typeof v === 'boolean' || typeof v === 'number') return String(v);
    return String(v);
  };

  for (const b of bounties) {
    const id = b.id.toString();
    const r = await readV3(client, core, 'getBounty', [b.id], to);
    cmp(id, 'poster', b.poster, pick(r, 'poster', 0));
    cmp(id, 'reward', b.reward, pick(r, 'reward', 1));
    cmp(id, 'worker', b.worker ?? V3_ZERO_ADDRESS, pick(r, 'worker', 2));
    cmp(id, 'tip', b.tip, pick(r, 'tip', 3));
    cmp(id, 'judge', b.judge ?? V3_ZERO_ADDRESS, pick(r, 'judge', 4));
    cmp(id, 'workWindow', b.workWindow, Number(pick(r, 'workWindow', 5)));
    cmp(id, 'reviewWindow', b.reviewWindow, Number(pick(r, 'reviewWindow', 6)));
    cmp(id, 'mode', b.modeCode, Number(pick(r, 'mode', 7)));
    cmp(id, 'state', STATE_CODE[b.phase], Number(pick(r, 'state', 8)));
    cmp(id, 'round', b.round, Number(pick(r, 'round', 9)));
    cmp(id, 'outcome', b.outcomeCode ?? 0, Number(pick(r, 'outcome', 10)));
    cmp(id, 'openUntil', b.openUntil, pick(r, 'openUntil', 11));
    cmp(id, 'deadline', b.deadline, pick(r, 'deadline', 12));
    cmp(id, 'coolingUntil', b.coolingUntil, pick(r, 'coolingUntil', 13));
    cmp(id, 'specHash', b.specHash, pick(r, 'specHash', 14));
    cmp(id, 'ruleCommitment', b.ruleCommitment, pick(r, 'ruleCommitment', 15));
    cmp(id, 'evidenceHash', b.evidenceHash, pick(r, 'evidenceHash', 16));
    cmp(id, 'feedbackHash', b.feedbackHash, pick(r, 'feedbackHash', 17));
    cmp(id, 'judgeAccepted', b.judgeAccepted, Boolean(pick(r, 'judgeAccepted', 18)));

    cmp(id, 'creditedOf', b.credited, toBig(await readV3(client, core, 'creditedOf', [b.id], to)));
    cmp(id, 'sunkOf', b.sunk, toBig(await readV3(client, core, 'sunkOf', [b.id], to)));
    cmp(id, 'withdrawnOf', b.withdrawn, toBig(await readV3(client, core, 'withdrawnOf', [b.id], to)));

    const who = new Set<string>();
    for (const k of Object.keys(b.creditedByBeneficiary)) who.add(k);
    for (const k of Object.keys(b.outstandingByBeneficiary)) who.add(k);
    for (const w of b.withdrawals) who.add(lower(w.beneficiary));
    for (const addr of who) {
      const credit = toBig(await readV3(client, core, 'creditOf', [b.id, addr], to));
      cmp(id, `creditOf(${addr})`, b.outstandingByBeneficiary[addr] ?? 0n, credit);
    }
  }
  if (mismatches.length > 0) {
    fail('STATE_MISMATCH', `${mismatches.length} field(s) disagree between logs and on-chain state at block ${to}`, {
      blockNumber: to.toString(),
      mismatches: mismatches.slice(0, 20),
    });
  }
}

// ---------------------------------------------------------------------------------------------
// JSON projection (bigints as decimal strings) for CLIs and archives
// ---------------------------------------------------------------------------------------------

/** Convert a replay to JSON-safe data: bigints become decimal strings. Returns a new value. */
export function v3ReplayToJson(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(v3ReplayToJson);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = v3ReplayToJson(val);
    return out;
  }
  return v;
}
