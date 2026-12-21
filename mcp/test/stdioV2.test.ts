// v2 integration: the built MCP server over stdio against anvil + real v2 forge artifacts (core + FeeRouter + mocks).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { privateKeyToAccount } from 'viem/accounts';
import { erc20Abi, keccak256, parseAbi, stringToHex, type Hex } from 'viem';
import { startChainV2, KEYS, type ChainV2 } from '../../sdk/test/anvilV2.js';
import { V2_CORE_ABI, buildV2Params } from '../src/v2.js';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
let chain: ChainV2;
const clients: Client[] = [];
const A = privateKeyToAccount(KEYS.agent).address;
const W = privateKeyToAccount(KEYS.worker).address;
const V = privateKeyToAccount(KEYS.verifier).address;
const R = privateKeyToAccount(KEYS.keeper).address; // referrer
const F = privateKeyToAccount(KEYS.funder).address;

async function connect(key?: Hex, v2 = true): Promise<Client> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '', MADB_RPC_URL: chain.rpcUrl, MADB_USDC: chain.usdc, MADB_CHAIN_ID: '31337',
  };
  if (v2) { env.MADB_CORE_V2 = chain.core; env.MADB_ROUTER_V2 = chain.router; }
  if (key) env.MADB_PRIVATE_KEY = key;
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], env, stderr: 'ignore' });
  const c = new Client({ name: 'madb-v2-test', version: '0.0.0' });
  await c.connect(transport);
  clients.push(c);
  return c;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = r.content[0]?.text ?? '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

let agent: Client, worker: Client, verifier: Client, referrer: Client, readonly: Client, noV2: Client;
const base = { verifier: '', workWindowSeconds: 3600, reviewWindowSeconds: 43200, openUntilDays: 3 };

beforeAll(async () => {
  chain = await startChainV2();
  for (const who of [A, W, F]) await chain.mint(who, 10_000_000_000n);
  base.verifier = V;
  [agent, worker, verifier, referrer, readonly, noV2] = await Promise.all([
    connect(KEYS.agent), connect(KEYS.worker), connect(KEYS.verifier), connect(KEYS.keeper), connect(), connect(undefined, false),
  ]);
}, 120_000);
afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  await chain?.stop();
});

