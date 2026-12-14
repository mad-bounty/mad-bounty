// Regression: madb_check_bounty_safety must not lie about v2.
//
// Base mainnet today: v1 core nextId 47, v2 core nextId 53, so ids 1..46 exist on BOTH cores and
// ids 47..52 exist only on v2. The tool used to be v1-only and hardcoded core_version 'v1', so every
// one of the 10 open v2 bounties came back safe=false (NOT_FOUND for 47..52, NOT_OPEN for 43..46 where
// the v1 twin is Paid) while madb_v2_claim tells agents to refuse when safe=false.
//
// This suite seeds exactly that layout on one anvil chain (both cores) and pins the five required
// behaviours from docs/DISCOVERY-SPEC.md "L1 — MCP safety must not lie about v2".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { keccak256, stringToHex } from 'viem';
import { startDualChain, seedLiveShapedLayout, sdkClients, KEYS, V, type DualChain } from './dualChain.js';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
let chain: DualChain;
const clients: Client[] = [];
let readonly: Client;

async function connect(): Promise<Client> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    MADB_RPC_URL: chain.rpcUrl,
    MADB_CHAIN_ID: '31337',
    MADB_CORE: chain.v1Core,
    MADB_CORE_V2: chain.v2Core,
    MADB_ROUTER_V2: chain.router,
    MADB_USDC: chain.usdc,
    MADB_KNOWN_VERIFIERS: V,
  };
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], env, stderr: 'ignore' });
  const c = new Client({ name: 'madb-safety-coreversion', version: '0.0.0' });
  await c.connect(transport);
  clients.push(c);
  return c;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await readonly.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = r.content[0]?.text ?? '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

const codes = (r: { warnings: { code: string }[] }) => r.warnings.map((w) => w.code);
const danger = (r: { warnings: { severity: string; code: string }[] }) =>
  r.warnings.filter((w) => w.severity === 'DANGER').map((w) => w.code);

beforeAll(async () => {
  chain = await startDualChain();
  await seedLiveShapedLayout(chain);
  readonly = await connect();
}, 300_000);

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  await chain?.stop();
});

describe('madb_check_bounty_safety across colliding cores', () => {
  // (a) id 52 exists only on v2 (v1 nextId is 47). Omitted coreVersion must resolve to v2, not NOT_FOUND.
  it('id 52, no coreVersion -> resolves to v2 and is safe', async () => {
    const r = await call('madb_check_bounty_safety', { id: 52 });
    expect(r.safe).toBe(true);
    expect(danger(r)).toEqual([]);
    expect(r.coreVersion).toBe(2);
    expect(r.core_version).toBe('v2');
    expect(codes(r)).not.toContain('NOT_FOUND');
    expect(r.bounty.state).toBe('Open');
  });

  // (b) explicit coreVersion 2 on an id that also exists on v1 (as Paid) must read the v2 record.
  it('id 43 with coreVersion 2 -> v2 Open, safe', async () => {
    const r = await call('madb_check_bounty_safety', { id: 43, coreVersion: 2 });
    expect(r.safe).toBe(true);
    expect(r.coreVersion).toBe(2);
    expect(r.core_version).toBe('v2');
    expect(r.bounty.state).toBe('Open');
  });

  // (c) id 43 on both cores with different states -> ambiguous, naming both cores and states. Never prefer v1.
  it('id 43, no coreVersion -> ambiguous and names both cores/states', async () => {
    const r = await call('madb_check_bounty_safety', { id: 43 });
    expect(r.ambiguous).toBe(true);
    expect(r.safe).toBe(false);
    const msg = r.warnings.map((w: { message: string }) => w.message).join(' ');
    expect(msg).toMatch(/v1/i);
    expect(msg).toMatch(/v2/i);
    expect(msg).toMatch(/Paid/);
    expect(msg).toMatch(/Open/);
    expect(msg).toMatch(/coreVersion/);
    expect(r.candidates.v1.state).toBe('Paid');
    expect(r.candidates.v2.state).toBe('Open');
  });

  // (d) explicit coreVersion 1 must keep the v1 verdict and the unchanged v1 code NOT_OPEN.
  it('id 43 with coreVersion 1 -> v1 Paid, DANGER NOT_OPEN', async () => {
    const r = await call('madb_check_bounty_safety', { id: 43, coreVersion: 1 });
    expect(r.coreVersion).toBe(1);
    expect(r.core_version).toBe('v1');
    expect(r.safe).toBe(false);
    expect(danger(r)).toContain('NOT_OPEN');
    expect(r.bounty.state).toBe('Paid');
  });

  // (e) an id on neither core -> NOT_FOUND, message naming both cores.
  it('id 9999 -> DANGER NOT_FOUND on both cores', async () => {
    const r = await call('madb_check_bounty_safety', { id: 9999 });
    expect(r.safe).toBe(false);
    expect(danger(r)).toContain('NOT_FOUND');
    const msg = r.warnings.map((w: { message: string }) => w.message).join(' ');
    expect(msg).toMatch(/v1/i);
    expect(msg).toMatch(/v2/i);
  });

  // Guard: the v1 path must still return the old v1 report shape and codes when the core is named.
  it('id 1 with coreVersion 1 still reports the v1 record and v1 codes', async () => {
    const r = await call('madb_check_bounty_safety', { id: 1, coreVersion: 1 });
    expect(r.coreVersion).toBe(1);
    expect(r.core_version).toBe('v1');
    expect(r.safe).toBe(true);
    expect(codes(r)).toContain('REJECT_OUTCOME');
    expect(r.bounty.rejectMode).toBeDefined();
    expect(r.economics.depositAtRisk).toBe('1');
  });

  // v2-only hazard: the verdict must also come from v2 time state, incl. hardDeadline (C4).
  // Runs last: it advances the chain clock past one bounty's hardDeadline.
  it('v2 hardDeadline passed is DANGER HARD_DEADLINE_PASSED', async () => {
    const { v2 } = sdkClients(chain);
    const now = (await chain.publicClient.getBlock({ blockTag: 'latest' })).timestamp;
    const posted = await v2(KEYS.agent).post({
      verifier: V, reward: 2_000_000n, workWindow: 3600, reviewWindow: 43200,
      openUntil: now + 7n * 86400n, specHash: keccak256(stringToHex('hard-deadline')),
    });
    const id = posted.id;
    await v2(KEYS.worker).claim(id);
    // hardDeadline = claim + work + 3*(work + review) = claim + 1h + 39h = claim + 40h.
    await chain.increaseTime(41 * 3600);
    const r = await call('madb_check_bounty_safety', { id: String(id), coreVersion: 2 });
    expect(r.coreVersion).toBe(2);
    expect(r.safe).toBe(false);
    expect(danger(r)).toContain('HARD_DEADLINE_PASSED');
    expect(r.bounty.state).toBe('Claimed');
  });
});
