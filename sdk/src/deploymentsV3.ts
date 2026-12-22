// Verified MAD Bounty v3 deployments. Source: deployments/base-v3.json and
// deployments/base-sepolia-v3.json plus the readback/Sourcify evidence in docs/v3/DEPLOYMENTS.md.
// Addresses are pinned; runtimeCodeHash covers the full deployed runtime including immutables.
// These defaults assume a curated RPC and standard USDC; callers may still pass explicit pins.
import type { Address, Hex } from 'viem';
import type { DeploymentV3 } from './typesV3.js';

export interface VerifiedDeploymentV3 extends DeploymentV3 {
  feeRecipient: Address;
  /** Block at which the core was created; first block to scan for its events. */
  fromBlock: bigint;
  blockHash: Hex;
  deployTx: Hex;
}

export const DEPLOYMENTS_V3: Readonly<Record<number, VerifiedDeploymentV3>> = Object.freeze({
  8453: Object.freeze({
    chainId: 8453,
    core: '0x94359D64f92C503C418DFC615193596d144d27dD',
    token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    feeRecipient: '0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409',
    runtimeCodeHash: '0xae96dd76b39ab7879eb26d432e42d591cd7f41586a1e0d9963aed16012361b72',
    fromBlock: 73710129n,
    blockHash: '0x4f8b9394f2aedf8eba431f36c543341055f6948aaaac371083c5805e4a8f6b16',
    deployTx: '0xddf17b693d0d8bd60a5a48ef3478d564a9b60d159ebb54933c58a3c371693c6f',
  }),
  84532: Object.freeze({
    chainId: 84532,
    core: '0x878953e88409d5Ff2da5E6d3C5A0D464298938a2',
    token: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    feeRecipient: '0x4a1447FC0466cECFCa2966E1116204E7906B5aF7',
    runtimeCodeHash: '0xf9abdf8f06088fec77552cf8d10c530d4571dc21fd334b9c5d42d871f880caa9',
    fromBlock: 75052068n,
    blockHash: '0xa033c437c206580935e0b56db61f3be919d609737125527739fbc20a47a4489d',
    deployTx: '0x1ec86d1a1ff386e9ea5f18410bb2a8a9293a82a7ff41c06c32b48bceab122d77',
  }),
});

/** Undefined on chains with no verified deployment: callers must refuse rather than fall back. */
export function resolveV3Deployment(chainId: number): VerifiedDeploymentV3 | undefined {
  return DEPLOYMENTS_V3[chainId];
}
