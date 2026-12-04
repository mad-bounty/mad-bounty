import { isAddressEqual, keccak256, parseAbi, toHex, type Address, type Hex, type PublicClient } from 'viem';
import type { Severity, SafetyWarning } from './safety.js';

/**
 * v2 verifier classification for the worker-side gate (audit/v2-internal AUD-2).
 *
 * MADBountyCoreV2.post only enforces C8 when a contract verifier ANSWERS core(). A contract that has no
 * core() (and empty verifierInit) is accepted, and since settle/requestRevision/reverse all require
 * msg.sender == verifier, such a bounty can never be judged: it only leaves via payOnTimeout or
 * refundExpired. The deployed core is immutable, so this gate is the guard.
 */
export type VerifierKindV2 = 'eoa' | 'adapter' | 'foreignAdapter' | 'wallet1271' | 'inert';

export interface VerifierProbeV2 {
  /** The v2 core the bounty lives on. */
  core: Address;
  /** eth_getCode(verifier) is non-empty. */
  hasCode: boolean;
  /** Result of verifier.core() when it returned an address; undefined when the call failed / returned < 32 bytes. */
  reportedCore?: Address;
  /** verifier answered ERC-1271 isValidSignature at all (any well-formed bytes4 reply counts as "can sign"). */
  erc1271?: boolean;
}

export interface VerifierClassV2 { kind: VerifierKindV2; warnings: SafetyWarning[] }

export function classifyVerifierV2(p: VerifierProbeV2): VerifierClassV2 {
  const w: SafetyWarning[] = [];
  const add = (severity: Severity, code: string, message: string) => w.push({ severity, code, message });
  if (!p.hasCode) return { kind: 'eoa', warnings: w };
  if (p.reportedCore) {
    if (isAddressEqual(p.reportedCore, p.core)) return { kind: 'adapter', warnings: w };
    add('DANGER', 'FOREIGN_CORE_ADAPTER',
      `Verifier is an adapter of a different core (${p.reportedCore}). It can never settle a bounty on ${p.core}.`);
    return { kind: 'foreignAdapter', warnings: w };
  }
  if (p.erc1271) return { kind: 'wallet1271', warnings: w };
  add('DANGER', 'INERT_CONTRACT_VERIFIER',
    'Verifier is a contract with neither core() nor ERC-1271. Nobody can accept, reject or request a revision. ' +
    'The bounty only ends by verifier silence (payOnTimeout) or expiry, so treat any spec promise of review as void.');
  return { kind: 'inert', warnings: w };
}

const CORE_ABI = parseAbi(['function core() view returns (address)']);
const ERC1271_ABI = parseAbi(['function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)']);
// A fixed digest and a 65-byte zero signature: a real 1271 wallet answers (usually 0xffffffff); a contract
// without the function reverts or returns no data.
const PROBE_DIGEST: Hex = keccak256(toHex('madbounty.v2.verifier-probe'));
const PROBE_SIG: Hex = `0x${'00'.repeat(65)}`;

/** Read the three facts classifyVerifierV2 needs. Reads only; never sends a transaction. */
export async function probeVerifierV2(
  pc: Pick<PublicClient, 'getCode' | 'readContract'>, core: Address, verifier: Address,
): Promise<VerifierProbeV2> {
  const code = await pc.getCode({ address: verifier });
  const hasCode = !!code && code !== '0x';
  if (!hasCode) return { core, hasCode };
  let reportedCore: Address | undefined;
  try {
    reportedCore = await pc.readContract({ address: verifier, abi: CORE_ABI, functionName: 'core' });
  } catch { /* no core(): fall through */ }
  if (reportedCore) return { core, hasCode, reportedCore };
  let erc1271 = false;
  try {
    const r = await pc.readContract({ address: verifier, abi: ERC1271_ABI, functionName: 'isValidSignature', args: [PROBE_DIGEST, PROBE_SIG] });
    erc1271 = typeof r === 'string' && r.length === 10;
  } catch { /* not a 1271 wallet */ }
  return { core, hasCode, erc1271 };
}
