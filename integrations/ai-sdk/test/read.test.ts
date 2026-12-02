import { describe, expect, it, vi } from 'vitest';
import { createReadTools } from '../src/read.js';
import type { MADBountyClient } from '@mad-bounty/sdk';

/**
 * A fake client: no RPC. Tests the tool wiring, filtering and result shaping,
 * which is where an agent-facing regression would actually hurt.
 */
function fakeClient(over: Partial<Record<string, unknown>> = {}): MADBountyClient {
  const bounties = [
    {
      id: 101n,
      poster: '0x00000000000000000000000000000000000000aa',
      verifier: '0x00000000000000000000000000000000000000bb',
      claimAuthorizer: '0x0000000000000000000000000000000000000000',
      worker: '0x0000000000000000000000000000000000000000',
      vault: '0x00000000000000000000000000000000000000cc',
      reward: 5_000_000n,
      deposit: 1_000_000n,
      workWindow: 86400n,
      reviewWindow: 43200n,
      openUntil: 1_900_000_000n,
      rejectMode: 'Burn',
      state: 'Open',
      evidenceHash: '0x' + '00'.repeat(32),
      extended: false,
      specHash: '0x' + '11'.repeat(32),
      encKey: '0x',
    },
    {
      id: 102n,
      poster: '0x00000000000000000000000000000000000000aa',
      verifier: '0x00000000000000000000000000000000000000bb',
      claimAuthorizer: '0x0000000000000000000000000000000000000000',
      worker: '0x0000000000000000000000000000000000000000',
      vault: '0x00000000000000000000000000000000000000cc',
      reward: 50_000_000n,
      deposit: 1_000_000n,
      workWindow: 86400n,
      reviewWindow: 43200n,
      openUntil: 1_900_000_000n,
      rejectMode: 'Burn',
      state: 'Open',
      evidenceHash: '0x' + '00'.repeat(32),
      extended: false,
      specHash: '0x' + '22'.repeat(32),
      encKey: '0x',
    },
  ];

  const client = {
    listOpenBounties: vi.fn(async () => bounties),
    getBounty: vi.fn(async (id: bigint) => {
      const b = bounties.find((x) => x.id === id);
      if (!b) throw new Error('no such bounty');
      return b;
    }),
    getSpec: vi.fn(async (id: bigint) => ({
      id,
      specHash: '0x' + '11'.repeat(32),
      status: 'verified' as const,
      specText: JSON.stringify({
        title: `Task ${id}`,
        instructions: 'Do the thing.',
        acceptanceCriteria: ['c1. it runs', 'c2. tests pass'],
      }),
      bytes: 90,
      markers: 1,
      matchesOnchain: true,
    })),
    getEvidence: vi.fn(async (id: bigint) => ({
      id,
      evidenceHash: '0x' + '33'.repeat(32),
      status: 'verified' as const,
      manifest: 'delivered at https://example.com/pr/1',
      bytes: 40,
      markers: 1,
      matchesOnchain: true,
    })),
    safety: {
      checkBountyForWorker: vi.fn(async (id: bigint) => ({
        id,
        verdict: 'SAFE',
        findings: [],
      })),
    },
    ...over,
  } as unknown as MADBountyClient;

  return client;
}

