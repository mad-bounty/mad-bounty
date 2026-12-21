/**
 * v2 tools — pure encoding + tool wiring, no RPC (stubbed publicClient).
 * The anvil suite (v2-anvil.test.ts) proves the same calldata against the real v2 core bytecode.
 */
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, keccak256, toBytes, type Address, type Hex } from 'viem';
import { hashSpecExact, readSpecStatus, readEvidenceStatus } from '@mad-bounty/sdk';
import {
  createV2Tools,
  madBountyCoreV2Abi,
  minDepositV2,
  buildParamsV2,
  paramsHashV2,
  batchHashV2,
  ASSET,
} from '../src/v2/index.js';
import { madBountyTools } from '../src/index.js';

const CORE = '0x00000000000000000000000000000000000c0e02' as Address;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' as Address;
const MAD = '0x00000000000000000000000000000000000000ad' as Address;
const VERIFIER = '0x00000000000000000000000000000000000000bb' as Address;
const FUNDER = '0x00000000000000000000000000000000000000f0' as Address;
const POSTER = '0x00000000000000000000000000000000000000a9' as Address;
const REFERRER = '0x00000000000000000000000000000000000000e5' as Address;
const WORKER = '0x00000000000000000000000000000000000000c7' as Address;
const ctx = { toolCallId: 'v2', messages: [] } as never;
const NOW = 1_800_000_000;

/** Bounty struct as the v2 getBounty(id) returns it (viem decodes the tuple to an object). */
function v2Bounty(over: Record<string, unknown> = {}) {
  return {
    agent: POSTER, reward: 5_000_000n, verifier: VERIFIER, deposit: 500_000n,
    claimAuthorizer: '0x0000000000000000000000000000000000000000', openUntil: BigInt(NOW + 86400 * 30),
    workWindow: 86400, worker: WORKER, reviewWindow: 43200, deadline: BigInt(NOW + 3600),
    vault: '0x00000000000000000000000000000000000000cc', submittedAt: BigInt(NOW - 600), round: 0,
    state: 3, asset: 0, extended: false, funder: FUNDER, hardDeadline: BigInt(NOW + 86400 * 10),
    everSubmitted: true, resolvedBy: 0, reversed: false, referrer: REFERRER, feePaid: 0n,
    evidenceHash: ('0x' + '33'.repeat(32)) as Hex, parentId: 0n, feeBps: 500, reopenExtended: false,
    ...over,
  };
}

function stubPublicClient(reads: Record<string, (args?: readonly unknown[]) => unknown> = {}) {
  const base: Record<string, (args?: readonly unknown[]) => unknown> = {
    getBounty: () => v2Bounty(),
    fundNonce: () => 7n,
    mad: () => '0x0000000000000000000000000000000000000000',
    usdc: () => USDC,
    getParent: () => ({
      funder: FUNDER, asset: 0, count: 2, paidCount: 1, totalReward: 3_000_000n, paidReward: 1_000_000n,
      specHash: ('0x' + '44'.repeat(32)) as Hex, referrer: REFERRER, firstId: 10n,
    }),
    childrenOf: () => [10n, 11n],
    VERSION: () => '2.0.0',
    unbookedFee: () => 0n,
    ...reads,
  };
  return {
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      const f = base[functionName];
      if (!f) throw new Error(`unstubbed read ${functionName}`);
      return f(args);
    },
    getBlock: async () => ({ timestamp: BigInt(NOW) }),
    getChainId: async () => 84532,
    // verifier probe (AUD-2): VERIFIER is an EOA unless a test overrides `verifierCode`
    getCode: async () => (reads.verifierCode ? (reads.verifierCode() as Hex) : '0x'),
  } as never;
}

const tools = (reads?: Record<string, (args?: readonly unknown[]) => unknown>) =>
  createV2Tools({ v2: { core: CORE, usdc: USDC, chainId: 84532, publicClient: stubPublicClient(reads) } });

