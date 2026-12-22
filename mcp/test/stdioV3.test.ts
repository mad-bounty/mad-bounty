import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createPublicClient, createWalletClient, http, keccak256, type Hex } from 'viem';
import { foundry } from 'viem/chains';
import { DEPLOYMENTS_V3 } from '@mad-bounty/sdk';
import { resolveV3Config, V3_ENV_KEYS } from '../src/v3Tools.js';

const url = 'http://127.0.0.1:8661';
const V3_TOOLS = ['credit', 'list', 'plan', 'replay', 'terms'].map(n => `madb_v3_${n}`);
const ALL_TOOLS = 31;

async function connect(env: Record<string, string>) {
  const client = new Client({ name: 'v3-test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))], env, stderr: 'ignore' }));
  return client;
}
async function v3Names(c: Client) {
  return (await c.listTools()).tools.map(t => t.name).filter(n => n.startsWith('madb_v3_')).sort();
}
const pins = { MADB_V3_RPC_URL: url, MADB_V3_CHAIN_ID: '31337', MADB_V3_FROM_BLOCK: '0',
  MADB_V3_CORE: '0x' + '11'.repeat(20), MADB_V3_TOKEN: '0x' + '22'.repeat(20),
  MADB_V3_RUNTIME_CODE_HASH: '0x' + '33'.repeat(32) };
const mainnet = DEPLOYMENTS_V3[8453]!;
const sepolia = DEPLOYMENTS_V3[84532]!;
const mainnetPins = { MADB_V3_RPC_URL: url, MADB_V3_CHAIN_ID: '8453', MADB_V3_FROM_BLOCK: mainnet.fromBlock.toString(),
  MADB_V3_CORE: mainnet.core, MADB_V3_TOKEN: mainnet.token, MADB_V3_RUNTIME_CODE_HASH: mainnet.runtimeCodeHash };

describe('v3 host configuration', () => {
  it('defaults on Base and Sepolia from MADB_CHAIN_ID / MADB_RPC_URL with no keys and no MADB_V3_*', () => {
    expect(resolveV3Config({})).toEqual({ rpcUrl: 'https://base-rpc.publicnode.com', chainId: 8453,
      core: mainnet.core, token: mainnet.token, runtimeCodeHash: mainnet.runtimeCodeHash, fromBlock: mainnet.fromBlock });
    expect(resolveV3Config({ MADB_CHAIN_ID: '84532', MADB_RPC_URL: 'https://rpc.example/x' })).toEqual({
      rpcUrl: 'https://rpc.example/x', chainId: 84532, core: sepolia.core, token: sepolia.token,
      runtimeCodeHash: sepolia.runtimeCodeHash, fromBlock: sepolia.fromBlock });
  });

  it('never falls back on an unknown chain and never mixes chains', () => {
    expect(resolveV3Config({ MADB_CHAIN_ID: '31337', MADB_RPC_URL: url })).toBeUndefined();
    expect(resolveV3Config({ MADB_CHAIN_ID: '1' })).toBeUndefined();
    expect(() => resolveV3Config({ MADB_CHAIN_ID: 'abc' })).toThrow();
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_CHAIN_ID: '84532' })).toThrow(/do not match the verified deployment/);
  });

  it('explicit MADB_V3_* pins must be complete and agree with the verified deployment', () => {
    expect(resolveV3Config({ ...pins })).toEqual({ rpcUrl: url, chainId: 31337, core: pins.MADB_V3_CORE,
      token: pins.MADB_V3_TOKEN, runtimeCodeHash: pins.MADB_V3_RUNTIME_CODE_HASH, fromBlock: 0n });
    expect(resolveV3Config(mainnetPins)).toMatchObject({ chainId: 8453, core: mainnet.core, fromBlock: mainnet.fromBlock });
    for (const k of V3_ENV_KEYS) {
      const partial = { ...mainnetPins } as Record<string, string>;
      if (k === 'MADB_V3_RPC_URL') partial[k] = '';
      else delete partial[k];
      expect(() => resolveV3Config(partial), k).toThrow(/Invalid or incomplete MADB_V3/);
    }
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_RPC_URL: 'ftp://x' })).toThrow(/Invalid or incomplete/);
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_CORE: pins.MADB_V3_CORE })).toThrow(/do not match/);
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_TOKEN: pins.MADB_V3_TOKEN })).toThrow(/do not match/);
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_RUNTIME_CODE_HASH: pins.MADB_V3_RUNTIME_CODE_HASH })).toThrow(/do not match/);
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_FROM_BLOCK: (mainnet.fromBlock + 1n).toString() })).toThrow(/do not match/);
    expect(() => resolveV3Config({ ...mainnetPins, MADB_V3_FROM_BLOCK: '0' })).toThrow(/do not match/);
    expect(resolveV3Config({ ...mainnetPins })?.fromBlock).toBe(mainnet.fromBlock);
  });
});

