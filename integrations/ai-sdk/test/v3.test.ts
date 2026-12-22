/**
 * v3 tools — pure wiring + option pinning. No RPC: the anvil suite (v3-anvil.test.ts) exercises the
 * same tools against the real MADBountyCoreV3 bytecode and proves the plans execute.
 */
import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import { madBountyTools, requireCreateClientV3, type MadBountyV3Options } from '../src/index.js';
import { DEPLOYMENTS_V3 } from '@mad-bounty/sdk';
import { toActionV3, v3PlanInputSchema } from '../src/v3/tools.js';

const CORE = '0x00000000000000000000000000000000000c0e03' as Address;
const TOKEN = '0x00000000000000000000000000000000000000c1' as Address;
const SENDER = '0x00000000000000000000000000000000000000a9' as Address;
const OTHER = '0x00000000000000000000000000000000000000bb' as Address;
const RUNTIME = ('0x' + 'ab'.repeat(32)) as Hex;
const ctx = { toolCallId: 'v3', messages: [] } as never;

/** A public client that must never be reached by the tests that assert early refusal. */
const noRpc = new Proxy({}, { get: () => () => { throw new Error('RPC must not be called'); } }) as never;

const pins: MadBountyV3Options = {
  chainId: 31337, core: CORE, token: TOKEN, runtimeCodeHash: RUNTIME, sender: SENDER, publicClient: noRpc,
};

describe('v3 tools: opt-in host pins', () => {
  it('legacy default is unchanged: no v3 tools unless the caller passes v3', () => {
    const a = Object.keys(madBountyTools()).sort();
    const b = Object.keys(madBountyTools({ readOnly: true })).sort();
    expect(a.filter((k) => /V3$/.test(k))).toEqual([]);
    // the v1 surface is still the whole default
    expect(b).toEqual(['checkBountySafety', 'getBounty', 'getEvidence', 'getSpec', 'listOpenBounties']);
    expect(a).toEqual([...b, 'prepareApproveUsdc', 'prepareClaim', 'preparePostBounty', 'prepareSubmit'].sort());
  });

  it('v3 adds list, terms, replay, credit and the unsigned plan tool only when pinned', () => {
    const t = Object.keys(madBountyTools({ v3: pins })).sort();
    expect(t).toEqual(expect.arrayContaining(['listBountiesV3', 'getTermsV3', 'replayV3', 'getCreditV3', 'preparePlanV3']));
    const r = Object.keys(madBountyTools({ v3: pins, readOnly: true })).sort();
    expect(r).toEqual(expect.arrayContaining(['listBountiesV3', 'getTermsV3', 'replayV3', 'getCreditV3']));
    expect(r).not.toContain('preparePlanV3');
  });

  it('every host pin is required and explicit; nothing is defaulted', () => {
    const drop = (k: keyof MadBountyV3Options) => {
      const o = { ...pins } as Record<string, unknown>;
      delete o[k];
      return o as unknown as MadBountyV3Options;
    };
    for (const k of ['chainId', 'core', 'token', 'runtimeCodeHash', 'sender'] as const) {
      expect(() => madBountyTools({ v3: drop(k) })).toThrow(/MAD Bounty v3: options\.v3\./);
    }
    expect(() => madBountyTools({ v3: { ...pins, publicClient: undefined } })).toThrow(/publicClient or options\.v3\.rpcUrl/);
    expect(() => madBountyTools({ v3: { ...pins, runtimeCodeHash: '0x1234' as Hex } })).toThrow(/options\.v3\.runtimeCodeHash/);
  });

  it('DEPLOYMENTS_V3 carries the verified Base and Sepolia pins that spread into options.v3', () => {
    for (const chainId of [8453, 84532]) {
      const d = DEPLOYMENTS_V3[chainId]!;
      expect(d.chainId).toBe(chainId);
      expect(d.core).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(d.token).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(d.feeRecipient).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(d.runtimeCodeHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
      expect(typeof d.fromBlock).toBe('bigint');
      const t = madBountyTools({ v3: { ...d, sender: SENDER, publicClient: noRpc } });
      expect(Object.keys(t)).toEqual(expect.arrayContaining(['listBountiesV3', 'preparePlanV3']));
    }
    expect((DEPLOYMENTS_V3 as Record<number, unknown>)[31337]).toBeUndefined();
  });

  it('copy says candidateBody is not sent in claim calldata and is only public on submit', async () => {
    const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../src/v3/tools.ts', import.meta.url), 'utf8'));
    expect(src).toMatch(/NOT sent in the claim calldata/);
    expect(src).toMatch(/only on a later submit/);
    expect(src).not.toMatch(/Public calldata forever/);
    expect(src).not.toMatch(/PREVIEW, LOCAL ONLY/);
  });

  it('a released SDK without createClientV3 fails only the opt-in v3 path', () => {
    expect(() => requireCreateClientV3({})).toThrow(/does not export createClientV3/);
    expect(() => requireCreateClientV3({ createClientV3: 'nope' })).toThrow(/does not export createClientV3/);
    // building legacy tools never touches the v3 module function
    expect(Object.keys(madBountyTools()).length).toBeGreaterThan(0);
  });

  it('the plan tool refuses without acknowledgePublic: true, before any RPC', async () => {
    const tools = madBountyTools({ v3: pins });
    const plan = tools.preparePlanV3 as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> };
    await expect(plan.execute({ action: 'cancel', id: '1', acknowledgePublic: false }, ctx)).rejects.toThrow(/public acknowledgement/);
    await expect(plan.execute({ action: 'cancel', id: '1' }, ctx)).rejects.toThrow(/public acknowledgement/);
  });

  it('plan inputs cannot override the host sender, chain, core or runtime pin', async () => {
    // The stub RPC reports a different chain id, so the pinned check must fire no matter what the
    // tool input claims. Unknown fields (from/sender/core/chainId) are not part of the schema.
    const rpc = {
      getChainId: async () => 1,
      getBlock: async () => ({ number: 1n, timestamp: 1n }),
      getCode: async () => '0x' as Hex,
      readContract: async () => { throw new Error('unexpected read'); },
      getLogs: async () => [],
      getBlockNumber: async () => 1n,
    } as never;
    const tools = madBountyTools({ v3: { ...pins, publicClient: rpc } });
    const plan = tools.preparePlanV3 as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> };
    await expect(plan.execute({
      action: 'cancel', id: '1', acknowledgePublic: true,
      from: OTHER, sender: OTHER, core: OTHER, chainId: 1, runtimeCodeHash: ('0x' + 'cd'.repeat(32)),
    }, ctx)).rejects.toThrow(/chain mismatch/);
  });

  it('rejects stray judge / ruleCommitment outside their mode', async () => {
    const tools = madBountyTools({ v3: pins });
    const plan = tools.preparePlanV3 as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> };
    const params = {
      reward: '100', tip: '5', workWindow: 86400, reviewWindow: 86400, openUntil: '2000000000',
      spec: '0x6869', mode: 'MAD', judge: OTHER,
    };
    await expect(plan.execute({ action: 'post', params, acknowledgePublic: true }, ctx))
      .rejects.toThrow(/judge is only allowed/);
  });
});


