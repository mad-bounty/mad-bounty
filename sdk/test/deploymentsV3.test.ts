import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getAddress } from 'viem';
import { DEPLOYMENTS_V3, resolveV3Deployment } from '../src/deploymentsV3.js';

for (const [chainId, file] of [[8453, 'base-v3.json'], [84532, 'base-sepolia-v3.json']] as const) {
  it(`matches the recorded Base ${chainId} deployment`, () => {
    const d = JSON.parse(readFileSync(new URL(`../../deployments/${file}`, import.meta.url), 'utf8'));
    const pin = DEPLOYMENTS_V3[chainId]!;
    expect(pin.chainId).toBe(chainId);
    expect(pin.core).toBe(getAddress(d.core)); expect(pin.token).toBe(getAddress(d.token));
    expect(pin.feeRecipient).toBe(getAddress(d.feeRecipient)); expect(pin.runtimeCodeHash).toBe(d.runtimeCodeHash);
    expect(pin.fromBlock).toBe(BigInt(d.blockNumber)); expect(pin.blockHash).toBe(d.blockHash);
    expect(pin.deployTx).toBe(d.txHash); expect(resolveV3Deployment(chainId)).toEqual(pin);
  });
}
it('refuses unknown chains instead of falling back', () => { expect(resolveV3Deployment(1)).toBeUndefined(); expect(resolveV3Deployment(31337)).toBeUndefined(); });