describe('v3 tools over stdio', () => {
  it('enables the five v3 tools by default on Base and Sepolia (31 total), with no keys and no MADB_V3_*', async () => {
    const envs: Record<string, string>[] = [{}, { MADB_CHAIN_ID: '84532' }];
    for (const env of envs) {
      const c = await connect({ ...env, MADB_RPC_URL: url });
      try {
        const names = (await c.listTools()).tools.map(t => t.name);
        expect(names).toHaveLength(ALL_TOOLS);
        expect(names.filter(n => n.startsWith('madb_v3_')).sort()).toEqual(V3_TOOLS);
        expect(names.filter(n => n.startsWith('madb_v2_'))).toHaveLength(10);
        expect(names.filter(n => /^madb_(?!v[23]_)/.test(n))).toHaveLength(16);
      } finally { await c.close(); }
    }
  }, 30000);

  it('adds v3 only with explicit pins on an unknown chain and refuses partial or wrong pins', async () => {
    const local = { MADB_CHAIN_ID: '31337', MADB_RPC_URL: url };
    for (const env of [local, { ...local, ...pins }]) {
      const c = await connect(env);
      try {
        expect(await v3Names(c), JSON.stringify(env)).toEqual(env === local ? [] : V3_TOOLS);
      } finally { await c.close(); }
    }
    for (const bad of [
      { MADB_V3_RPC_URL: url },
      { ...mainnetPins, MADB_V3_RUNTIME_CODE_HASH: '0x' + '33'.repeat(32) },
      { ...mainnetPins, MADB_V3_FROM_BLOCK: (mainnet.fromBlock + 1n).toString() },
      { ...mainnetPins, MADB_V3_FROM_BLOCK: '0' },
      { ...pins, MADB_V3_CHAIN_ID: '8453' },
    ]) {
      await expect(connect(bad), JSON.stringify(bad)).rejects.toThrow();
    }
  }, 40000);

  it('executes unsigned stdio plans externally and replays both rounds and withdrawal', async () => {
    const transport = http(url, { retryCount: 0 });
    const rpc = createPublicClient({ chain: foundry, transport, pollingInterval: 50 });
    const wallet = createWalletClient({ chain: foundry, transport });
    const proc = spawn(`${homedir()}/.foundry/bin/anvil`, ['--port','8661'], { stdio: ['ignore','pipe','ignore'] });
    let c: Client | undefined;
    try {
      let output = '';
      for await (const chunk of proc.stdout.iterator({ destroyOnReturn: false })) {
        output += chunk;
        if (output.includes('Listening on 127.0.0.1:8661')) break;
      }
      expect(output.includes('Listening on 127.0.0.1:8661')).toBe(true);
      const [account, poster, worker] = await wallet.getAddresses();
      async function mined(hash: Hex) {
        const r = await rpc.waitForTransactionReceipt({ hash });
        expect(r.status).toBe('success');
        return r.contractAddress!;
      }
      async function deploy(file: string, args: unknown[]) {
        const { abi, bytecode } = JSON.parse(readFileSync(new URL(`../../out/${file}.json`, import.meta.url), 'utf8'));
        const address = await mined(await wallet.deployContract({ account, abi, bytecode: bytecode.object, args }));
        return { address, abi };
      }
      const token = await deploy('MADBountyCoreV3.t.sol/MockTokenV3', []);
      const core = await deploy('MADBountyCoreV3.sol/MADBountyCoreV3', [token.address, account]);
      for (const who of [poster, worker]) await mined(await wallet.writeContract({ ...token, account, functionName: 'mint', args: [who, 1100n] }));
      const env = { ...pins, MADB_V3_CORE: core.address, MADB_V3_TOKEN: token.address };
      c = await connect(env);
      const raw = (tool: string, args: Record<string, unknown>) => c!.callTool({ name: `madb_v3_${tool}`, arguments: args });
      expect((await raw('list', {})).isError).toBe(true); // wrong runtime
      const described = (await c.listTools()).tools.filter(t => t.name.startsWith('madb_v3_'));
      expect(described).toHaveLength(5);
      for (const t of described) {
        expect(t.description).not.toMatch(/preview/i);
        expect(t.description!.length).toBeGreaterThan(80);
      }
      const planDesc = described.find(t => t.name === 'madb_v3_plan')!.description!;
      expect(planDesc).toMatch(/NOT sent in the claim calldata/);
      expect(planDesc).toMatch(/only on a later submit/);
      expect(planDesc).not.toMatch(/Public forever in calldata/);
      await c.close();
      c = await connect({ ...env, MADB_V3_RUNTIME_CODE_HASH: keccak256((await rpc.getCode({ address: core.address }))!) });
      async function call(tool: string, args: Record<string, unknown>) {
        const r = await raw(tool, args);
        const text = (r.content as {text:string}[])[0].text;
        expect(r.isError, text).not.toBe(true);
        return JSON.parse(text);
      }
      const id = '1';
      const terms = () => call('terms', { id });
      const credit = () => call('credit', { id, beneficiary: worker });
      const plan = async (from: Hex, input: Record<string, unknown>, amount?: string) => {
        const p = await call('plan', { from, input, acknowledgePublic: true });
        expect(p.approval?.amount).toBe(amount);
        for (const tx of [p.approval, p.transaction].filter(Boolean)) {
          expect(tx.from.toLowerCase()).toBe(from.toLowerCase());
          expect(tx.to.toLowerCase()).toBe((tx === p.transaction ? core : token).address.toLowerCase());
          await mined(await wallet.sendTransaction({ account: from, to: tx.to, data: tx.data }));
        }
      };
      const input = { action: 'post', params: { mode: 'MAD', reward: '1000', tip: '20', spec: 'Write two lines',
        openUntil: String((await rpc.getBlock()).timestamp + 86400n), workWindow: 86400, reviewWindow: 86400 } };
      expect((await raw('plan', { from: poster, input })).isError).toBe(true);
      expect((await raw('plan', { from: poster, input, acknowledgePublic: true, chainId: 1 })).isError).toBe(true);
      expect((await raw('list', { rpcUrl: url })).isError).toBe(true);
      await plan(poster, input, '1020');
      const { termsHash } = await terms();
      expect(await call('list', {})).toMatchObject([{ id, termsHash }]);
      await plan(worker, { action: 'claim', id, termsHash }, '1000');
      await plan(worker, { action: 'submit', id, round: 0, delivery: { body: 'first' } });
      const old = (await terms()).evidenceHash;
      await plan(poster, { action: 'revise', id, round: 0, evidenceHash: old, feedback: 'add second' });
      await plan(worker, { action: 'submit', id, round: 1, delivery: { body: 'first\nsecond' } });
      const review = { action: 'review', id, round: 1, accepted: true, feedback: 'both present' };
      expect((await raw('plan', { from: poster, acknowledgePublic: true, input: { ...review, evidenceHash: old } })).isError).toBe(true);
      await plan(poster, { ...review, evidenceHash: (await terms()).evidenceHash });
      expect((await credit()).credit).toBe('1950');
      await plan(worker, { action: 'withdraw', id });
      expect((await credit()).credit).toBe('0');
      expect(await call('replay', { id })).toMatchObject({ integrity: { stateReconciled: true }, bounty: {
        specText: 'Write two lines', evidence: [{ bodyText: 'first' }, { bodyText: 'first\nsecond' }],
        revisions: [{ reasonText: 'add second' }], reviews: [{ reasonText: 'both present' }],
        verified: false, outcome: 'Accepted', withdrawals: [{ amount: '1950' }] } });
    } finally {
      proc.kill();
      if (proc.exitCode === null && !proc.signalCode) await once(proc, 'exit');
      await c?.close();
    }
  }, 45000);
});