describe('v2 pure encoding', () => {
  it('minDepositV2 is ceil(10%) with no $1 floor (C3)', () => {
    expect(minDepositV2(1_000_000n)).toBe(100_000n); // $1 -> $0.10
    expect(minDepositV2(1_000_001n)).toBe(100_001n); // ceil
    expect(minDepositV2(5_000_000n)).toBe(500_000n);
  });

  it('paramsHashV2 zeroes the funder (FundPost binds params, funder is in the typed struct)', () => {
    const p = buildParamsV2({ verifier: VERIFIER, reward: 2_000_000n, specHash: hashSpecExact('x'), funder: FUNDER, openUntil: 1n });
    const q = { ...p, funder: '0x0000000000000000000000000000000000000000' as Address };
    expect(paramsHashV2(p)).toBe(paramsHashV2(q));
    expect(paramsHashV2(p)).not.toBe(paramsHashV2({ ...p, reward: 3_000_000n }));
    const bh = batchHashV2(hashSpecExact('parent'), [p, q]);
    expect(bh).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('asset enum matches the core (USDC=0, MAD=1)', () => {
    expect(ASSET.USDC).toBe(0);
    expect(ASSET.MAD).toBe(1);
  });
});

describe('preparePostBountyV2', () => {
  it('USDC post: 10% default deposit, referrer + asset in Params, spec tail verified, approval from poster', async () => {
    const specText = '{"title":"v2 job"}';
    const res = (await tools().preparePostBountyV2.execute!(
      { reward: 1, verifier: VERIFIER, referrer: REFERRER, specText, asset: 'USDC', workWindowHours: 24, reviewWindowHours: 24, openUntilDays: 30 } as never,
      ctx,
    )) as Record<string, any>;
    expect(res.coreVersion).toBe('2');
    expect(res.tx.to).toBe(CORE);
    expect(res.tx.chainId).toBe(84532);
    const d = decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data as Hex });
    expect(d.functionName).toBe('post');
    const p = (d.args as any)[0];
    expect(p.reward).toBe(1_000_000n);
    expect(p.deposit).toBe(100_000n); // 10%, no $1 floor
    expect(p.asset).toBe(0);
    expect(p.referrer.toLowerCase()).toBe(REFERRER);
    expect(p.funder).toBe('0x0000000000000000000000000000000000000000');
    expect(p.parentId).toBe(0n);
    expect(readSpecStatus(res.tx.data, hashSpecExact(specText)).status).toBe('verified');
    expect(res.requiresApproval.token).toBe(USDC);
    expect(res.requiresApproval.amountRaw).toBe('1000000'); // funder escrows R only; D comes from the worker
  });

  it('rejects a deposit below 10% before any gas is spent', async () => {
    await expect(
      tools().preparePostBountyV2.execute!(
        { reward: 10, deposit: 0.5, verifier: VERIFIER, specText: 's', asset: 'USDC' } as never, ctx),
    ).rejects.toThrow(/deposit/i);
  });

  it('rejects out-of-range windows and rewards (core bounds)', async () => {
    await expect(tools().preparePostBountyV2.execute!(
      { reward: 1001, verifier: VERIFIER, specText: 's', asset: 'USDC' } as never, ctx)).rejects.toThrow(/reward/i);
    await expect(tools().preparePostBountyV2.execute!(
      { reward: 5, verifier: VERIFIER, specText: 's', asset: 'USDC', reviewWindowHours: 6 } as never, ctx)).rejects.toThrow(/review/i);
  });

  it('MAD asset is refused while the core has no MAD token set', async () => {
    await expect(tools().preparePostBountyV2.execute!(
      { reward: 1000, verifier: VERIFIER, specText: 's', asset: 'MAD' } as never, ctx)).rejects.toThrow(/MAD/);
  });

  it('MAD asset: 18 decimals, approval targets the MAD token, referrer forbidden', async () => {
    const t = tools({ mad: () => MAD });
    const res = (await t.preparePostBountyV2.execute!(
      { reward: 600, verifier: VERIFIER, specText: 's', asset: 'MAD' } as never, ctx)) as Record<string, any>;
    const p = (decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data }).args as any)[0];
    expect(p.asset).toBe(1);
    expect(p.reward).toBe(600n * 10n ** 18n);
    expect(p.deposit).toBe(60n * 10n ** 18n);
    expect(res.requiresApproval.token).toBe(MAD);
    await expect(t.preparePostBountyV2.execute!(
      { reward: 600, verifier: VERIFIER, specText: 's', asset: 'MAD', referrer: REFERRER } as never, ctx)).rejects.toThrow(/referrer/i);
  });

  it('separate funder without a signature returns FundPost typed data, no tx', async () => {
    const res = (await tools().preparePostBountyV2.execute!(
      { reward: 3, verifier: VERIFIER, specText: 's', asset: 'USDC', funder: FUNDER, poster: POSTER, funderDeadline: NOW + 3600 } as never,
      ctx)) as Record<string, any>;
    expect(res.tx).toBeNull();
    expect(res.needsFunderSignature).toBe(true);
    expect(res.typedData.primaryType).toBe('FundPost');
    expect(res.typedData.domain).toEqual({ name: 'MADBounty', version: '2', chainId: 84532, verifyingContract: CORE });
    expect(res.typedData.message.funder).toBe(FUNDER);
    expect(res.typedData.message.poster).toBe(POSTER);
    expect(res.typedData.message.nonce).toBe('7');
    expect(res.requiresApproval.owner).toBe(FUNDER);
  });

  it('separate funder with a signature encodes postFor', async () => {
    const sig = ('0x' + '11'.repeat(65)) as Hex;
    const res = (await tools().preparePostBountyV2.execute!(
      { reward: 3, verifier: VERIFIER, specText: 's', asset: 'USDC', funder: FUNDER, poster: POSTER, funderDeadline: NOW + 3600, funderSignature: sig } as never,
      ctx)) as Record<string, any>;
    const d = decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data });
    expect(d.functionName).toBe('postFor');
    expect(((d.args as any)[0]).funder.toLowerCase()).toBe(FUNDER);
    expect((d.args as any)[1]).toBe(BigInt(NOW + 3600));
  });

  it('warns that a referrer equal to the funder earns nothing', async () => {
    const res = (await tools().preparePostBountyV2.execute!(
      { reward: 3, verifier: VERIFIER, specText: 's', asset: 'USDC', referrer: POSTER, poster: POSTER } as never, ctx)) as Record<string, any>;
    expect(res.warnings.join(' ')).toMatch(/referrer/i);
  });
});

