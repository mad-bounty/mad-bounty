/**
 * Options shared by every tool factory in this package.
 *
 * `client` is the MAD Bounty SDK client. Pass one for full control (custom RPC,
 * custom chain) or pass `rpcUrl` to let the package build a default Base client.
 */
import { createClient, DEPLOYMENTS, type MADBountyClient } from '@mad-bounty/sdk';
import type { Address, Hex, PublicClient, WalletClient } from 'viem';
import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';

export interface MadBountyToolOptions {
  /** A ready MAD Bounty SDK client. Takes precedence over `rpcUrl`. */
  client?: MADBountyClient;
  /** JSON-RPC endpoint used to build a read-only client when `client` is omitted. */
  rpcUrl?: string;
  /** Core contract override. Defaults to the Base mainnet deployment. */
  core?: Address;
  /** USDC override. Defaults to Base mainnet USDC. */
  usdc?: Address;
  /**
   * Wallet client used ONLY to produce unsigned transactions is not required:
   * write tools return calldata. Supplying a wallet client lets `sendTransactions`
   * helpers execute, but is never required and never read by the tools themselves.
   */
  walletClient?: WalletClient;
  /** Block to start log scans from. Defaults to the deployment block. */
  fromBlock?: bigint;
  /** Verifier addresses the caller considers safe for `checkBountySafety`. */
  knownSafeVerifiers?: Address[];
  /** Signers the caller trusts inside a fallback / Multi / TeeML adapter config. */
  trustedSigners?: Address[];
  /** Per-bounty adapter config the caller wants checked. */
  adapters?: {
    fallback?: Address;
    onchainCheck?: Address;
    hashReveal?: Address;
    teeML?: Address;
    multi?: Address;
  };
}

const MAINNET = DEPLOYMENTS[8453];

export const DEFAULT_RPC = 'https://base-rpc.publicnode.com';
export const DEFAULT_CORE: Address = (MAINNET?.core ?? '0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850') as Address;
export const DEFAULT_USDC: Address = (MAINNET?.usdc ?? '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913') as Address;
export const DEFAULT_FROM_BLOCK: bigint = (MAINNET?.deployBlock ?? 62801963n) as bigint;

/** Build (or reuse) the SDK client that backs every tool. */
export function resolveClient(o: MadBountyToolOptions = {}): MADBountyClient {
  if (o.client) return o.client;
  const publicClient: PublicClient = createPublicClient({
    chain: base,
    transport: http(o.rpcUrl ?? DEFAULT_RPC),
  }) as PublicClient;
  return createClient({
    publicClient,
    core: o.core ?? DEFAULT_CORE,
    usdc: o.usdc ?? DEFAULT_USDC,
  });
}

export function resolveFromBlock(o: MadBountyToolOptions = {}): bigint {
  return o.fromBlock ?? DEFAULT_FROM_BLOCK;
}

/** JSON-safe bigint stringification so tool results survive model transport. */
export function jsonSafe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

export type { Address, Hex };
export type { MADBountyClient };
