import { describe, expect, it } from 'vitest';
import { decodeFunctionData, keccak256, stringToHex } from 'viem';
import { configFromEnv } from '../src/config.js';
import { V2_CORE_ABI, V2_ROUTER_ABI, buildV2Params, v2PostTransactions, v2BatchTransactions, v2VerdictTransaction, formatAssetAmount } from '../src/v2.js';

const core = '0x1111111111111111111111111111111111111111';
const usdc = '0x2222222222222222222222222222222222222222';
const mad = '0x3333333333333333333333333333333333333333';
const verifier = '0x4444444444444444444444444444444444444444';
const funder = '0x5555555555555555555555555555555555555555';
const referrer = '0x6666666666666666666666666666666666666666';
const hash = keccak256(stringToHex('spec'));
const base = { verifier, reward: '2', workWindowSeconds: 3600, reviewWindowSeconds: 43200, openUntilDays: 2, specHash: hash };

describe('v2 MCP encoding and deployment routing', () => {
  it('keeps deployed v1 as the default core and defaults v2 to the live mainnet deployment', () => {
    const cfg = configFromEnv({ MADB_CHAIN_ID: '8453' });
    expect(cfg.core).toBe('0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850');
    // v2 mainnet is deployed and verified, so the v2 tools work with no env config.
    expect(cfg.v2Core).toBe('0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b');
    expect(cfg.v2Router).toBe('0x0b7c13C7678DB27221299697b1b3102867006430');
    // env still overrides, and a chain with no known v2 deployment has none.
    expect(configFromEnv({ MADB_CHAIN_ID: '31337', MADB_CORE_V2: core, MADB_ROUTER_V2: referrer }).v2Core).toBe(core);
    expect(configFromEnv({ MADB_CHAIN_ID: '31337' }).v2Core).toBeUndefined();
  });

  it('USDC post has 10% deposit, referrer and distinct funder, and approves the funder asset', () => {
    const p = buildV2Params({ ...base, referrer, funder }, 1_800_000_000n);
    expect(p.deposit).toBe(200_000n);
    expect(p.referrer).toBe(referrer);
    expect(p.funder).toBe(funder);
    const txs = v2PostTransactions(core, usdc, mad, p, { deadline: 1_800_001_000n, signature: '0xab' });
    expect(txs).toHaveLength(2);
    expect(txs[0]!.to).toBe(usdc);
    expect(txs[0]!.value).toBe(0n);
    const decoded = decodeFunctionData({ abi: V2_CORE_ABI, data: txs[1]!.data });
    expect(decoded.functionName).toBe('postFor');
    expect((decoded.args as readonly unknown[])[0]).toMatchObject({ deposit: 200_000n, referrer, funder, asset: 0 });
    expect(() => v2PostTransactions(core, usdc, mad, p)).toThrow(/funder signature/);
  });

  it('MAD post uses 18 decimals, MAD approval, no referrer and defaults to ceil 10%', () => {
    const p = buildV2Params({ ...base, asset: 'MAD', reward: '501.000000000000000001' }, 1_800_000_000n);
    expect(p.reward).toBe(501000000000000000001n);
    expect(p.deposit).toBe(50100000000000000001n);
    expect(formatAssetAmount(p.deposit, 1)).toBe('50.100000000000000001');
    expect(v2PostTransactions(core, usdc, mad, p)[0]!.to).toBe(mad);
    expect(() => buildV2Params({ ...base, asset: 'MAD', referrer }, 1_800_000_000n)).toThrow(/referrer/);
  });

  it('batch encodes children and sums one approval, refusing mixed assets and >150 children', () => {
    const a = buildV2Params(base, 1_800_000_000n);
    const txs = v2BatchTransactions(core, usdc, mad, hash, [a, a]);
    expect(decodeFunctionData({ abi: V2_CORE_ABI, data: txs[0]!.data }).args?.[1]).toBe(4_000_000n);
    expect(decodeFunctionData({ abi: V2_CORE_ABI, data: txs[1]!.data }).functionName).toBe('postBatch');
    expect(() => v2BatchTransactions(core, usdc, mad, hash, [a, { ...a, asset: 1 }])).toThrow(/same asset/);
    expect(() => v2BatchTransactions(core, usdc, mad, hash, Array(151).fill(a))).toThrow(/150/);
  });

  it('verdict and revision always carry noteHash and revision signature never aliases settle', () => {
    const noteHash = keccak256(stringToHex('please fix'));
    const revise = v2VerdictTransaction(core, 7n, 'revise', noteHash);
    expect(decodeFunctionData({ abi: V2_CORE_ABI, data: revise.data })).toMatchObject({ functionName: 'requestRevision', args: [7n, noteHash] });
    expect(decodeFunctionData({ abi: V2_CORE_ABI, data: v2VerdictTransaction(core, 7n, 'reject', noteHash).data }).functionName).toBe('settle');
    expect(revise.value).toBe(0n);
    expect(V2_ROUTER_ABI.find((x) => x.type === 'function' && x.name === 'claimReferral')).toBeDefined();
  });
});