describe('preparePostBatchV2', () => {
  it('encodes postBatch with shared asset/referrer, parent spec tail, total approval', async () => {
    const parentSpec = '{"title":"batch"}';
    const res = (await tools().preparePostBatchV2.execute!(
      {
        parentSpecText: parentSpec, asset: 'USDC', referrer: REFERRER,
        children: [
          { reward: 1, verifier: VERIFIER },
          { reward: 2, verifier: VERIFIER, deposit: 1 },
        ],
      } as never, ctx)) as Record<string, any>;
    const d = decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data });
    expect(d.functionName).toBe('postBatch');
    const [ps, kids] = d.args as any;
    expect(ps.specHash).toBe(hashSpecExact(parentSpec));
    expect(kids).toHaveLength(2);
    expect(kids[0].deposit).toBe(100_000n);
    expect(kids[1].deposit).toBe(1_000_000n);
    for (const k of kids) {
      expect(k.referrer.toLowerCase()).toBe(REFERRER);
      expect(k.parentId).toBe(0n); // assigned by the core
      expect(k.specHash).toBe(hashSpecExact(parentSpec)); // children inherit the published parent spec
    }
    expect(res.requiresApproval.amountRaw).toBe('3000000');
    expect(readSpecStatus(res.tx.data, hashSpecExact(parentSpec)).status).toBe('verified');
  });

  it('refuses >150 children and empty batches', async () => {
    const kids = Array.from({ length: 151 }, () => ({ reward: 1, verifier: VERIFIER }));
    await expect(tools().preparePostBatchV2.execute!({ parentSpecText: 'p', asset: 'USDC', children: kids } as never, ctx)).rejects.toThrow(/150/);
  });
});

