// Dual-core client: coreVersion on every result, and v2-default posting only when a v2 core is configured.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import type { Address } from 'viem';
import {
  createDualClient, resolveV2Core, MADB_CORE_V2_MAINNET, ZERO_ADDRESS, hashSpec, decodeBounty, decodeBountyV2,
} from '../src/index.js';
import { startChainV2, KEYS, type ChainV2 } from './anvilV2.js';

const V1 = '0x1111111111111111111111111111111111111111' as Address;
const V2 = '0x2222222222222222222222222222222222222222' as Address;
const USDC = '0x3333333333333333333333333333333333333333' as Address;
const ROUTER = '0x4444444444444444444444444444444444444444' as Address;
const AG = '0x00000000000000000000000000000000000000aa' as Address;

const v1Tuple = (state: number) => [AG, AG, ZERO_ADDRESS, ZERO_ADDRESS, AG, 5_000_000n, 500_000n, 3600, 43200, 9n, 0n, false, 0, state, `0x${'00'.repeat(32)}`];
const v2Struct = (state: number, asset: number) => ({
  agent: AG, reward: 10_000_000n, verifier: AG, deposit: 1_000_000n, claimAuthorizer: ZERO_ADDRESS, openUntil: 9n,
  workWindow: 3600, worker: ZERO_ADDRESS, reviewWindow: 43200, deadline: 0n, vault: AG, submittedAt: 0n, round: 0,
  state, asset, extended: false, funder: AG, hardDeadline: 0n, everSubmitted: false, resolvedBy: 0, reversed: false,
  referrer: ZERO_ADDRESS, feePaid: 0n, evidenceHash: `0x${'00'.repeat(32)}`, parentId: 0n, feeBps: 500, reopenExtended: false,
});

/** Mock publicClient serving two cores: v1 has bounties 1-2, v2 has bounties 1-3 (bounty ids overlap on purpose). */
function mockClient() {
  const reads: string[] = [];
  const publicClient = {
    async readContract({ address, functionName, args }: { address: Address; functionName: string; args?: readonly unknown[] }) {
      const core = address.toLowerCase() === V1.toLowerCase() ? 'v1' : address.toLowerCase() === V2.toLowerCase() ? 'v2' : '?';
      reads.push(`${core}.${functionName}`);
      const id = Number(args?.[0] ?? 0);
      if (core === 'v1') {
        if (functionName === 'nextId') return 3n;
        if (functionName === 'bounties') return v1Tuple(id === 1 ? 1 : 7); // Open, Refunded
        if (functionName === 'feeBpsOf') return 500n;
      }
      if (core === 'v2') {
        if (functionName === 'nextId') return 4n;
        if (functionName === 'getBounty') return v2Struct(id === 3 ? 7 : 1, id === 2 ? 1 : 0); // #2 MAD, #3 Cancelled
      }
      throw new Error(`unexpected read ${core}.${functionName}`);
    },
  };
  return { publicClient: publicClient as never, reads };
}

describe('coreVersion on decoded bounties', () => {
  it('decodeBounty tags v1, decodeBountyV2 tags v2', () => {
    expect(decodeBounty(1n, v1Tuple(1), 500n).coreVersion).toBe('v1');
    expect(decodeBountyV2(1n, v2Struct(1, 0)).coreVersion).toBe('v2');
  });
});

describe('dual-core listing (mocked cores)', () => {
  it('lists both cores and tags each result with the core it came from', async () => {
    const { publicClient, reads } = mockClient();
    const c = createDualClient({ publicClient, chainId: 84532, v1: { core: V1, usdc: USDC }, v2: { core: V2, usdc: USDC, router: ROUTER } });
    const all = await c.listBounties();
    expect(all.map((b) => `${b.coreVersion}#${b.id}`)).toEqual(['v1#1', 'v1#2', 'v2#1', 'v2#2', 'v2#3']);
    // per-version state names: v1 code 7 = Refunded, v2 code 7 = Cancelled
    expect(all.map((b) => b.state)).toEqual(['Open', 'Refunded', 'Open', 'Open', 'Cancelled']);
    const v2b = all.filter((b) => b.coreVersion === 'v2');
    expect(v2b.map((b) => (b as { asset: string }).asset)).toEqual(['USDC', 'MAD', 'USDC']);
    expect(reads.filter((r) => r.startsWith('v2.')).length).toBeGreaterThan(0);
    expect(reads.some((r) => r.startsWith('?'))).toBe(false);
  });

  it('getBounty reads the requested core and tags it', async () => {
    const { publicClient } = mockClient();
    const c = createDualClient({ publicClient, chainId: 84532, v1: { core: V1, usdc: USDC }, v2: { core: V2, usdc: USDC, router: ROUTER } });
    expect((await c.getBounty(2n)).coreVersion).toBe('v1');
    expect((await c.getBounty(2n, 'v1')).state).toBe('Refunded');
    const b = await c.getBounty(2n, 'v2');
    expect(b.coreVersion).toBe('v2');
    expect((b as { asset: string }).asset).toBe('MAD');
  });

  it('without a v2 core lists v1 only and refuses v2 reads', async () => {
    const { publicClient, reads } = mockClient();
    const c = createDualClient({ publicClient, chainId: 84532, v1: { core: V1, usdc: USDC } });
    const all = await c.listBounties();
    expect(all.every((b) => b.coreVersion === 'v1')).toBe(true);
    expect(reads.some((r) => r.startsWith('v2.'))).toBe(false);
    await expect(c.getBounty(1n, 'v2')).rejects.toThrow(/no v2 core configured/);
  });
});

