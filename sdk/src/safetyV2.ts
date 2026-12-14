import { isAddressEqual, keccak256, parseAbi, toHex, type Address, type Hex, type PublicClient } from 'viem';
import type { Severity, SafetyWarning } from './safety.js';
import { ZERO_ADDRESS } from './types.js';
import { acceptPayoutV2, formatAssetAmountV2 } from './mathV2.js';
import { CONSTANTS_V2, type AssetName, type BountyV2 } from './typesV2.js';

/**
 * v2 verifier classification for the worker-side gate (audit/v2-internal AUD-2).
 *
 * The first Sepolia core (0xaC38…E099) only enforces C8 when a contract verifier ANSWERS core(): a contract
 * with no core() and empty verifierInit is accepted, and since settle/requestRevision/reverse all require
 * msg.sender == verifier, such a bounty can never be judged. The fixed core refuses it at post, using the
 * same rule as here: EOA or EIP-7702 account; adapter reporting this core; or ERC-1271 wallet, meaning
 * isValidSignature returns a word OR reverts with data (Safe reverts "GS020"/"Hash not approved" on a digest
 * its owners did not sign). Anything else is inert.
 */
export type VerifierKindV2 = 'eoa' | 'adapter' | 'foreignAdapter' | 'wallet1271' | 'inert';

export interface VerifierProbeV2 {
  /** The v2 core the bounty lives on. */
  core: Address;
  /** eth_getCode(verifier) is non-empty. */
  hasCode: boolean;
  /** The code itself, when known (used to spot an EIP-7702 delegation designator). */
  code?: Hex;
  /** Result of verifier.core() when it returned an address; undefined when the call failed / returned < 32 bytes. */
  reportedCore?: Address;
  /** verifier looks like an ERC-1271 wallet (isValidSignature answered, or reverted with data). */
  erc1271?: boolean;
  /** How erc1271 was inferred: 'word' = isValidSignature returned a word; 'revertData' = it reverted with data
   *  (Safe does this on an unsigned digest, but so does any fallback that reverts with a reason: IMD-5). */
  erc1271Via?: 'word' | 'revertData';
}

export interface VerifierClassV2 { kind: VerifierKindV2; warnings: SafetyWarning[] }

/** EIP-7702 delegation designator: exactly 0xef0100 || 20-byte address. The account still has its key. */
export function isEip7702Designator(code?: Hex): boolean {
  return !!code && code.length === 2 + 46 && code.slice(0, 8).toLowerCase() === '0xef0100';
}

export function classifyVerifierV2(p: VerifierProbeV2): VerifierClassV2 {
  const w: SafetyWarning[] = [];
  const add = (severity: Severity, code: string, message: string) => w.push({ severity, code, message });
  if (!p.hasCode || isEip7702Designator(p.code)) return { kind: 'eoa', warnings: w };
  if (p.reportedCore) {
    if (isAddressEqual(p.reportedCore, p.core)) return { kind: 'adapter', warnings: w };
    add('DANGER', 'FOREIGN_CORE_ADAPTER',
      `Verifier is an adapter of a different core (${p.reportedCore}). It can never settle a bounty on ${p.core}.`);
    return { kind: 'foreignAdapter', warnings: w };
  }
  if (p.erc1271) {
    if (p.erc1271Via === 'revertData')
      add('WARN', 'UNPROVEN_1271_VERIFIER',
        'Verifier is a contract that reverted (with data) on an unsigned ERC-1271 probe. Safe wallets do this, but so ' +
        'does any contract whose fallback reverts with a reason, and such a contract can never settle (IMD-5). ' +
        'Confirm the verifier is a real wallet whose owners will sign before relying on review.');
    return { kind: 'wallet1271', warnings: w };
  }
  add('DANGER', 'INERT_CONTRACT_VERIFIER',
    'Verifier is a contract with neither core() nor ERC-1271. Nobody can accept, reject or request a revision. ' +
    'The bounty only ends by verifier silence (payOnTimeout) or expiry, so treat any spec promise of review as void.');
  return { kind: 'inert', warnings: w };
}

// ---------------------------------------------------------------------------------------------
// Worker-side gate for a v2 bounty. The v2 core has no REFUND mode (a reject always burns the
// reward AND the deposit), so the verifier question is not "can this verifier steal my work" but
// "can this verifier ever settle at all" — exactly what classifyVerifierV2 answers. This function
// does not re-implement that classification; it consumes it.