describe('verifier + worker v2 tools', () => {
  it('prepareRequestRevisionV2 encodes requestRevision with the note hash and publishes the note', async () => {
    const note = 'Please add tests for the edge case.';
    const res = (await tools().prepareRequestRevisionV2.execute!({ id: '5', note } as never, ctx)) as Record<string, any>;
    const d = decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data });
    expect(d.functionName).toBe('requestRevision');
    expect((d.args as any)[0]).toBe(5n);
    expect((d.args as any)[1]).toBe(keccak256(toBytes(note)));
    expect(res.round).toBe(1);
    expect(res.revisionsLeftAfter).toBe(2);
    expect(Buffer.from((res.tx.data as string).slice(2), 'hex').toString('utf8')).toContain('MADBNOTE1' + note);
  });

  it('refuses a fourth revision and a revision outside Submitted', async () => {
    await expect(tools({ getBounty: () => v2Bounty({ round: 3 }) }).prepareRequestRevisionV2.execute!({ id: 5, note: 'n' } as never, ctx)).rejects.toThrow(/3 revision/i);
    await expect(tools({ getBounty: () => v2Bounty({ state: 2 }) }).prepareRequestRevisionV2.execute!({ id: 5, note: 'n' } as never, ctx)).rejects.toThrow(/Submitted/);
    await expect(tools({ getBounty: () => v2Bounty({ hardDeadline: BigInt(NOW + 100) }) }).prepareRequestRevisionV2.execute!({ id: 5, note: 'n' } as never, ctx)).rejects.toThrow(/hardDeadline/);
  });

  it('prepareSettleV2 reject warns that R+D burn', async () => {
    const res = (await tools().prepareSettleV2.execute!({ id: 5, accept: false, note: 'bad' } as never, ctx)) as Record<string, any>;
    const d = decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data });
    expect(d.functionName).toBe('settle');
    expect((d.args as any)[1]).toBe(false);
    expect(res.tx.summary).toMatch(/burn/i);
  });

  it('prepareClaimV2 approval uses the bounty asset and its deposit', async () => {
    const res = (await tools({ getBounty: () => v2Bounty({ state: 1, worker: '0x0000000000000000000000000000000000000000' }) })
      .prepareClaimV2.execute!({ id: 5 } as never, ctx)) as Record<string, any>;
    expect(decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data }).functionName).toBe('claim');
    expect(res.requiresApproval.token).toBe(USDC);
    expect(res.requiresApproval.amountRaw).toBe('500000');
  });

  // AUD-2: a contract verifier with neither core() nor ERC-1271 can never settle; refuse before the deposit locks.
  it('prepareClaimV2 refuses an inert contract verifier (AUD-2)', async () => {
    const t = tools({
      getBounty: () => v2Bounty({ state: 1, worker: '0x0000000000000000000000000000000000000000' }),
      verifierCode: () => '0x6080',
      core: () => { throw new Error('no core()'); },
      isValidSignature: () => { throw new Error('no 1271'); },
    });
    await expect(t.prepareClaimV2.execute!({ id: 5 } as never, ctx)).rejects.toThrow(/INERT_CONTRACT_VERIFIER/);
  });

  it('prepareClaimV2 accepts an adapter of this core', async () => {
    const t = tools({
      getBounty: () => v2Bounty({ state: 1, worker: '0x0000000000000000000000000000000000000000' }),
      verifierCode: () => '0x6080',
      core: () => CORE,
    });
    const res = (await t.prepareClaimV2.execute!({ id: 5 } as never, ctx)) as Record<string, any>;
    expect(decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data }).functionName).toBe('claim');
  });

  it('prepareSubmitV2 publishes the evidence manifest', async () => {
    await expect(tools().prepareSubmitV2.execute!({id: 5, manifest: 'hash'} as never, ctx)).rejects.toThrow();
    const manifest = JSON.stringify({ id: 5, url: 'https://example.com/1' });
    const res = (await tools().prepareSubmitV2.execute!({ id: 5, manifest } as never, ctx)) as Record<string, any>;
    expect(readEvidenceStatus(res.tx.data, keccak256(toBytes(manifest))).status).toBe('verified');
  });
});

