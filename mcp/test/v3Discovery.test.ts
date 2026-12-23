import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createPublicClient, createWalletClient, http, keccak256, stringToHex, type Hex } from 'viem';
import { foundry } from 'viem/chains';
import { createClientV3 } from '@mad-bounty/sdk';
import { discoverV3Open } from '../src/v3Tools.js';

const url = 'http://127.0.0.1:8677';
const six = {
  MADB_V3_RPC_URL: url, MADB_V3_CHAIN_ID: '31337', MADB_V3_FROM_BLOCK: '0',
  MADB_V3_CORE: '0x' + '11'.repeat(20), MADB_V3_TOKEN: '0x' + '22'.repeat(20),
  MADB_V3_RUNTIME_CODE_HASH: '0x' + '33'.repeat(32),
};

describe('v3 discovery on madb_list_open_bounties', () => {
  it('reports unavailable (not empty) on a chain without a verified v3 deployment', async () => {
    const r = await discoverV3Open({ MADB_CHAIN_ID: '1' }, 10);
    expect(r.status).toBe('unavailable');
    expect(r).not.toHaveProperty('bounties');
    expect(r).not.toHaveProperty('count');
  });

  it('reports an error (not empty) and never leaks the RPC URL when the v3 RPC is unreachable', async () => {
    const r = await discoverV3Open({ ...six, MADB_V3_RPC_URL: 'http://127.0.0.1:9' }, 10, { timeoutMs: 4000 });
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.error).toMatch(/^v3: /);
    expect(r).not.toHaveProperty('bounties');
    expect(JSON.stringify(r)).not.toContain('127.0.0.1');
  });

  describe('with a local chain', () => {
    let proc: ChildProcess;
    let rpc: any;
    let wallet: any;
    let account: `0x${string}`;
    let poster: `0x${string}`;
    let token: `0x${string}`;
    let core: `0x${string}`;
    let runtimeCodeHash: Hex;
    let env: Record<string, string>;

    const mined = async (hash: Hex) => {
      const r = await rpc.waitForTransactionReceipt({ hash });
      expect(r.status).toBe('success');
      return r;
    };

    beforeAll(async () => {
      proc = spawn(`${homedir()}/.foundry/bin/anvil`, ['--port', '8677'], { stdio: ['ignore', 'pipe', 'ignore'] });
      let output = '';
      for await (const chunk of proc.stdout!.iterator({ destroyOnReturn: false })) {
        output += chunk;
        if (output.includes('Listening on 127.0.0.1:8677')) break;
      }
      expect(output.includes('Listening on 127.0.0.1:8677')).toBe(true);
      const transport = http(url, { retryCount: 0 });
      rpc = createPublicClient({ chain: foundry, transport, pollingInterval: 50 });
      wallet = createWalletClient({ chain: foundry, transport });
      [account, poster] = await wallet.getAddresses();
      const tokenArt = JSON.parse(readFileSync(new URL('../../out/MADBountyCoreV3.t.sol/MockTokenV3.json', import.meta.url), 'utf8'));
      const coreArt = JSON.parse(readFileSync(new URL('../../out/MADBountyCoreV3.sol/MADBountyCoreV3.json', import.meta.url), 'utf8'));
      token = (await mined(await wallet.deployContract({ account, abi: tokenArt.abi, bytecode: tokenArt.bytecode.object, args: [] }))).contractAddress!;
      core = (await mined(await wallet.deployContract({ account, abi: coreArt.abi, bytecode: coreArt.bytecode.object, args: [token, account] }))).contractAddress!;
      await mined(await wallet.writeContract({ address: token, abi: tokenArt.abi, account, functionName: 'mint', args: [poster, 1100n] }));
      runtimeCodeHash = keccak256((await rpc.getCode({ address: core }))!);
      env = { ...six, MADB_V3_CORE: core, MADB_V3_TOKEN: token, MADB_V3_RUNTIME_CODE_HASH: runtimeCodeHash };
    });

    afterAll(async () => {
      proc?.kill();
      if (proc && proc.exitCode === null && !proc.signalCode) await once(proc, 'exit');
    });

    it('is ok and empty before any v3 job exists', async () => {
      const r = await discoverV3Open(env, 10);
      expect(r).toMatchObject({ status: 'ok', count: 0, bounties: [] });
      if (r.status === 'ok') {
        expect(r.scope).toMatchObject({ chainId: 31337, core, filter: 'state=Open and openUntil>=chainTime', truncated: false });
        expect(r.scope.ids).toMatchObject({ latestId: null, examined: 0, notExaminedOlder: '0' });
        expect(r.scope.idScope).toMatch(/overlap v1 and v2/);
      }
    });

    it('lists an open v3 job separately with explicit scope, links and specHash, and leaves the v1 fields untouched', async () => {
      const now = (await rpc.getBlock()).timestamp;
      const spec = stringToHex('Write two lines');
      const client = createClientV3({ publicClient: rpc, chainId: 31337, core, token, runtimeCodeHash });
      const p: any = await client.plan(poster, {
        action: 'post',
        params: { mode: 'MAD', reward: 1000n, tip: 10n, spec, openUntil: now + 86400n, workWindow: 86400, reviewWindow: 86400 },
      } as any, true);
      for (const tx of [p.approval, p.transaction].filter(Boolean)) {
        await mined(await wallet.sendTransaction({ account: poster, to: tx.to, data: tx.data }));
      }

      const r = await discoverV3Open(env, 10);
      expect(r.status).toBe('ok');
      if (r.status !== 'ok') return;
      expect(r.count).toBe(1);
      const b = r.bounties[0]!;
      expect(b).toMatchObject({ id: '1', core_version: 'v3', state: 'Open', mode: 'MAD', reward: '1000', tip: '10', chainId: 31337, core, token });
      expect(b.specHash).toBe(keccak256(spec));
      expect(b.spec.specText).toBeNull();
      expect(b.spec.specHash).toBe(b.specHash);
      expect(b.links.job).toBe('https://madbounty.org/app/#/v3/bounty/1');
      expect(b.links.replay).toBe('madb_v3_replay');
      expect(r.scope).toMatchObject({ limit: 10, truncated: false });
      expect(r.scope.ids).toMatchObject({ latestId: '1', examinedFrom: '1', examinedTo: '1', examined: 1, notExaminedOlder: '0' });

      // The MCP tool returns the same v3 section next to the untouched v1 fields.
      const c = new Client({ name: 'v3-discovery', version: '0' });
      await c.connect(new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
        env: { ...env, MADB_CHAIN_ID: '31337', MADB_RPC_URL: url, MADB_CORE: '0x' + '44'.repeat(20), MADB_USDC: token, MADB_FROM_BLOCK: '0' },
        stderr: 'ignore',
      }));
      try {
        const res = await c.callTool({ name: 'madb_list_open_bounties', arguments: { limit: 5 } });
        expect(res.isError).not.toBe(true);
        const body = JSON.parse((res.content as { text: string }[])[0]!.text);
        expect(body).toMatchObject({ count: 0, bounties: [] });
        expect(body.v3.status).toBe('ok');
        expect(body.v3.count).toBe(1);
        expect(body.v3.bounties[0]).toMatchObject({ id: '1', core_version: 'v3', state: 'Open' });
        expect(body.bounties.some((x: any) => x.core_version === 'v3')).toBe(false);
      } finally {
        await c.close();
      }
    }, 60000);
  });
});