export interface SafetyOptionsV2 {
  /** Worker address, to flag self-dealing. */
  worker?: Address;
  /** Override "now" (unix seconds). */
  now?: bigint;
  /** Max acceptable deposit/reward ratio before WARN (default 0.25, same as v1). */
  maxDepositRatio?: number;
  /** Min comfortable work window in seconds (default 6h, same as v1). */
  minWorkWindow?: number;
  /** Review window above which funds-lock is flagged (default 7d, same as v1). */
  longReviewWindow?: number;
}

export interface SafetyReportV2 {
  id: bigint;
  /** false if any DANGER warning is present */
  safe: boolean;
  warnings: SafetyWarning[];
  bounty: BountyV2;
  /** classification result from classifyVerifierV2 (its warnings are also in `warnings`) */
  verifier: { kind: VerifierKindV2; warnings: SafetyWarning[] };
  /** what the worker receives on accept, and loses on reject/abandon — in the bounty's asset */
  economics: {
    asset: AssetName; depositAtRisk: string; payoutOnAccept: string; fee: string; depositToRewardPct: number;
  };
}

/** Collect the facts checkBountyForWorkerV2 needs; `checkVerifierV2` lets a client reuse its own read. */
export interface DepsV2 {
  getBounty: (id: bigint) => Promise<BountyV2>;
  publicClient: Pick<PublicClient, 'getCode' | 'readContract' | 'getBlock'>;
  core: Address;
  checkVerifierV2?: (id: bigint) => Promise<VerifierClassV2>;
}

/** Pure v2 verdict: state, time, hardDeadline and the (pre-classified) verifier. */
export function assessBountyV2(
  b: BountyV2,
  opts: SafetyOptionsV2 & { now: bigint; verifierClass: VerifierClassV2 },
): SafetyReportV2 {
  const w: SafetyWarning[] = [...opts.verifierClass.warnings];
  const add = (severity: Severity, code: string, message: string) => w.push({ severity, code, message });

  if (b.state === 'None') add('DANGER', 'NOT_FOUND', 'Bounty does not exist on the v2 core.');
  else if (b.state !== 'Open') add('DANGER', 'NOT_OPEN', `Bounty is ${b.state} on the v2 core, not claimable.`);
  else if (opts.now > b.openUntil) add('DANGER', 'EXPIRED', 'openUntil has passed; claim will revert.');
  // C4: hardDeadline is claim + work + 3*(work+review). Set on claim; 0 while Open.
  if (b.hardDeadline > 0n && opts.now > b.hardDeadline)
    add('DANGER', 'HARD_DEADLINE_PASSED',
      'The v2 hardDeadline has passed: no revision and no re-claim after abandonment can happen, so only the current phase can still finish.');

  if (opts.worker) {
    if (isAddressEqual(opts.worker, b.agent)) add('WARN', 'SELF_CLAIM', 'You are the agent of this bounty.');
    if (isAddressEqual(opts.worker, b.verifier)) add('WARN', 'SELF_VERIFY', 'You are the verifier of this bounty.');
  }
  if (!isAddressEqual(b.claimAuthorizer, ZERO_ADDRESS))
    add('INFO', 'CLAIM_AUTH_REQUIRED', `Claims need an EIP-712 Claim signature from ${b.claimAuthorizer}.`);
  if (opts.verifierClass.kind === 'eoa')
    add('INFO', 'VERIFIER_EOA', 'Verifier is an EOA (a person or bot key), not an audited adapter contract.');

  const ratio = b.reward > 0n ? Number((b.deposit * 10_000n) / b.reward) / 10_000 : 0;
  if (b.state !== 'None') {
    const maxRatio = opts.maxDepositRatio ?? 0.25;
    if (ratio > maxRatio)
      add('WARN', 'HIGH_DEPOSIT', `Deposit is ${(ratio * 100).toFixed(1)}% of reward (> ${(maxRatio * 100).toFixed(0)}%).`);

    const minWork = opts.minWorkWindow ?? 6 * 3600;
    if (b.workWindow < minWork)
      add('WARN', 'SHORT_WORK_WINDOW', `Work window is ${(b.workWindow / 3600).toFixed(1)}h; missing it burns your deposit.`);
    const longReview = opts.longReviewWindow ?? 7 * 86400;
    if (b.reviewWindow > longReview)
      add('INFO', 'LONG_REVIEW', `Review window ${(b.reviewWindow / 86400).toFixed(1)}d (extendable once to ${(2 * b.reviewWindow / 86400).toFixed(1)}d); funds stay locked meanwhile.`);

    if (b.asset === 'MAD')
      add('WARN', 'MAD_ASSET_DEPOSIT',
        'Reward and deposit are MAD (18 decimals), not USDC: the deposit you post and the payout you receive move with the MAD price.');
    add('INFO', 'V2_REJECT_BURNS_ALL',
      'v2 has no REFUND mode: on reject the reward AND your deposit burn (24h cooling, then anyone may finalizeReject). Verifier silence still pays you via payOnTimeout.');
    add('INFO', 'REVISION_ROUNDS',
      `v2 allows up to ${CONSTANTS_V2.MAX_REVISIONS} revision rounds: each one reopens a work window, keeps your deposit locked, and is capped by hardDeadline.`);
  }

  const { toWorker, fee } = acceptPayoutV2(b.reward, b.deposit, b.feeBps);
  return {
    id: b.id, safe: !w.some((x) => x.severity === 'DANGER'), warnings: w, bounty: b,
    verifier: { kind: opts.verifierClass.kind, warnings: opts.verifierClass.warnings },
    economics: {
      asset: b.asset,
      depositAtRisk: formatAssetAmountV2(b.deposit, b.asset),
      payoutOnAccept: formatAssetAmountV2(toWorker, b.asset),
      fee: formatAssetAmountV2(fee, b.asset),
      depositToRewardPct: Math.round(ratio * 10_000) / 100,
    },
  };
}

