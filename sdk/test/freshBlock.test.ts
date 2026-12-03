// Regression: log scans must read the CURRENT head, not viem's cached block number.
// viem caches getBlockNumber() for `cacheTime` (default = pollingInterval, ~4s on real chains). A scan that
// uses the cached head right after a post misses the bounty just posted (observed as an intermittent
// specCalldata.chain test failure: posted(id) -> undefined). A long cacheTime makes the race deterministic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPublicClient, http, type Hex } from 'viem';
import { foundry } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { startChain, KEYS, type Chain } from './anvil.js';
import { createClient, hashSpecExact } from '../src/index.js';

let chain: Chain;
const addr = (k: Hex) => privateKeyToAccount(k).address;

beforeAll(async () => {
  chain = await startChain();
  await chain.mint(addr(KEYS.agent), 1_000_000_000n);
});
afterAll(async () => { await chain?.stop(); });

describe('log scans use a fresh block number', () => {
  it('getPostedLogs sees a bounty posted after the block number was cached', async () => {
    const stale = createPublicClient({ chain: foundry, transport: http(chain.rpcUrl), cacheTime: 600_000 });
    const agent = createClient({ publicClient: stale as never, walletClient: chain.wallet(KEYS.agent) as never,
      core: chain.core, usdc: chain.usdc });
    await stale.getBlockNumber(); // prime the cache before the post
    const now = (await chain.publicClient.getBlock()).timestamp;
    const { id } = await agent.post({
      verifier: addr(KEYS.verifier), reward: 10_000_000n, deposit: 1_000_000n, workWindow: 86400,
      reviewWindow: 86400, openUntil: now + 86400n, rejectMode: 'Burn', specHash: hashSpecExact('fresh-head'),
    });
    const logs = await agent.getPostedLogs();
    expect(logs.map((p) => p.id)).toContain(id);
  });
});
