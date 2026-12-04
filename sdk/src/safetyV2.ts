import { isAddressEqual, keccak256, parseAbi, toHex, type Address, type Hex, type PublicClient } from 'viem';
import type { Severity, SafetyWarning } from './safety.js';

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
