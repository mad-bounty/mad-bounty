// Dual-core client: one surface over the v1 core and (when configured) the v2 core.
// Every bounty it returns carries coreVersion = the core the record was read from.
import { getAddress, type Account, type Address, type Chain, type PublicClient, type Transport, type WalletClient } from 'viem';
import { createClient, type MADBountyClient } from './client.js';
import { createClientV2, type MADBountyClientV2 } from './clientV2.js';
import { MADB_CORE_V2_MAINNET } from './constants.js';
import { ZERO_ADDRESS, type Bounty, type CoreVersion, type PostParams } from './types.js';
import type { BountyV2, PostParamsV2 } from './typesV2.js';

export const BASE_MAINNET_CHAIN_ID = 8453;

export interface DualClientConfig {
  publicClient: PublicClient<Transport, Chain | undefined>;
  walletClient?: WalletClient<Transport, Chain | undefined, Account | undefined>;
  /** Chain the cores live on. Decides the mainnet v2 default (MADB_CORE_V2_MAINNET). */
  chainId: number;
  v1: { core: Address; usdc: Address };
  /**
   * v2 core for this chain. Omit (or core '' / 0x0) for "no v2 here". On Base mainnet an omitted core falls
   * back to MADB_CORE_V2_MAINNET, which is '' until v2 is deployed there, so posting stays on v1.
   */
  v2?: { core?: Address | ''; usdc: Address; router: Address };
}

export type AnyBounty = (Bounty & { coreVersion: 'v1' }) | BountyV2;

/** The v2 core address to use for `chainId`, or undefined when none is configured (never the zero address). */
export function resolveV2Core(chainId: number, configured?: Address | ''): Address | undefined {
  const c = configured || (chainId === BASE_MAINNET_CHAIN_ID ? MADB_CORE_V2_MAINNET : '');
  if (!c || c.toLowerCase() === ZERO_ADDRESS) return undefined;
  return getAddress(c);
}

export function createDualClient(cfg: DualClientConfig) {
  const { publicClient, walletClient } = cfg;
  const v1: MADBountyClient = createClient({ publicClient, walletClient, core: cfg.v1.core, usdc: cfg.v1.usdc });
  const v2Core = cfg.v2 ? resolveV2Core(cfg.chainId, cfg.v2.core) : undefined;
  const v2: MADBountyClientV2 | undefined = v2Core && cfg.v2
    ? createClientV2({ publicClient, walletClient, core: v2Core, usdc: cfg.v2.usdc, router: cfg.v2.router })
    : undefined;
  /** Posting default: v2 only when a v2 core is configured for this chain, else v1. */
  const defaultVersion: CoreVersion = v2 ? 'v2' : 'v1';

  const tagV1 = (b: Bounty): Bounty & { coreVersion: 'v1' } => ({ ...b, coreVersion: 'v1' });

  function requireV2(): MADBountyClientV2 {
    if (!v2) throw new Error(`no v2 core configured for chain ${cfg.chainId}`);
    return v2;
  }

  async function getBounty(id: bigint | number, version: CoreVersion = 'v1'): Promise<AnyBounty> {
    return version === 'v2' ? requireV2().getBounty(id) : tagV1(await v1.getBounty(id));
  }

  async function listCore(version: CoreVersion): Promise<AnyBounty[]> {
    if (version === 'v2') {
      const c = requireV2();
      const n = await c.nextId();
      const ids: bigint[] = [];
      for (let i = 1n; i < n; i++) ids.push(i);
      return c.getBounties(ids);
    }
    const n = await v1.nextId();
    const ids: bigint[] = [];
    for (let i = 1n; i < n; i++) ids.push(i);
    return (await v1.getBounties(ids)).map(tagV1);
  }

  /** Every bounty on every configured core (v1 first, then v2), each tagged with its coreVersion. */
  async function listBounties(opts: { versions?: CoreVersion[] } = {}): Promise<AnyBounty[]> {
    const versions = opts.versions ?? (v2 ? ['v1', 'v2'] : ['v1']);
    const out: AnyBounty[] = [];
    for (const v of versions) out.push(...(await listCore(v)));
    return out;
  }

  /**
   * Post on the default core (v2 when configured for this chain, else v1) or the one named in opts.version.
   * v2-only fields (asset/funder/referrer) on a v1 post are refused rather than dropped.
   */
  async function post(p: PostParams | PostParamsV2, opts: { specText?: string; version?: CoreVersion } = {}) {
    const version = opts.version ?? defaultVersion;
    if (version === 'v2') {
      const r = await requireV2().post(p as PostParamsV2, { specText: opts.specText });
      return { ...r, coreVersion: 'v2' as const, core: requireV2().core };
    }
    const q = p as PostParamsV2 & PostParams;
    if ((q.asset && q.asset !== 'USDC') || (q.funder && q.funder !== ZERO_ADDRESS) || (q.referrer && q.referrer !== ZERO_ADDRESS)) {
      throw new Error('asset MAD, funder and referrer need a v2 core; none is configured for this chain');
    }
    const { asset: _a, funder: _f, referrer: _r, ...v1p } = q;
    const r = await v1.post(v1p as PostParams, { specText: opts.specText });
    return { ...r, coreVersion: 'v1' as const, core: v1.core };
  }

  return { v1, v2, defaultVersion, v2Core, getBounty, listBounties, post };
}

export type MADBountyDualClient = ReturnType<typeof createDualClient>;