describe('v3 VerifiedRule claim candidateBody', () => {
  const termsHash = ('0x' + '11'.repeat(32)) as Hex;
  const claim = { action: 'claim' as const, id: '7', termsHash, acknowledgePublic: true as const };
  const bytes = (n: number) => ('0x' + '61'.repeat(n)) as Hex;

  it('accepts an optional hex candidateBody of exactly 1..2048 bytes', () => {
    for (const n of [1, 2, 2048]) {
      const r = v3PlanInputSchema.safeParse({ ...claim, candidateBody: bytes(n) });
      expect(r.success, `bytes=${n}`).toBe(true);
      if (r.success && r.data.action === 'claim') expect(r.data.candidateBody).toBe(bytes(n));
    }
    expect(v3PlanInputSchema.safeParse(claim).success).toBe(true);
  });

  it('rejects empty, oversized, odd-length, non-hex and non-string candidateBody', () => {
    const bad: unknown[] = ['0x', bytes(2049), '0x616', '0xzz', 'hello', 12, null, '0X6162',
      '6162', '0x' + '61'.repeat(2048) + '\n'];
    for (const candidateBody of bad) {
      expect(v3PlanInputSchema.safeParse({ ...claim, candidateBody }).success, String(candidateBody).slice(0, 20)).toBe(false);
    }
  });

  it('candidateBody is only allowed on claim (not acceptJudge or other actions)', () => {
    expect(v3PlanInputSchema.safeParse({ ...claim, action: 'acceptJudge', candidateBody: '0x6162' }).success).toBe(false);
    expect(v3PlanInputSchema.safeParse({ action: 'cancel', id: '7', acknowledgePublic: true, candidateBody: '0x6162' }).success).toBe(false);
  });

  it('the planner forwards candidateBody to the SDK only when supplied and never invents one', () => {
    const withBody = toActionV3({ ...claim, candidateBody: bytes(2048) });
    expect(withBody).toEqual({ action: 'claim', id: 7n, termsHash, candidateBody: bytes(2048) });
    const without = toActionV3(claim);
    expect(without).toEqual({ action: 'claim', id: 7n, termsHash });
    expect('candidateBody' in without).toBe(false);
  });
});
