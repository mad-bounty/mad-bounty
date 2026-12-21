// SDK v2 test suite: covers Asset enum, funder authorization, postBatch, revisions, 10% deposit,
// v2 ABI, v2 typehashes (round + noteHash), reads from both v1 and v2 cores.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, parseAbi, keccak256, stringToBytes, type Address, type Hex } from 'viem';
import { startChainV2, KEYS, type ChainV2 } from './anvilV2.js';
import {
  createClientV2, hashSpec, hashEvidence, CONSTANTS_V2, defaultDepositForV2,
  paramsHashV2, toContractParamsV2, madBountyCoreV2Abi,
  type MADBountyClientV2, type PostParamsV2,
} from '../src/index.js';

let chain: ChainV2;
let agent: MADBountyClientV2, funder: MADBountyClientV2, worker: MADBountyClientV2, verifier: MADBountyClientV2;
const addr = (k: `0x${string}`) => privateKeyToAccount(k).address;
const A = addr(KEYS.agent), F = addr(KEYS.funder), W = addr(KEYS.worker), V = addr(KEYS.verifier);
const DEAD = getAddress(CONSTANTS_V2.BURN);
const REWARD = 100_000_000n; // $100
const DEPOSIT_10PCT = 10_000_000n; // 10%

beforeAll(async () => {
  chain = await startChainV2();
  const mk = (k: `0x${string}`) =>
    createClientV2({
      publicClient: chain.publicClient as never,
      walletClient: chain.wallet(k) as never,
      core: chain.core,
      usdc: chain.usdc,
      router: chain.router,
    });
  agent = mk(KEYS.agent);
  funder = mk(KEYS.funder);
  worker = mk(KEYS.worker);
  verifier = mk(KEYS.verifier);
  await chain.mint(A, 10_000_000_000n);
  await chain.mint(F, 10_000_000_000n);
  await chain.mint(W, 10_000_000_000n);
});
afterAll(async () => { await chain?.stop(); });

async function params(over: Partial<PostParamsV2> = {}): Promise<PostParamsV2> {
  const now = (await chain.publicClient.getBlock()).timestamp;
  return {
    verifier: V,
    reward: REWARD,
    deposit: DEPOSIT_10PCT,
    workWindow: 86400,
    reviewWindow: 86400,
    openUntil: now + 7n * 86400n,
    specHash: hashSpec({ task: 'v2 test', n: 1 }),
    ...over,
  };
}

// Funder approves the core and signs FundPost; the agent (poster) relays it.
async function postViaFunder(p: PostParamsV2) {
  const deadline = (await chain.publicClient.getBlock()).timestamp + 3600n;
  await funder.approveIfNeeded(p.reward, p.asset);
  const sig = await funder.signFundPost({ ...p, funder: F }, A, deadline);
  return agent.postFor(p, { funder: F, deadline, sig });
}

