// Base is fixed in source (deployments/base-v3.json). Only loopback can opt into Anvil.
import { isAddress, getAddress, type Address, type Hex } from 'viem';

export const V3_LOCAL_CHAIN_ID = 31337 as const;
export const V3_LOCAL_RPC = 'http://127.0.0.1:8681' as const;
export const V3_LOCAL_STORAGE_KEY = 'madb.v3.local.v1';

export interface PinnedAnvilV3 {
  chainId: typeof V3_LOCAL_CHAIN_ID;
  rpcUrl: typeof V3_LOCAL_RPC;
  core: Address;
  token: Address;
  /** keccak256 of the deployed core runtime (immutables included). The SDK checks this on every read. */
  runtimeCodeHash: Hex;
}

/**
 * The canonical local deployment produced by `node scripts/v3-local-deploy.mjs` on a fresh Anvil
 * (chain 31337, 127.0.0.1:8681, account #0, fee recipient = account #0). NOT a public deployment.
 */
export const V3_ANVIL_PIN: PinnedAnvilV3 = {
  chainId: 31337,
  rpcUrl: 'http://127.0.0.1:8681',
  core: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
  token: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
  runtimeCodeHash: '0xb58a1dd5702cda8932962035e870ca8e6a73876a92c46681c8281c96cb702b7e',
};

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ZERO_HASH = `0x${'0'.repeat(64)}`;
const HASH_RE = /^0x[\da-fA-F]{64}$/;

/** True only for loopback hosts. `localhost.evil.com`, `127.0.0.1.nip.io` and the like are public. */
export function isLocalPreviewHost(hostname: string): boolean {
  const h = (hostname || '').trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

export type PinResult = { ok: true; config: PinnedAnvilV3 } | { ok: false; error: string };

/**
 * Validate an untrusted JSON value as a pinned Anvil config. Only chain 31337 on
 * http://127.0.0.1:8681 is accepted: a preview can never be pointed at a public chain or RPC.
 */
export function validatePinnedAnvilV3(raw: unknown): PinResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Config must be a JSON object.' };
  const r = raw as Record<string, unknown>;
  const extra = Object.keys(r).filter((k) => !['chainId', 'rpcUrl', 'core', 'token', 'runtimeCodeHash'].includes(k));
  if (extra.length) return { ok: false, error: `Unknown config field: ${extra[0]}.` };
  if (r.chainId !== V3_LOCAL_CHAIN_ID) return { ok: false, error: `Only local Anvil chain ${V3_LOCAL_CHAIN_ID} is accepted.` };
  if (r.rpcUrl !== V3_LOCAL_RPC) return { ok: false, error: `Only ${V3_LOCAL_RPC} is accepted.` };
  if (typeof r.core !== 'string' || !isAddress(r.core) || r.core.toLowerCase() === ZERO_ADDRESS) return { ok: false, error: 'Invalid core address.' };
  if (typeof r.token !== 'string' || !isAddress(r.token) || r.token.toLowerCase() === ZERO_ADDRESS) return { ok: false, error: 'Invalid token address.' };
  if (r.core.toLowerCase() === r.token.toLowerCase()) return { ok: false, error: 'Core and token must differ.' };
  if (typeof r.runtimeCodeHash !== 'string' || !HASH_RE.test(r.runtimeCodeHash) || r.runtimeCodeHash.toLowerCase() === ZERO_HASH) {
    return { ok: false, error: 'Invalid runtime code hash.' };
  }
  return {
    ok: true,
    config: {
      chainId: V3_LOCAL_CHAIN_ID,
      rpcUrl: V3_LOCAL_RPC,
      core: getAddress(r.core),
      token: getAddress(r.token),
      runtimeCodeHash: r.runtimeCodeHash.toLowerCase() as Hex,
    },
  };
}

/** Minimal storage shape so tests and private-mode browsers can use a plain object. */
export interface ConfigStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocalEnv {
  hostname: string;
  storage: ConfigStorage;
}

/**
 * Read the saved config. Takes only hostname + storage: there is deliberately no parameter for a
 * URL, search string or hash, so a link can never supply a deployment.
 */
export function loadPinnedConfig(env: LocalEnv): PinnedAnvilV3 | undefined {
  if (!isLocalPreviewHost(env.hostname)) return undefined;
  let raw: string | null = null;
  try { raw = env.storage.getItem(V3_LOCAL_STORAGE_KEY); } catch { return undefined; }
  if (!raw) return undefined;
  try {
    const parsed = validatePinnedAnvilV3(JSON.parse(raw));
    return parsed.ok ? parsed.config : undefined;
  } catch { return undefined; }
}

/** Explicit opt-in: the caller must pass acknowledged === true, and only loopback hosts may save. */
export function savePinnedConfig(env: LocalEnv, raw: unknown, acknowledged: boolean): PinResult {
  if (!isLocalPreviewHost(env.hostname)) return { ok: false, error: 'The v3 preview can only be enabled on localhost.' };
  if (acknowledged !== true) return { ok: false, error: 'Explicit acknowledgement of the local-only preview is required.' };
  const checked = validatePinnedAnvilV3(raw);
  if (!checked.ok) return checked;
  try { env.storage.setItem(V3_LOCAL_STORAGE_KEY, JSON.stringify(checked.config)); }
  catch { return { ok: false, error: 'This browser refused to save the local config.' }; }
  return checked;
}

export function clearPinnedConfig(storage: ConfigStorage): void {
  try { storage.removeItem(V3_LOCAL_STORAGE_KEY); } catch { /* private mode */ }
}

export const V3_BASE_PIN = Object.freeze({
  chainId: 8453,
  rpcUrl: 'https://mainnet.base.org',
  core: '0x94359D64f92C503C418DFC615193596d144d27dD',
  token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  runtimeCodeHash: '0xae96dd76b39ab7879eb26d432e42d591cd7f41586a1e0d9963aed16012361b72',
} as const);
export type V3Pin = typeof V3_BASE_PIN | PinnedAnvilV3;
