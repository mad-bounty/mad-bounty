import type { Address, ContractFunctionReturnType, Hex, PublicClient } from 'viem';
import type { madBountyCoreV3Abi } from './abiV3.js';

export interface DeploymentV3 {
  chainId: number;
  core: Address;
  token: Address;
  /** Keccak-256 of deployed core runtime including immutables. */
  runtimeCodeHash: Hex;
}

export interface MADBountyClientV3Config extends DeploymentV3 {
  publicClient: Pick<PublicClient, 'getChainId' | 'getBlock' | 'getCode' | 'readContract' | 'getLogs' | 'getBlockNumber'>;
}

export type JobV3 = ContractFunctionReturnType<typeof madBountyCoreV3Abi, 'view', 'getBounty'> & {
  id: bigint;
  termsHash: Hex;
  blockNumber: bigint;
};

export type PostV3 = {
  reward: bigint;
  tip: bigint;
  workWindow: number;
  reviewWindow: number;
  openUntil: bigint;
  spec: Hex;
} & (
  | { mode: 'MAD'; judge?: never; ruleCommitment?: never }
  | { mode: 'VerifiedJudge'; judge: Address; ruleCommitment?: never }
  | { mode: 'VerifiedRule'; ruleCommitment: Hex; judge?: never }
);

export type DeliveryV3 =
  | { body: Hex; ref?: never; encRef?: never; artifactDigest?: never }
  | { ref: string; artifactDigest: Hex; body?: never; encRef?: never }
  | { encRef: string; artifactDigest: Hex; body?: never; ref?: never };

type EvidenceV3 = { round: number; evidenceHash: Hex };
export type ActionV3 =
  | { action: 'post'; params: PostV3 }
  | ({ id: bigint } & (
    | { action: 'cancel' | 'expireOpen' | 'finalizeReject' | 'withdraw' }
    | { action: 'withdrawFor'; beneficiary: Address }
    | { action: 'acceptJudge'; termsHash: Hex }
    | { action: 'claim'; termsHash: Hex; candidateBody?: Hex }
    | { action: 'submit'; round: number; delivery: DeliveryV3 }
    | { action: 'expireWork'; round: number }
    | ({ action: 'expireReview' } & EvidenceV3)
    | ({ action: 'review'; accepted: boolean; feedback: Hex } & EvidenceV3)
    | ({ action: 'revise' | 'reverse'; feedback: Hex } & EvidenceV3)
  ));

export interface TransactionV3 {
  readonly chainId: number;
  readonly from: Address;
  readonly to: Address;
  readonly data: Hex;
  readonly value: 0n;
}

export interface PlanV3 {
  readonly action: ActionV3['action'];
  readonly blockNumber: bigint;
  readonly approval?: TransactionV3 & { readonly amount: bigint; readonly spender: Address };
  readonly transaction: TransactionV3;
}
