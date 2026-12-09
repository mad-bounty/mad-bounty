import type { Address, Hex } from 'viem';
import { ZERO_ADDRESS } from './types.js';

// v2 core (docs/V2-SPEC.md). v1 types stay in types.ts; nothing here changes them.

export const STATE_NAMES_V2 = ['None', 'Open', 'Claimed', 'Submitted', 'Rejected', 'Paid', 'Burned', 'Cancelled'] as const;
export type StateNameV2 = (typeof STATE_NAMES_V2)[number];

export const ASSET_NAMES = ['USDC', 'MAD'] as const;
export type AssetName = (typeof ASSET_NAMES)[number];
export const Asset = { USDC: 0, MAD: 1 } as const;

export const RESOLVED_BY_NAMES = ['None', 'Verdict', 'Timeout', 'Reverse'] as const;
export type ResolvedByName = (typeof RESOLVED_BY_NAMES)[number];

/** Constants mirrored from MADBountyCoreV2. USDC amounts are 6-decimal base units; MAD amounts are 18-decimal. */
export const CONSTANTS_V2 = {
  MAX_FEE_BPS: 500n,
  /** C3: 10% of reward, no absolute floor. */
  MIN_DEPOSIT_BPS: 1_000n,
  MIN_REWARD: 1_000_000n,
  MAX_REWARD: 1_000_000_000n,
  MIN_REWARD_MAD: 500n * 10n ** 18n,
  MAX_REWARD_MAD: 500_000n * 10n ** 18n,
  MIN_WORK: 3600,
  MAX_WORK: 30 * 86400,
  MIN_REVIEW: 12 * 3600,
  MAX_REVIEW: 30 * 86400,
  MAX_OPEN: 180 * 86400,
  COOLING: 86400,
  MAX_REVISIONS: 3,
  MAX_BATCH: 150,
  BURN: '0x000000000000000000000000000000000000dEaD' as Address,
} as const;

export interface PostParamsV2 {
  verifier: Address;
  claimAuthorizer?: Address;
  reward: bigint;
  /** Defaults to defaultDepositForV2(reward) = ceil(10%). */
  deposit?: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint | number;
  specHash: Hex;
  encKey?: Hex;
  verifierInit?: Hex;
  /** 'USDC' (default) or 'MAD'. */
  asset?: AssetName;
  /** Address whose money is escrowed; omit/0x0 = the caller. Non-caller funders must sign FundPost. */
  funder?: Address;
  /** Optional integrator that earns 10% of the USDC fee (must differ from the funder). */
  referrer?: Address;
}

export interface ParentSpecV2 { specHash: Hex }

export interface BountyV2 {
  id: bigint;
  coreVersion: 'v2';
  agent: Address;
  funder: Address;
  verifier: Address;
  claimAuthorizer: Address;
  worker: Address;
  vault: Address;
  asset: AssetName;
  reward: bigint;
  deposit: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  deadline: bigint;
  hardDeadline: bigint;
  submittedAt: bigint;
  round: number;
  extended: boolean;
  everSubmitted: boolean;
  reversed: boolean;
  resolvedBy: ResolvedByName;
  referrer: Address;
  feePaid: bigint;
  feeBps: bigint;
  parentId: bigint;
  state: StateNameV2;
  stateCode: number;
  evidenceHash: Hex;
}

export interface ParentV2 {
  id: bigint;
  funder: Address;
  asset: AssetName;
  count: number;
  paidCount: number;
  totalReward: bigint;
  paidReward: bigint;
  specHash: Hex;
  referrer: Address;
  firstId: bigint;
}

/**
 * v2 deployments, keyed by chain id. Mainnet 8453 carries the live v2 core and FeeRouter;
 * Sepolia is intentionally absent here and configured via env when testing a fresh deployment.
 */
export const DEPLOYMENTS_V2: Record<number, { core: Address; router: Address; deployBlock: bigint; usdc: Address }> = {
  8453: {
    core: '0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b',
    router: '0x0b7c13C7678DB27221299697b1b3102867006430',
    deployBlock: 66068528n,
    usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  },
};
