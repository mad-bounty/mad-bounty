import { it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createPublicClient, createWalletClient, http, keccak256, type Hex } from 'viem';
import { foundry } from 'viem/chains';

const url = 'http://127.0.0.1:8661';
async function connect(env: Record<string, string>) {
  const client = new Client({ name: 'v3-test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))], env, stderr: 'ignore' }));
  return client;
}
const pins = { MADB_V3_RPC_URL: url, MADB_V3_CHAIN_ID: '31337', MADB_V3_FROM_BLOCK: '0',
  MADB_V3_CORE: '0x' + '11'.repeat(20), MADB_V3_TOKEN: '0x' + '22'.repeat(20),
  MADB_V3_RUNTIME_CODE_HASH: '0x' + '33'.repeat(32) };

it('adds only opt-in v3 tools and refuses partial pins', async () => {
  for (const env of [{}, pins]) {
    const c = await connect(env);
    try {
      const names = (await c.listTools()).tools.map(t => t.name).filter(n => n.startsWith('madb_v3_'));
      expect(names.sort()).toEqual(env === pins ? ['credit','list','plan','replay','terms'].map(n => `madb_v3_${n}`) : []);
    } finally { await c.close(); }
  }
  await expect(connect({ MADB_V3_RPC_URL: url })).rejects.toThrow();
}, 20000);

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
