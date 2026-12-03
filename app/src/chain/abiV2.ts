// MADBountyCoreV2 ABI subset the app uses (direct viem, no SDK dependency). Kept byte-compatible with the forge
// artifact out/MADBountyCoreV2.sol/MADBountyCoreV2.json — test/chain-v2.test.ts checks every selector and topic.
// Pure module: no network.
import { parseAbi, type Address, type Hex } from 'viem';
import type { Bounty } from '@mad-bounty/sdk';

const STRUCTS = [
  'struct Params { address verifier; address claimAuthorizer; uint96 reward; uint96 deposit; uint32 workWindow; uint32 reviewWindow; uint64 openUntil; bytes32 specHash; bytes encKey; bytes verifierInit; uint8 asset; address funder; address referrer; uint256 parentId; }',
  'struct BountyV2 { address agent; uint96 reward; address verifier; uint96 deposit; address claimAuthorizer; uint64 openUntil; uint32 workWindow; address worker; uint32 reviewWindow; uint64 deadline; address vault; uint64 submittedAt; uint8 round; uint8 state; uint8 asset; bool extended; address funder; uint64 hardDeadline; bool everSubmitted; uint8 resolvedBy; bool reversed; address referrer; uint96 feePaid; bytes32 evidenceHash; uint64 parentId; uint16 feeBps; bool reopenExtended; }',
] as const;

export const coreV2Abi = parseAbi([
  ...STRUCTS,
  // views
  'function VERSION() view returns (string)',
  'function nextId() view returns (uint256)',
  'function feeBps() view returns (uint256)',
  'function feeBpsOf(uint256 id) view returns (uint256)',
  'function minDeposit(uint256 reward) pure returns (uint256)',
  'function mad() view returns (address)',
  'function usdc() view returns (address)',
  'function fundNonce(address funder) view returns (uint256)',
  'function getBounty(uint256 id) view returns (BountyV2)',
  'function paramsHash(Params p) pure returns (bytes32)',
  'function owed(uint256 id, address who) view returns (uint256)',
  // writes
  'function post(Params p) returns (uint256 id)',
  'function postFor(Params p, uint256 deadline, bytes sig) returns (uint256 id)',
  'function cancel(uint256 id)',
  'function refundExpired(uint256 id)',
  'function extendReview(uint256 id)',
  'function claim(uint256 id, uint256 authDeadline, bytes authSig)',
  'function submit(uint256 id, bytes32 evidenceHash)',
  'function reclaimAbandoned(uint256 id)',
  'function settle(uint256 id, bool accept, bytes32 noteHash)',
  'function requestRevision(uint256 id, bytes32 noteHash)',
  'function reverse(uint256 id, bytes32 noteHash)',
  'function payOnTimeout(uint256 id)',
  'function finalizeReject(uint256 id)',
  'function withdraw(uint256 id)',
  // events
  'event Posted(uint256 indexed id, address indexed agent, address indexed verifier, address vault, address funder, uint8 asset, uint256 reward, uint256 deposit, uint32 workWindow, uint32 reviewWindow, uint64 openUntil, address claimAuthorizer, address referrer, uint256 parentId, bytes32 specHash, bytes encKey)',
  'event Cancelled(uint256 indexed id)',
  'event Expired(uint256 indexed id, bool burned)',
  'event Claimed(uint256 indexed id, address indexed worker, uint64 deadline, uint64 hardDeadline)',
  'event Submitted(uint256 indexed id, bytes32 evidenceHash, uint8 round, uint64 reviewDeadline)',
  'event RevisionRequested(uint256 indexed id, uint8 round, bytes32 noteHash, uint64 workDeadline)',
  'event ReviewExtended(uint256 indexed id, uint64 reviewDeadline)',
  'event Rejected(uint256 indexed id, uint64 coolingEnd, bytes32 noteHash)',
  'event Reversed(uint256 indexed id, bytes32 noteHash)',
  'event Paid(uint256 indexed id, address indexed worker, uint256 toWorker, uint256 fee, uint8 resolvedBy)',
  'event Burned(uint256 indexed id, uint256 amount)',
  'event Abandoned(uint256 indexed id, address indexed worker, uint256 depositBurned)',
  'event Owed(uint256 indexed id, address indexed to, uint256 amount)',
  'event Withdrawn(uint256 indexed id, address indexed to, uint256 amount)',
  'event FeeRouted(uint256 indexed id, bool booked)',
  // errors
  'error BadParam()', 'error BadState()', 'error NotAllowed()', 'error TooEarly()', 'error TooLate()', 'error BadSig()',
  'error TransferFailed()', 'error WrongCore()', 'error LowGas()',
]);