describe('read tools', () => {
  it('lists open bounties with bigints stringified for model transport', async () => {
    const tools = createReadTools({ client: fakeClient() });
    const res = (await tools.listOpenBounties.execute!(
      { limit: 10, includeSpecs: true },
      { toolCallId: 't1', messages: [] } as never,
    )) as { count: number; bounties: Record<string, unknown>[] };

    expect(res.count).toBe(2);
    expect(res.bounties[0]!.id).toBe('101');
    expect(res.bounties[0]!.rewardRaw).toBe('5000000');
    expect(res.bounties[0]!.rewardUsdc).toBe('5');
    // Titles are read from the verified spec, not invented.
    expect(res.bounties[0]!.title).toBe('Task 101');
    expect(res.bounties[0]!.specStatus).toBe('verified');
    // The whole payload must survive JSON (no bigint leaks to the model layer).
    expect(() => JSON.stringify(res)).not.toThrow();
  });

  it('filters by minimum reward', async () => {
    const tools = createReadTools({ client: fakeClient() });
    const res = (await tools.listOpenBounties.execute!(
      { minRewardUsdc: 10, limit: 10, includeSpecs: true },
      { toolCallId: 't2', messages: [] } as never,
    )) as { count: number; bounties: Record<string, unknown>[] };
    expect(res.count).toBe(1);
    expect(res.bounties[0]!.id).toBe('102');
  });

  it('filters by maximum deposit', async () => {
    const tools = createReadTools({ client: fakeClient() });
    const res = (await tools.listOpenBounties.execute!(
      { maxDepositUsdc: 0.5, limit: 10, includeSpecs: false },
      { toolCallId: 't3', messages: [] } as never,
    )) as { count: number };
    expect(res.count).toBe(0);
  });

  it('reads a spec and splits it into title, instructions and criteria', async () => {
    const tools = createReadTools({ client: fakeClient() });
    const res = (await tools.getSpec.execute!(
      { id: '101' },
      { toolCallId: 't4', messages: [] } as never,
    )) as Record<string, unknown>;
    expect(res.status).toBe('verified');
    expect(res.title).toBe('Task 101');
    expect(res.instructions).toBe('Do the thing.');
    expect(res.acceptanceCriteria).toEqual(['c1. it runs', 'c2. tests pass']);
    // The raw text is preserved so a caller can re-hash it.
    expect(typeof res.specText).toBe('string');
  });

  it('treats a plain-text spec as title + instructions', async () => {
    const client = fakeClient({
      getSpec: vi.fn(async (id: bigint) => ({
        id,
        specHash: '0x' + '11'.repeat(32),
        status: 'verified' as const,
        specText: 'Build a thing\n\nDetails here.',
        bytes: 27,
        markers: 1,
        matchesOnchain: true,
      })),
    });
    const tools = createReadTools({ client });
    const res = (await tools.getSpec.execute!(
      { id: 101 },
      { toolCallId: 't5', messages: [] } as never,
    )) as Record<string, unknown>;
    expect(res.title).toBe('Build a thing');
    expect(res.instructions).toBe('Build a thing\n\nDetails here.');
    expect(res.acceptanceCriteria).toBeNull();
  });

  it('surfaces an unreadable spec honestly instead of guessing the task', async () => {
    const client = fakeClient({
      getSpec: vi.fn(async (id: bigint) => ({
        id,
        specHash: '0x' + '44'.repeat(32),
        status: 'absent' as const,
        specText: null,
        bytes: 0,
        markers: 0,
        matchesOnchain: false,
        reason: 'the Posted transaction body is unavailable from this RPC',
      })),
    });
    const tools = createReadTools({ client });
    const res = (await tools.getSpec.execute!(
      { id: 101 },
      { toolCallId: 't6', messages: [] } as never,
    )) as Record<string, unknown>;
    expect(res.status).toBe('absent');
    expect(res.title).toBeNull();
    expect(res.specText).toBeNull();
    expect(String(res.reason)).toMatch(/unavailable/);
  });

  it('reads an evidence manifest', async () => {
    const tools = createReadTools({ client: fakeClient() });
    const res = (await tools.getEvidence.execute!(
      { id: 101 },
      { toolCallId: 't7', messages: [] } as never,
    )) as Record<string, unknown>;
    expect(res.status).toBe('verified');
    expect(res.text).toContain('example.com/pr/1');
  });

  it('runs the pre-claim safety check', async () => {
    const client = fakeClient();
    const tools = createReadTools({ client });
    const res = (await tools.checkBountySafety.execute!(
      { id: 101 },
      { toolCallId: 't8', messages: [] } as never,
    )) as Record<string, unknown>;
    expect(res.verdict).toBe('SAFE');
    expect(client.safety.checkBountyForWorker).toHaveBeenCalledOnce();
  });
});
