// Chains, RPCs, deployments and app constants. Addresses come from @mad-bounty/sdk DEPLOYMENTS.
import type { Address, Chain } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { DEPLOYMENTS } from '@mad-bounty/sdk';
import type { ChainId } from './types';

export interface AdapterAddresses {
  fallback: Address;
  onchainCheck: Address;
  hashReveal: Address;
  teeML: Address;
  multi: Address;
}

export interface ChainConfig {
  id: ChainId;
  name: string;
  testnet: boolean;
  rpc: string;
  /** Free public fallbacks for calls (tried in order when `rpc` fails). Log scans use `rpc` only. */
  fallbackRpcs: { url: string; batch: number }[];
  /** Same-origin explorer snapshot (refreshed every 15 min) used when log scans fail. */
  snapshotUrl?: string;
  explorer: string;
  usdc: Address;
  core: Address;
  deployBlock: bigint;
  adapters: AdapterAddresses;
  reputation?: { receipts: Address; attest: Address };
  viemChain: Chain;
}

function build(id: ChainId, name: string, rpc: string, fallbackRpcs: { url: string; batch: number }[], snapshotUrl: string | undefined,
  explorer: string, viemChain: Chain, testnet: boolean): ChainConfig {
  const d = DEPLOYMENTS[id];
  return {
    id, name, testnet, rpc, fallbackRpcs, snapshotUrl, explorer,
    usdc: d.usdc as Address,
    core: d.core as Address,
    deployBlock: d.deployBlock,
    adapters: { ...d.verifiers } as AdapterAddresses,
    reputation: d.reputation ? { ...d.reputation } as { receipts: Address; attest: Address } : undefined,
    viemChain,
  };
}

export const CHAINS: Record<ChainId, ChainConfig> = {
  // Fallback batch sizes are the free-plan maxima (drpc rejects batches >3; Tenderly rate-limits batches).
  8453: build(8453, 'Base', 'https://base-rpc.publicnode.com',
    [{ url: 'https://mainnet.base.org', batch: 10 }, { url: 'https://gateway.tenderly.co/public/base', batch: 0 }, { url: 'https://base.drpc.org', batch: 3 }],
    '/explorer/data.json', 'https://basescan.org', base, false),
  84532: build(84532, 'Base Sepolia', 'https://base-sepolia-rpc.publicnode.com',
    [{ url: 'https://sepolia.base.org', batch: 10 }, { url: 'https://base-sepolia.gateway.tenderly.co', batch: 0 }, { url: 'https://base-sepolia.drpc.org', batch: 3 }],
    undefined, 'https://sepolia.basescan.org', baseSepolia, true),
};

export const DEFAULT_CHAIN: ChainId = 8453;
export const SUPPORTED_CHAIN_IDS: ChainId[] = [8453, 84532];
export function isSupportedChain(id: number | undefined | null): id is ChainId {
  return id === 8453 || id === 84532;
}

/** Max blocks per eth_getLogs request (publicnode caps at 50k). */
export const LOG_CHUNK = 45_000n;
/** Marker appended to post() calldata before the spec JSON bytes. */
export const SPEC_MAGIC = 'MADBSPEC1';
/** Spec JSON byte cap (UTF-8). */
export const SPEC_MAX_BYTES = 16_384;
/** Read-cache TTL in ms. */
export const CACHE_TTL_MS = 15_000;

export const txUrl = (chainId: ChainId, hash: string) => `${CHAINS[chainId].explorer}/tx/${hash}`;
export const addressUrl = (chainId: ChainId, addr: string) => `${CHAINS[chainId].explorer}/address/${addr}`;