/** v2 Params as the ABI wants them (all 14 fields). */
export interface PostParamsV2 {
  verifier: Address;
  claimAuthorizer: Address;
  reward: bigint;
  deposit: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  specHash: Hex;
  encKey: Hex;
  verifierInit: Hex;
  /** 0 = USDC, 1 = MAD */
  asset: number;
  /** 0x0 = msg.sender pays */
  funder: Address;
  /** 0x0 = none (USDC only) */
  referrer: Address;
  /** 0 = standalone bounty (the app never posts batches) */
  parentId: bigint;
}

export function toContractParamsV2(p: PostParamsV2) {
  return {
    verifier: p.verifier, claimAuthorizer: p.claimAuthorizer, reward: p.reward, deposit: p.deposit,
    workWindow: p.workWindow, reviewWindow: p.reviewWindow, openUntil: p.openUntil, specHash: p.specHash,
    encKey: p.encKey, verifierInit: p.verifierInit, asset: p.asset, funder: p.funder, referrer: p.referrer, parentId: p.parentId,
  };
}

export const V2_STATE_NAMES = ['None', 'Open', 'Claimed', 'Submitted', 'Rejected', 'Paid', 'Burned', 'Cancelled'] as const;
export const RESOLVED_BY = ['None', 'Verdict', 'Timeout', 'Reverse'] as const;
export type ResolvedByName = (typeof RESOLVED_BY)[number];
export type AssetName = 'USDC' | 'MAD';
/** v1 State enum codes, so `stateCode` keeps meaning the same thing across cores. */
const V1_CODE: Record<string, number> = { None: 0, Open: 1, Claimed: 2, Submitted: 3, Rejected: 4, Paid: 5, Burned: 6, Refunded: 7, Cancelled: 8 };

/** Fields only a v2 bounty has (docs/V2-SPEC.md §2 C4–C12). */
export interface BountyV2Extra {
  asset: AssetName;
  funder: Address;
  referrer: Address;
  round: number;
  everSubmitted: boolean;
  resolvedBy: ResolvedByName;
  reversed: boolean;
  submittedAt: bigint;
  hardDeadline: bigint;
  parentId: bigint;
  feePaid: bigint;
}

export interface RawBountyV2 {
  agent: Address; reward: bigint; verifier: Address; deposit: bigint; claimAuthorizer: Address; openUntil: bigint;
  workWindow: number; worker: Address; reviewWindow: number; deadline: bigint; vault: Address; submittedAt: bigint;
  round: number; state: number; asset: number; extended: boolean; funder: Address; hardDeadline: bigint;
  everSubmitted: boolean; resolvedBy: number; reversed: boolean; referrer: Address; feePaid: bigint; evidenceHash: Hex;
  parentId: bigint; feeBps: number | bigint; reopenExtended: boolean;
}

/** getBounty(id) → the shared Bounty view (rejectMode is always Burn on v2) + the v2-only fields. */
export function decodeBountyV2(id: bigint, r: RawBountyV2): { bounty: Bounty; v2: BountyV2Extra } {
  const state = V2_STATE_NAMES[r.state] ?? 'None';
  const bounty: Bounty = {
    id, agent: r.agent, verifier: r.verifier, claimAuthorizer: r.claimAuthorizer, worker: r.worker, vault: r.vault,
    reward: r.reward, deposit: r.deposit, workWindow: Number(r.workWindow), reviewWindow: Number(r.reviewWindow),
    openUntil: BigInt(r.openUntil), deadline: BigInt(r.deadline), extended: r.extended, rejectMode: 'Burn',
    state, stateCode: V1_CODE[state] ?? 0, evidenceHash: r.evidenceHash, feeBps: BigInt(r.feeBps),
  };
  const v2: BountyV2Extra = {
    asset: r.asset === 1 ? 'MAD' : 'USDC', funder: r.funder, referrer: r.referrer, round: Number(r.round),
    everSubmitted: r.everSubmitted, resolvedBy: RESOLVED_BY[r.resolvedBy] ?? 'None', reversed: r.reversed,
    submittedAt: BigInt(r.submittedAt), hardDeadline: BigInt(r.hardDeadline), parentId: BigInt(r.parentId), feePaid: BigInt(r.feePaid),
  };
  return { bounty, v2 };
}
