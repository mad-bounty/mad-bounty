import { afterEach, expect, it } from 'vitest';
import { startChain } from './anvil.js';
import { startChainV2 } from './anvilV2.js';

type Started = Awaited<ReturnType<typeof startChain>>;
const chains: Started[] = [];
afterEach(async () => { await Promise.all(chains.splice(0).map((chain) => chain.stop())); });

for (const [name, start] of [['v1', startChain], ['v2', startChainV2]] as const) {
  it(`${name} retries a port owned by another anvil without sharing its chain`, async () => {
    const owner = await startChain();
    chains.push(owner);
    const occupiedPort = Number(new URL(owner.rpcUrl).port);
    const blockBefore = await owner.publicClient.getBlockNumber({ cacheTime: 0 });
    expect(blockBefore).toBeGreaterThan(0n);
    let selections = 0;
    const chain = await start({ selectPort: async () => ++selections === 1 ? occupiedPort : await freshPort() });
    chains.push(chain);
    expect(selections).toBe(2);
    expect(chain.rpcUrl).not.toBe(owner.rpcUrl);
    expect(chain.proc.exitCode).toBeNull();
    expect(await owner.publicClient.getBlockNumber({ cacheTime: 0 })).toBe(blockBefore);
    expect(await chain.publicClient.getBlockNumber({ cacheTime: 0 })).toBeGreaterThan(0n);
  });
}

import { createServer } from 'node:net';
function freshPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}