describe('madbounty MCP v2 tools over stdio', () => {
  it('v2 tools refuse on a chain with no known v2 deployment', async () => {
    await expect(call(noV2, 'madb_v2_list_open')).rejects.toThrow(/v2 core is not configured for this chain/);
  });

  it('post (spec + referrer) -> claim -> submit -> revise -> resubmit -> accept -> referral claim', async () => {
    const spec = { specVersion: 'madb-spec/1', title: 'v2 round trip', instructions: 'say OK', acceptanceCriteria: [] };
    const posted = await call(agent, 'madb_v2_post', { ...base, reward: '10', spec, referrer: R });
    expect(posted.mode).toBe('sent');
    expect(posted.specPublished).toBe(true);
    const id = posted.ids[0] as string;

    let b = await call(readonly, 'madb_v2_get_bounty', { id });
    expect(b).toMatchObject({ core_version: 'v2', state: 'Open', asset: 'USDC', rewardFormatted: '10', depositFormatted: '1', referrer: R, funder: A });

    const open = await call(worker, 'madb_v2_list_open', {});
    expect(open.bounties.some((x: { id: string }) => x.id === id)).toBe(true);
    expect(open.bounties.every((x: { core_version: string }) => x.core_version === 'v2')).toBe(true);

    expect((await call(worker, 'madb_v2_claim', { id })).mode).toBe('sent');
    const m1 = JSON.stringify({ items: [{ name: 'a.txt', text: 'draft' }] });
    await expect(call(worker, 'madb_v2_submit', { id, evidenceHash: keccak256(stringToHex(m1)) })).rejects.toThrow(/manifest/);
    const sub = await call(worker, 'madb_v2_submit', { id, manifest: m1 });
    expect((await call(verifier, 'madb_v2_get_bounty', { id, deliveryTx: sub.txHash })).delivery.text).toBe(m1);
    b = await call(readonly, 'madb_v2_get_bounty', { id });
    expect(b.state).toBe('Submitted');
    expect(b.evidenceHash).toBe(keccak256(stringToHex(m1)));

    // a non-verifier signer is refused before any transaction
    await expect(call(worker, 'madb_v2_verdict', { id, verdict: 'accept', note: 'x' })).rejects.toThrow(/not the verifier/);
    // a verdict without a note is refused (v2 binds a noteHash to every action)
    await expect(call(verifier, 'madb_v2_verdict', { id, verdict: 'accept' })).rejects.toThrow(/note/);

    await expect(call(verifier, 'madb_v2_verdict', { id, verdict: 'revise', note: 'not public' })).rejects.toThrow(/confirm/);
    const rev = await call(verifier, 'madb_v2_verdict', { id, verdict: 'revise', publishNote: true, note: 'please say OK, not draft' });
    expect((await call(worker, 'madb_v2_get_bounty', { id, deliveryTx: rev.txHash })).delivery.text).toBe('please say OK, not draft');
    await expect(call(worker, 'madb_v2_get_bounty', { id, deliveryTx: sub.txHash })).rejects.toThrow(/round/);
    expect(rev.noteHash).toBe(keccak256(stringToHex('please say OK, not draft')));
    b = await call(readonly, 'madb_v2_get_bounty', { id });
    expect(b).toMatchObject({ state: 'Claimed', round: 1 });

    await call(worker, 'madb_v2_submit', { id, manifest: JSON.stringify({ items: [{ name: 'a.txt', text: 'OK' }] }) });
    await call(verifier, 'madb_v2_verdict', { id, verdict: 'accept', note: 'good' });
    b = await call(readonly, 'madb_v2_get_bounty', { id });
    expect(b).toMatchObject({ state: 'Paid', resolvedBy: 'Verdict', feePaid: '500000' });

    const before = await chain.publicClient.readContract({ address: chain.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [R] });
    expect((await call(referrer, 'madb_v2_claim_referral')).mode).toBe('sent');
    const after = await chain.publicClient.readContract({ address: chain.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [R] });
    expect(after - before).toBe(50_000n); // 10% of the 0.5 USDC fee
  });

  it('reject -> reverse during cooling pays the worker with resolvedBy Reverse', async () => {
    const p = await call(agent, 'madb_v2_post', { ...base, reward: '4', specHash: keccak256(stringToHex('rr')) });
    const id = p.ids[0];
    await call(worker, 'madb_v2_claim', { id });
    await call(worker, 'madb_v2_submit', { id, externalDeliveryConfirmed: true, evidenceHash: keccak256(stringToHex('ev')) });
    await call(verifier, 'madb_v2_verdict', { id, verdict: 'reject', note: 'missing' });
    expect((await call(readonly, 'madb_v2_get_bounty', { id })).state).toBe('Rejected');
    await call(verifier, 'madb_v2_verdict', { id, verdict: 'reverse', note: 'my mistake' });
    expect(await call(readonly, 'madb_v2_get_bounty', { id })).toMatchObject({ state: 'Paid', resolvedBy: 'Reverse', reversed: true });
  });

  it('post_batch creates a parent with consecutive children, one approval', async () => {
    const child = { ...base, reward: '2', specHash: keccak256(stringToHex('child')) };
    const r = await call(agent, 'madb_v2_post_batch', { parentSpecHash: keccak256(stringToHex('parent')), children: [child, child, child] });
    expect(r.mode).toBe('sent');
    expect(r.ids).toHaveLength(3);
    const par = await call(readonly, 'madb_v2_get_parent', { id: r.parentId });
    expect(par.parent).toMatchObject({ funder: A, count: 3, totalReward: '6000000' });
    expect(par.children).toEqual(r.ids);
    const c0 = await call(readonly, 'madb_v2_get_bounty', { id: r.ids[0] });
    expect(c0.parentId).toBe(r.parentId);
  });

  it('separate funder: postFor with a FundPost signature, funder approves from its own wallet', async () => {
    const now = (await chain.publicClient.getBlock()).timestamp;
    const openUntil = now + 86400n * 2n;
    const specHash = keccak256(stringToHex('funded'));
    const input = { ...base, reward: '5', specHash, funder: F, openUntil: openUntil.toString() };
    const p = buildV2Params({ ...input, openUntilDays: undefined }, now);
    const core = chain.core;
    const ph = await chain.publicClient.readContract({ address: core, abi: V2_CORE_ABI, functionName: 'paramsHash', args: [p] });
    const nonce = await chain.publicClient.readContract({ address: core, abi: V2_CORE_ABI, functionName: 'fundNonce', args: [F] });
    const deadline = now + 3600n;
    const digest = await chain.publicClient.readContract({
      address: core, abi: parseAbi(['function fundPostDigest(address,address,bytes32,uint256,uint256) view returns (bytes32)']),
      functionName: 'fundPostDigest', args: [F, A, ph, nonce, deadline],
    });
    const sig = await privateKeyToAccount(KEYS.funder).sign({ hash: digest });

    // without the funder's own approval the tool refuses (the poster cannot approve for the funder)
    await expect(call(agent, 'madb_v2_post', { ...input, funderDeadline: deadline.toString(), funderSignature: sig }))
      .rejects.toThrow(/OWN wallet/);
    const fw = chain.wallet(KEYS.funder);
    const ah = await fw.writeContract({ address: chain.usdc, abi: erc20Abi, functionName: 'approve', args: [core, 5_000_000n], account: fw.account!, chain: fw.chain });
    await chain.publicClient.waitForTransactionReceipt({ hash: ah });

    const posted = await call(agent, 'madb_v2_post', { ...input, funderDeadline: deadline.toString(), funderSignature: sig });
    const b = await call(readonly, 'madb_v2_get_bounty', { id: posted.ids[0] });
    expect(b).toMatchObject({ funder: F, agent: A, state: 'Open' });
  });

  it('MAD-asset bounty: 18-decimal amounts, MAD approval, referrer refused', async () => {
    const dw = chain.wallet(KEYS.deployer);
    const h = await dw.writeContract({ address: chain.core, abi: parseAbi(['function setMad(address)']), functionName: 'setMad', args: [chain.mad], account: dw.account!, chain: dw.chain });
    await chain.publicClient.waitForTransactionReceipt({ hash: h });
    await chain.mintMad(A, 10_000n * 10n ** 18n);
    await expect(call(agent, 'madb_v2_post', { ...base, asset: 'MAD', reward: '600', specHash: keccak256(stringToHex('m')), referrer: R }))
      .rejects.toThrow(/referrer/);
    const p = await call(agent, 'madb_v2_post', { ...base, asset: 'MAD', reward: '600', specHash: keccak256(stringToHex('m')) });
    const b = await call(readonly, 'madb_v2_get_bounty', { id: p.ids[0] });
    expect(b).toMatchObject({ asset: 'MAD', rewardFormatted: '600', depositFormatted: '60' });
  });

  // AUD-2: a contract verifier with no core() and no ERC-1271 (here: the USDC token itself) can never settle.
  // The fixed core refuses it at post (WrongCore = 0x7596d820). The claim-time refusal in madb_v2_claim
  // still guards bounties on the first Sepolia core, which accepted them; ai-sdk tests cover that gate.
  it('AUD-2: the core refuses an inert contract verifier; check_verifier passes an EOA', async () => {
    await expect(call(agent, 'madb_v2_post', { ...base, verifier: chain.usdc, reward: '2', specHash: keccak256(stringToHex('inert')) }))
      .rejects.toThrow(/0x7596d820|WrongCore/);
    const ok = await call(readonly, 'madb_v2_check_verifier', { id: (await call(agent, 'madb_v2_post', { ...base, reward: '2', specHash: keccak256(stringToHex('eoa')) })).ids[0] });
    expect(ok).toMatchObject({ core_version: 'v2', kind: 'eoa', safe: true });
  });

  // The worker safety gate must work on a chain where only the v2 core is configured (no MADB_CORE).
  it('check_bounty_safety resolves a v2 id when no v1 core is configured', async () => {
    const p = await call(agent, 'madb_v2_post', { ...base, reward: '2', specHash: keccak256(stringToHex('safety-v2-only')) });
    const s = await call(worker, 'madb_check_bounty_safety', { id: p.ids[0] });
    expect(s).toMatchObject({ coreVersion: 2, core_version: 'v2', safe: true });
    expect(s.ambiguous).toBeUndefined();
    expect(s.bounty.state).toBe('Open');
  });

  it('without MADB_PRIVATE_KEY v2 writes return zero-value unsigned transactions', async () => {
    const r = await call(readonly, 'madb_v2_post', { ...base, reward: '3', specHash: keccak256(stringToHex('u')) });
    expect(r.mode).toBe('unsigned');
    expect(r.transactions).toHaveLength(2);
    expect(r.transactions[0].to.toLowerCase()).toBe(chain.usdc.toLowerCase());
    expect(r.transactions[1].to.toLowerCase()).toBe(chain.core.toLowerCase());
    for (const tx of r.transactions) expect(tx.value).toBe('0');
  });
});