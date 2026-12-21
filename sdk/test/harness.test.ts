// Harness determinism: the anvil chain clock must not follow the wall clock.
//
// Root cause of the intermittent "<fn> reverted" flake (e.g. v2 submit after requestRevision): gas use of
// some core calls depends on block.timestamp (an SSTORE that rewrites a time-derived slot to its current
// value is cheaper). anvil's eth_estimateGas runs against a pending block stamped with WALL-CLOCK time and
// viem sends that exact estimate as the gas limit; if a wall-clock second ticks before the tx is mined, the
// mined block has a later timestamp, needs more gas and reverts with ReentrancySentryOOG.
// Captured trace (anvil log): `submit ... Gas used: 42872  Error: reverted with: EvmError: ReentrancySentryOOG`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { encodeFunctionData } from 'viem';
import { startChainV2, KEYS, type ChainV2 } from './anvilV2.js';
import { startChain, type Chain } from './anvil.js';
import { createClientV2, hashSpec, hashEvidence, madBountyCoreV2Abi } from '../src/index.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('anvil harness clock is deterministic', () => {
  let v1: Chain;
  let v2: ChainV2;
  beforeAll(async () => { [v1, v2] = await Promise.all([startChain(), startChainV2()]); });
  afterAll(async () => { await Promise.all([v1?.stop(), v2?.stop()]); });

  it('v1: a block mined after >2s wall-clock idle is stamped exactly +1s', async () => {
    const t0 = (await v1.publicClient.getBlock()).timestamp;
    await sleep(2_100);
    await v1.testClient.mine({ blocks: 1 });
    expect((await v1.publicClient.getBlock()).timestamp).toBe(t0 + 1n);
  });

  it('v2: increaseTime mines one block exactly `seconds` after the latest, regardless of wall-clock idle', async () => {
    const t0 = (await v2.publicClient.getBlock()).timestamp;
    await sleep(1_100);
    await v2.increaseTime(86_400);
    expect((await v2.publicClient.getBlock()).timestamp).toBe(t0 + 86_400n);
  });

  it('v2: submit after requestRevision mines with the estimated gas even if a wall-clock second passes', async () => {
    const mk = (k: `0x${string}`) => createClientV2({
      publicClient: v2.publicClient as never, walletClient: v2.wallet(k) as never, core: v2.core, usdc: v2.usdc, router: v2.router,
    });
    const agent = mk(KEYS.agent), worker = mk(KEYS.worker), verifier = mk(KEYS.verifier);
    const W = privateKeyToAccount(KEYS.worker).address;
    await v2.mint(privateKeyToAccount(KEYS.agent).address, 1_000_000_000n);
    await v2.mint(W, 1_000_000_000n);
    const now = (await v2.publicClient.getBlock()).timestamp;
    // workWindow == reviewWindow makes the submit's deadline rewrite a no-op iff the clock does not move.
    const { id } = await agent.post({
      verifier: privateKeyToAccount(KEYS.verifier).address, reward: 100_000_000n, deposit: 10_000_000n,
      workWindow: 86_400, reviewWindow: 86_400, openUntil: now + 7n * 86_400n, specHash: hashSpec({ harness: 1 }),
    });
    await worker.claim(id);
    await worker.submit(id, hashEvidence('r0'), { externalDeliveryConfirmed: true });
    await verifier.requestRevision(id, hashEvidence('revise'), { externalDeliveryConfirmed: true });

    const data = encodeFunctionData({ abi: madBountyCoreV2Abi, functionName: 'submit', args: [id, hashEvidence('r1')] });
    const gas = await v2.publicClient.estimateGas({ account: W, to: v2.core, data });
    await sleep(1_100); // force a wall-clock second boundary between estimate and mining
    const w = v2.wallet(KEYS.worker);
    const hash = await w.sendTransaction({ to: v2.core, data, gas, account: w.account!, chain: w.chain });
    const r = await v2.publicClient.waitForTransactionReceipt({ hash });
    expect(r.status).toBe('success');
  });
});
