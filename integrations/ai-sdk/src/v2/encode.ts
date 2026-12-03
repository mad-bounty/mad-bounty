/**
 * Pure v2 encoding helpers (no RPC). Mirrors src/v2/MADBountyCoreV2.sol; the anvil suite checks
 * paramsHashV2 against the deployed core's own paramsHash().
 *
 * Temporary home: once @mad-bounty/sdk 2.x exports the v2 helpers, re-export them from there.
 */
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseUnits,
  toBytes,
  type Address,
  type Hex,
} from 'viem';
import { madBountyCoreV2Abi } from './abi.js';

export const ZERO: Address = '0x0000000000000000000000000000000000000000';

export const ASSET = { USDC: 0, MAD: 1 } as const;
export type AssetName = keyof typeof ASSET;
export const ASSET_NAMES = ['USDC', 'MAD'] as const;
export const ASSET_DECIMALS: Record<AssetName, number> = { USDC: 6, MAD: 18 };

export const STATE_NAMES_V2 = ['None', 'Open', 'Claimed', 'Submitted', 'Rejected', 'Paid', 'Burned', 'Cancelled'] as const;
export const RESOLVED_BY_NAMES = ['None', 'Verdict', 'Timeout', 'Reverse'] as const;

/** Core v2 constants (MADBountyCoreV2.sol). */
export const V2 = {
  BPS: 10_000n,
  MIN_DEPOSIT_BPS: 1_000n,
  MAX_FEE_BPS: 500n,
  MIN_REWARD: { USDC: 1_000_000n, MAD: 500n * 10n ** 18n },
  MAX_REWARD: { USDC: 1_000_000_000n, MAD: 500_000n * 10n ** 18n },
  MIN_WORK: 3600,
  MAX_WORK: 30 * 86400,
  MIN_REVIEW: 12 * 3600,
  MAX_REVIEW: 30 * 86400,
  MAX_OPEN: 180 * 86400,
  COOLING: 24 * 3600,
  MAX_REVISIONS: 3,
  MAX_BATCH: 150,
} as const;

/** Calldata-tail markers. MADBNOTE1 carries a verifier's revision/verdict note (noteHash = keccak(note)). */
export const SPEC_MARKER = 'MADBSPEC1';
export const EVIDENCE_MARKER = 'MADBEVID1';
export const NOTE_MARKER = 'MADBNOTE1';

export interface ParamsV2 {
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
  asset: number;
  funder: Address;
  referrer: Address;
  parentId: bigint;
}

/** ceil(10% of reward), no absolute floor (C3). */
export function minDepositV2(reward: bigint): bigint {
  return (reward * V2.MIN_DEPOSIT_BPS + V2.BPS - 1n) / V2.BPS;
}

export function toUnits(amount: number | string, asset: AssetName): bigint {
  return parseUnits(String(amount), ASSET_DECIMALS[asset]);
}

export function formatUnitsPlain(raw: bigint, asset: AssetName): string {
  const d = BigInt(ASSET_DECIMALS[asset]);
  const base = 10n ** d;
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(Number(d), '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function buildParamsV2(p: Partial<ParamsV2> & Pick<ParamsV2, 'verifier' | 'reward' | 'specHash'>): ParamsV2 {
  return {
    claimAuthorizer: ZERO,
    deposit: minDepositV2(p.reward),
    workWindow: 86400,
    reviewWindow: 86400,
    openUntil: 0n,
    encKey: '0x',
    verifierInit: '0x',
    asset: ASSET.USDC,
    funder: ZERO,
    referrer: ZERO,
    parentId: 0n,
    ...p,
  };
}

const postFn = madBountyCoreV2Abi.find((x) => x.type === 'function' && x.name === 'post') as {
  inputs: readonly [{ components: readonly { name: string; type: string }[] }];
};
const PARAMS_TUPLE = [{ type: 'tuple', components: postFn.inputs[0].components }] as const;

/** keccak256(abi.encode(params with funder zeroed)) — what a funder's FundPost signature binds. */
export function paramsHashV2(p: ParamsV2): Hex {
  return keccak256(encodeAbiParameters(PARAMS_TUPLE as never, [{ ...p, funder: ZERO }] as never));
}

/** keccak256(abi.encode(parentSpecHash, paramsHash[])) — what postBatchFor's funder signs. */
export function batchHashV2(parentSpecHash: Hex, children: ParamsV2[]): Hex {
  return keccak256(
    encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32[]' }], [parentSpecHash, children.map(paramsHashV2)]),
  );
}

export function appendTail(data: Hex, marker: string, payload: string): Hex {
  const raw = toBytes(data);
  const m = new TextEncoder().encode(marker);
  const body = new TextEncoder().encode(payload);
  const out = new Uint8Array(raw.length + m.length + body.length);
  out.set(raw, 0);
  out.set(m, raw.length);
  out.set(body, raw.length + m.length);
  return `0x${Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('')}` as Hex;
}

export function noteHash(note: string | undefined): Hex {
  return note ? keccak256(toBytes(note)) : (('0x' + '00'.repeat(32)) as Hex);
}

/** EIP-712 typed data a separate funder signs (C7). Domain name/version from the core's EIP712("MADBounty","2"). */
export function fundPostTypedData(a: {
  core: Address;
  chainId: number;
  funder: Address;
  poster: Address;
  paramsHash: Hex;
  nonce: bigint;
  deadline: bigint;
}) {
  return {
    domain: { name: 'MADBounty', version: '2', chainId: a.chainId, verifyingContract: a.core },
    types: {
      FundPost: [
        { name: 'funder', type: 'address' },
        { name: 'poster', type: 'address' },
        { name: 'paramsHash', type: 'bytes32' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'FundPost' as const,
    message: { funder: a.funder, poster: a.poster, paramsHash: a.paramsHash, nonce: a.nonce, deadline: a.deadline },
  };
}

export function encodeV2(functionName: string, args: readonly unknown[]): Hex {
  return encodeFunctionData({ abi: madBountyCoreV2Abi, functionName: functionName as never, args: args as never });
}