/**
 * Worker-side safety check for a v2 bounty. Reads the bounty, classifies its verifier with the same
 * AUD-2 logic madb_v2_check_verifier exposes, and returns an assessBountyV2 verdict. Reads only.
 */
export async function checkBountyForWorkerV2(
  deps: DepsV2, id: bigint, opts: SafetyOptionsV2 = {},
): Promise<SafetyReportV2> {
  const b = await deps.getBounty(id);
  const now = opts.now ?? (await deps.publicClient.getBlock()).timestamp;
  const verifierClass = deps.checkVerifierV2
    ? await deps.checkVerifierV2(id)
    : classifyVerifierV2(await probeVerifierV2(deps.publicClient, deps.core, b.verifier));
  return assessBountyV2(b, { ...opts, now, verifierClass });
}

const CORE_ABI = parseAbi(['function core() view returns (address)']);
const ERC1271_ABI = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)']);
const PROBE_DIGEST: Hex = keccak256(toHex('madbounty.v2.verifier-probe'));
const PROBE_SIG: Hex = '0x';

/** Revert data anywhere in a viem error chain ('0x' or absent = empty revert). */
function revertData(e: unknown): Hex | undefined {
  for (let c = e as { data?: unknown; cause?: unknown } | undefined; c; c = c.cause as typeof c) {
    if (typeof c.data === 'string' && c.data.startsWith('0x')) return c.data as Hex;
    if (c.data && typeof c.data === 'object') return '0x00'; // viem decoded it, so data was present
  }
  return undefined;
}

/** Read the facts classifyVerifierV2 needs. Reads only; never sends a transaction. */
export async function probeVerifierV2(
  pc: Pick<PublicClient, 'getCode' | 'readContract'>, core: Address, verifier: Address,
): Promise<VerifierProbeV2> {
  const code = await pc.getCode({ address: verifier });
  const hasCode = !!code && code !== '0x';
  if (!hasCode) return { core, hasCode };
  if (isEip7702Designator(code)) return { core, hasCode, code };
  let reportedCore: Address | undefined;
  try {
    reportedCore = await pc.readContract({ address: verifier, abi: CORE_ABI, functionName: 'core' });
  } catch { /* no core(): fall through */ }
  if (reportedCore) return { core, hasCode, code, reportedCore };
  let erc1271 = false;
  let erc1271Via: VerifierProbeV2['erc1271Via'];
  try {
    const r = await pc.readContract({ address: verifier, abi: ERC1271_ABI, functionName: 'isValidSignature', args: [PROBE_DIGEST, PROBE_SIG] });
    erc1271 = typeof r === 'string' && r.length === 10;
    if (erc1271) erc1271Via = 'word';
  } catch (e) {
    const d = revertData(e);
    erc1271 = !!d && d !== '0x';
    if (erc1271) erc1271Via = 'revertData';
  }
  return { core, hasCode, code, erc1271, erc1271Via };
}