describe('v2 posting default', () => {
  it('uses the deployed Base v2 core', () => {
    expect(MADB_CORE_V2_MAINNET).toBe('0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b');
  });

  it('mainnet defaults to v2 unless explicitly disabled', () => {
    const { publicClient } = mockClient();
    expect(resolveV2Core(8453)).toBe(MADB_CORE_V2_MAINNET);
    expect(resolveV2Core(8453, '')).toBe(MADB_CORE_V2_MAINNET);
    expect(resolveV2Core(8453, ZERO_ADDRESS)).toBeUndefined();
    const c = createDualClient({ publicClient, chainId: 8453, v1: { core: V1, usdc: USDC }, v2: { core: ZERO_ADDRESS, usdc: USDC, router: ROUTER } });
    expect(c.v2).toBeUndefined();
    expect(c.v2Core).toBeUndefined();
    expect(c.defaultVersion).toBe('v1');
  });

  it('a configured v2 core makes v2 the default', () => {
    const { publicClient } = mockClient();
    expect(resolveV2Core(8453, V2)).toBe(V2);
    const c = createDualClient({ publicClient, chainId: 8453, v1: { core: V1, usdc: USDC }, v2: { core: V2, usdc: USDC, router: ROUTER } });
    expect(c.defaultVersion).toBe('v2');
    expect(c.v2Core).toBe(V2);
  });

  it('v1 fallback refuses v2-only fields instead of dropping them', async () => {
    const { publicClient } = mockClient();
    const c = createDualClient({ publicClient, chainId: 8453, v1: { core: V1, usdc: USDC } });
    await expect(c.post({ verifier: AG, reward: 1n, workWindow: 3600, reviewWindow: 43200, openUntil: 9n,
      specHash: hashSpec({ a: 1 }), asset: 'MAD' })).rejects.toThrow(/need a v2 core/);
  });
});

describe('v2-default post path (anvil)', () => {
  let chain: ChainV2;
  beforeAll(async () => {
    chain = await startChainV2();
    await chain.mint(privateKeyToAccount(KEYS.agent).address, 1_000_000_000n);
  });
  afterAll(async () => { await chain?.stop(); });

  it('posts to the configured v2 core by default and reads it back as coreVersion v2', async () => {
    const c = createDualClient({
      publicClient: chain.publicClient as never, walletClient: chain.wallet(KEYS.agent) as never, chainId: chain.chainId,
      // v1 core is never touched on this path: a dummy address proves posting did not route to v1
      v1: { core: V1, usdc: chain.usdc }, v2: { core: chain.core, usdc: chain.usdc, router: chain.router },
    });
    expect(c.defaultVersion).toBe('v2');
    const now = (await chain.publicClient.getBlock()).timestamp;
    const r = await c.post({ verifier: privateKeyToAccount(KEYS.verifier).address, reward: 10_000_000n, workWindow: 3600,
      reviewWindow: 43200, openUntil: now + 86400n, specHash: hashSpec({ task: 'dual default' }) });
    expect(r.coreVersion).toBe('v2');
    expect(r.core.toLowerCase()).toBe(chain.core.toLowerCase());
    const b = await c.getBounty(r.id, 'v2');
    expect(b).toMatchObject({ coreVersion: 'v2', state: 'Open', asset: 'USDC', reward: 10_000_000n });
    const listed = await c.listBounties({ versions: ['v2'] });
    expect(listed.some((x) => x.id === r.id && x.coreVersion === 'v2')).toBe(true);
  });
});