describe('SDK v2 — USDC asset (default)', () => {
  it('post -> claim -> submit -> settle(accept) pays worker minus 5% fee', async () => {
    const { id } = await agent.post(await params());
    let b = await agent.getBounty(id);
    expect(b.state).toBe('Open');
    expect(b.agent).toBe(A);
    expect(await agent.usdcBalance(b.vault)).toBe(REWARD);

    const w0 = await worker.usdcBalance(W);
    await worker.claim(id);
    expect((await worker.getBounty(id)).state).toBe('Claimed');
    expect(await worker.usdcBalance(W)).toBe(w0 - DEPOSIT_10PCT);

    const ev = hashEvidence('ipfs://v2-evidence');
    await worker.submit(id, ev, { externalDeliveryConfirmed: true });
    b = await worker.getBounty(id);
    expect(b.state).toBe('Submitted');
    expect(b.evidenceHash).toBe(ev);

    await verifier.settle(id, true);
    b = await agent.getBounty(id);
    expect(b.state).toBe('Paid');
    // worker gets reward - 5% + deposit
    const fee = (REWARD * 500n) / 10_000n;
    expect(await worker.usdcBalance(W)).toBe(w0 - DEPOSIT_10PCT + REWARD - fee + DEPOSIT_10PCT);
    expect(b.feeBps).toBe(500n);
    expect(await agent.usdcBalance(b.vault)).toBe(0n);
  });

  it('defaultDepositFor returns 10% with no $1 floor for v2', async () => {
    expect(defaultDepositForV2(1_000_000n)).toBe(100_000n); // $1 -> $0.10
    expect(defaultDepositForV2(5_000_000n)).toBe(500_000n); // $5 -> $0.50
    expect(defaultDepositForV2(100_000_000n)).toBe(10_000_000n); // $100 -> $10
  });

  it('minDeposit on the v2 core returns 10% with no floor', async () => {
    expect(await agent.minDeposit(1_000_000n)).toBe(100_000n);
    expect(await agent.minDeposit(999_999n)).toBe(100_000n); // rounds up
  });

  it('reject -> 24h cooling -> finalizeReject burns R+D (C1: no REFUND mode)', async () => {
    const { id } = await agent.post(await params());
    await worker.claim(id);
    await worker.submit(id, hashEvidence('reject-me'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, false);
    expect((await agent.getBounty(id)).state).toBe('Rejected');

    await chain.increaseTime(86400 + 5); // finalizeReject needs now > deadline (strict)
    await agent.finalizeReject(id);
    const b = await agent.getBounty(id);
    expect(b.state).toBe('Burned');
    expect(await agent.usdcBalance(DEAD)).toBeGreaterThanOrEqual(REWARD + DEPOSIT_10PCT);
  });

  it('reverse within 24h cooling pays the worker', async () => {
    const { id } = await agent.post(await params());
    await worker.claim(id);
    await worker.submit(id, hashEvidence('reverse-me'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, false);
    expect((await agent.getBounty(id)).state).toBe('Rejected');

    const w0 = await worker.usdcBalance(W);
    await verifier.reverse(id);
    const b = await agent.getBounty(id);
    expect(b.state).toBe('Paid');
    const fee = (REWARD * 500n) / 10_000n;
    expect(await worker.usdcBalance(W)).toBe(w0 + REWARD - fee + DEPOSIT_10PCT);
  });
});

describe('SDK v2 — revision rounds (C4)', () => {
  it('requestRevision gives the worker a fresh work window, up to 3 times', async () => {
    const { id } = await agent.post(await params({ workWindow: 3600 }));
    await worker.claim(id);
    let b = await agent.getBounty(id);
    const hardDeadline = b.deadline; // actually hardDeadline field

    await worker.submit(id, hashEvidence('draft-1'), { externalDeliveryConfirmed: true });
    expect((await agent.getBounty(id)).state).toBe('Submitted');

    // round 0 -> 1
    await verifier.requestRevision(id, keccak256(stringToBytes('revise')), { externalDeliveryConfirmed: true });
    b = await agent.getBounty(id);
    expect(b.state).toBe('Claimed');
    expect(await agent.roundOf(id)).toBe(1);

    await worker.submit(id, hashEvidence('draft-2'), { externalDeliveryConfirmed: true });
    expect((await agent.getBounty(id)).state).toBe('Submitted');

    // round 1 -> 2
    await verifier.requestRevision(id, keccak256(stringToBytes('revise')), { externalDeliveryConfirmed: true });
    expect((await agent.getBounty(id)).state).toBe('Claimed');
    expect(await agent.roundOf(id)).toBe(2);

    await worker.submit(id, hashEvidence('draft-3'), { externalDeliveryConfirmed: true });

    // round 2 -> 3
    await verifier.requestRevision(id, keccak256(stringToBytes('revise')), { externalDeliveryConfirmed: true });
    expect((await agent.getBounty(id)).state).toBe('Claimed');
    expect(await agent.roundOf(id)).toBe(3);

    await worker.submit(id, hashEvidence('final'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, true);
    expect((await agent.getBounty(id)).state).toBe('Paid');
  });
});

describe('SDK v2 — funder authorization (C7)', () => {
  it('postFor with funder signature pulls from the funder, credits the funder', async () => {
    const p = await params({ reward: 50_000_000n, deposit: 5_000_000n });
    const f0 = await funder.usdcBalance(F);
    const a0 = await agent.usdcBalance(A);

    // agent posts on behalf of funder
    const { id } = await postViaFunder(p);

    const b = await agent.getBounty(id);
    expect(b.agent).toBe(A); // poster
    expect(b.funder).toBe(F); // funder
    expect(await funder.usdcBalance(F)).toBe(f0 - 50_000_000n);
    expect(await agent.usdcBalance(A)).toBe(a0); // agent didn't pay

    // worker claims and completes
    await worker.claim(id);
    await worker.submit(id, hashEvidence('done'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, true);
    expect((await agent.getBounty(id)).state).toBe('Paid');
  });

  it('cancel refunds the funder, not the poster', async () => {
    const p = await params({ reward: 20_000_000n, deposit: 2_000_000n });
    const { id } = await postViaFunder(p);

    const f0 = await funder.usdcBalance(F);
    const a0 = await agent.usdcBalance(A);

    await agent.cancel(id);
    expect((await agent.getBounty(id)).state).toBe('Cancelled');
    expect(await funder.usdcBalance(F)).toBe(f0 + 20_000_000n); // funder gets refund
    expect(await agent.usdcBalance(A)).toBe(a0); // poster gets nothing
  });
});

describe('SDK v2 — batch posting (C9)', () => {
  it('postBatch creates a parent and multiple children with consecutive ids', async () => {
    const parentSpec = { specHash: hashSpec({ title: 'batch parent' }) };
    const children = await Promise.all([
      params({ reward: 10_000_000n, deposit: 1_000_000n }),
      params({ reward: 15_000_000n, deposit: 1_500_000n }),
      params({ reward: 20_000_000n, deposit: 2_000_000n }),
    ]);

    const a0 = await agent.usdcBalance(A);
    const { parentId } = await agent.postBatch(parentSpec, children);

    expect(parentId).toBeGreaterThan(0n);
    const parent = await agent.getParent(parentId);
    expect(parent.count).toBe(3);
    expect(parent.funder).toBe(A);
    expect(parent.totalReward).toBe(45_000_000n);

    // agent paid total reward once
    expect(await agent.usdcBalance(A)).toBe(a0 - 45_000_000n);

    // children have consecutive ids
    const childIds = await agent.childrenOf(parentId);
    expect(childIds.length).toBe(3);
    expect(childIds[1]).toBe(childIds[0]! + 1n);
    expect(childIds[2]).toBe(childIds[1]! + 1n);

    // each child is a normal bounty
    const c0 = await agent.getBounty(childIds[0]!);
    expect(c0.state).toBe('Open');
    expect(c0.reward).toBe(10_000_000n);
    expect(c0.parentId).toBe(parentId);
  });

  it('postBatch enforces same asset/funder/referrer across children', async () => {
    const ps = { specHash: hashSpec({ title: 'uniform batch' }) };
    const mixed = [
      await params({ reward: 10_000_000n, funder: F }),
      await params({ reward: 10_000_000n }), // different funder (agent)
    ];

    await expect(agent.postBatch(ps, mixed)).rejects.toThrow();
  });
});

describe('SDK v2 — referrer (C12)', () => {
  it('referrer receives 10% of USDC fee on Paid', async () => {
    const referrerAddr = addr(KEYS.treasury);
    const p = await params({ reward: 100_000_000n, deposit: 10_000_000n, referrer: referrerAddr });

    const { id } = await agent.post(p);
    await worker.claim(id);
    await worker.submit(id, hashEvidence('done'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, true);

    const b = await agent.getBounty(id);
    expect(b.state).toBe('Paid');
    expect(b.referrer).toBe(referrerAddr);

    // fee = 5% of 100 USDC = 5 USDC, referrer gets 10% = 0.5 USDC
    const refOwed = await agent.referralOwed(referrerAddr);
    expect(refOwed).toBe(500_000n); // 0.5 USDC
  });
});

describe('SDK v2 — EIP-712 signatures with round + noteHash', () => {
  it('signVerdict includes round and noteHash in v2', async () => {
    const { id } = await agent.post(await params());
    await worker.claim(id);
    const ev = hashEvidence('sig-test');
    await worker.submit(id, ev, { externalDeliveryConfirmed: true });

    const noteHash = keccak256(stringToBytes('accept note'));
    const sig = await verifier.signVerdict(id, true, noteHash);
    expect(sig).toMatch(/^0x[0-9a-f]{130}$/);

    // relay via anyone
    await agent.settleWithSig(id, true, noteHash, sig);
    expect((await agent.getBounty(id)).state).toBe('Paid');
  });

  it('signRevision includes round and noteHash', async () => {
    const { id } = await agent.post(await params());
    await worker.claim(id);
    await worker.submit(id, hashEvidence('draft'), { externalDeliveryConfirmed: true });

    const noteHash = keccak256(stringToBytes('needs more detail'));
    const sig = await verifier.signRevision(id, noteHash);
    expect(sig).toMatch(/^0x[0-9a-f]{130}$/);

    await agent.requestRevisionWithSig(id, noteHash, sig, { externalDeliveryConfirmed: true });
    expect((await agent.getBounty(id)).state).toBe('Claimed');
    expect(await agent.roundOf(id)).toBe(1);
  });

  it('signReverse includes round and noteHash in v2', async () => {
    const { id } = await agent.post(await params());
    await worker.claim(id);
    await worker.submit(id, hashEvidence('reject-then-reverse'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, false);
    expect((await agent.getBounty(id)).state).toBe('Rejected');

    const noteHash = keccak256(stringToBytes('actually good'));
    const sig = await verifier.signReverse(id, noteHash);
    await agent.reverseWithSig(id, noteHash, sig);
    expect((await agent.getBounty(id)).state).toBe('Paid');
  });
});

describe('SDK v2 — paramsHash matches the core', () => {
  it('paramsHashV2 equals the core\'s on-chain paramsHash view', async () => {
    const p = await params({ reward: 30_000_000n });
    const local = paramsHashV2(p);
    const onchain = await chain.publicClient.readContract({
      address: chain.core, abi: madBountyCoreV2Abi, functionName: 'paramsHash',
      args: [toContractParamsV2(p)],
    });
    expect(local.toLowerCase()).toBe((onchain as unknown as string).toLowerCase());
  });
});

describe('SDK v2 — MAD asset (C10)', () => {
  it('post asset:MAD before setMad is refused with a clear SDK error (negative case)', async () => {
    // On this chain mad is not set yet: the SDK must refuse before any tx is sent.
    const p = await params({ reward: 1000n * 10n ** 18n, asset: 'MAD' });
    await expect(agent.post(p)).rejects.toThrow('MAD token not set');
  });

  it('post with asset:MAD pays in MAD, fees burned', async () => {
    // setMad first
    await chain.publicClient.waitForTransactionReceipt({
      hash: await chain.wallet(KEYS.deployer).writeContract({
        address: chain.core, abi: madBountyCoreV2Abi, functionName: 'setMad', args: [chain.mad],
      }),
    });

    const madReward = 1000n * 10n ** 18n; // 1000 MAD
    await chain.mintMad(A, madReward * 2n);

    // approve MAD
    const madAbi = parseAbi(['function approve(address,uint256) returns (bool)']);
    await agent.publicClient.waitForTransactionReceipt({
      hash: await agent.walletClient!.writeContract({
        address: chain.mad, abi: madAbi, functionName: 'approve', args: [chain.core, madReward * 2n],
      }),
    });

    const p = await params({ reward: madReward, deposit: madReward / 10n, asset: 'MAD' });
    const { id } = await agent.post(p);

    const b = await agent.getBounty(id);
    expect(b.asset).toBe('MAD');
    expect(b.reward).toBe(madReward);

    await chain.mintMad(W, madReward / 10n);
    await worker.publicClient.waitForTransactionReceipt({
      hash: await worker.walletClient!.writeContract({
        address: chain.mad, abi: madAbi, functionName: 'approve', args: [chain.core, madReward / 10n],
      }),
    });
    await worker.claim(id);
    await worker.submit(id, hashEvidence('mad-work'), { externalDeliveryConfirmed: true });
    await verifier.settle(id, true);

    const paid = await agent.getBounty(id);
    expect(paid.state).toBe('Paid');
    // MAD fee is burned (5% of reward)
    expect(paid.feePaid).toBe((madReward * 500n) / 10_000n);
  });
});

describe('SDK v2 — postBatchFor (C9+C7)', () => {
  it('postBatchFor with funder signature creates batch funded by separate funder', async () => {
    const parentSpec = { specHash: hashSpec({ title: 'funded batch' }) };
    const children = await Promise.all([
      params({ reward: 5_000_000n, deposit: 500_000n, funder: F }),
      params({ reward: 10_000_000n, deposit: 1_000_000n, funder: F }),
    ]);

    const f0 = await funder.usdcBalance(F);
    const a0 = await agent.usdcBalance(A);

    await funder.approveIfNeeded(15_000_000n, 'USDC');
    const deadline = (await chain.publicClient.getBlock()).timestamp + 3600n;
    const sig = await funder.signFundPostBatch(parentSpec, children, A, deadline);

    const { parentId } = await agent.postBatchFor(parentSpec, children, { deadline, sig });

    expect(await funder.usdcBalance(F)).toBe(f0 - 15_000_000n); // funder paid
    expect(await agent.usdcBalance(A)).toBe(a0); // agent paid nothing

    const parent = await agent.getParent(parentId);
    expect(parent.funder).toBe(F);
    expect(parent.totalReward).toBe(15_000_000n);
  });
});

describe('SDK v2 — dual-core reads', () => {
  it('getBounty reads from v2 core and decodes Asset/ResolvedBy/round', async () => {
    const { id } = await agent.post(await params());
    const b = await agent.getBounty(id);
    expect(b.id).toBe(id);
    expect(b.coreVersion).toBe('v2');
    expect(b.asset).toBe('USDC');
    expect(b.round).toBe(0);
    expect(b.resolvedBy).toBe('None');
    expect(b.funder).toBe(A);
    expect(b.parentId).toBe(0n);
  });
});