describe('fee booking + batch size (build log D-7, D-8)', () => {
  it('getBountyV2 reports an unbooked fee and prepareBookFeeV2 encodes bookFee', async () => {
    const t = tools({ unbookedFee: () => 250_000n, getBounty: () => v2Bounty({ state: 5 }) });
    const b = (await t.getBountyV2.execute!({ id: 5 } as never, ctx)) as Record<string, any>;
    expect(b.unbookedFee).toBe('250000');
    const res = (await t.prepareBookFeeV2.execute!({ id: 5 } as never, ctx)) as Record<string, any>;
    const d = decodeFunctionData({ abi: madBountyCoreV2Abi, data: res.tx.data });
    expect(d.functionName).toBe('bookFee');
    expect((d.args as any)[0]).toBe(5n);
  });

  it('prepareBookFeeV2 refuses when nothing is unbooked', async () => {
    await expect(tools().prepareBookFeeV2.execute!({ id: 5 } as never, ctx)).rejects.toThrow(/no unbooked fee/i);
  });

  it('batches above ~60 children carry a per-tx gas warning', async () => {
    const kids = Array.from({ length: 61 }, () => ({ reward: 1, verifier: VERIFIER }));
    const res = (await tools().preparePostBatchV2.execute!({ parentSpecText: 'p', asset: 'USDC', children: kids } as never, ctx)) as Record<string, any>;
    expect(res.warnings.join(' ')).toMatch(/gas/i);
  });
});

describe('v2 reads', () => {
  it('getBountyV2 names state/asset/resolvedBy and reports revisions left', async () => {
    const res = (await tools().getBountyV2.execute!({ id: '5' } as never, ctx)) as Record<string, any>;
    expect(res.coreVersion).toBe('2');
    expect(res.state).toBe('Submitted');
    expect(res.asset).toBe('USDC');
    expect(res.rewardFormatted).toBe('5');
    expect(res.depositFormatted).toBe('0.5');
    expect(res.revisionsLeft).toBe(3);
    expect(res.funder).toBe(FUNDER);
    expect(res.referrer).toBe(REFERRER);
    expect(res.resolvedBy).toBe('None');
    expect(() => JSON.stringify(res)).not.toThrow();
  });

  it('getParentV2 returns the batch label and child ids', async () => {
    const res = (await tools().getParentV2.execute!({ parentId: 1 } as never, ctx)) as Record<string, any>;
    expect(res.childIds).toEqual(['10', '11']);
    expect(res.totalRewardFormatted).toBe('3');
  });
});

describe('wiring: v1 routes preserved, v2 opt-in only', () => {
  it('default tool set is unchanged (no v2 tools without a configured v2 core)', () => {
    const names = Object.keys(madBountyTools());
    expect(names.sort()).toEqual([
      'checkBountySafety', 'getBounty', 'getEvidence', 'getSpec', 'listOpenBounties',
      'prepareApproveUsdc', 'prepareClaim', 'preparePostBounty', 'prepareSubmit',
    ]);
  });

  it('v2 tools are added alongside v1 when options.v2 is given', () => {
    const names = Object.keys(madBountyTools({ v2: { core: CORE, usdc: USDC, chainId: 84532, publicClient: stubPublicClient() } }));
    for (const n of ['preparePostBounty', 'prepareClaim', 'getBounty', 'preparePostBountyV2', 'preparePostBatchV2',
      'prepareRequestRevisionV2', 'prepareSettleV2', 'prepareClaimV2', 'prepareSubmitV2', 'prepareBookFeeV2', 'getBountyV2', 'getParentV2']) {
      expect(names).toContain(n);
    }
  });

  it('readOnly with v2 exposes only v2 reads', () => {
    const names = Object.keys(madBountyTools({ readOnly: true, v2: { core: CORE, publicClient: stubPublicClient() } }));
    expect(names).toContain('getBountyV2');
    expect(names).not.toContain('preparePostBountyV2');
  });

  it('every v2 write tool declares needsApproval and accepts no key material', () => {
    const t = tools();
    for (const [name, x] of Object.entries(t)) {
      const schema = JSON.stringify((x as { inputSchema?: unknown }).inputSchema ?? {});
      expect(schema, name).not.toMatch(/privateKey|mnemonic|secretKey/i);
      if (name.startsWith('prepare')) expect((x as { needsApproval?: boolean }).needsApproval, name).toBe(true);
    }
  });

  it('createV2Tools without a core address fails loudly (no made-up deployment)', () => {
    expect(() => createV2Tools({} as never)).toThrow(/v2 core/i);
  });
});
