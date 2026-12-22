/**
 * v3 tools against the REAL MADBountyCoreV3 + MockTokenV3 bytecode on a local anvil (forge
 * artifacts in ../../out). Proves the opt-in tools work end to end: post plan → claim →
 * submit → review accept → credit → withdraw, plus list, terms and log replay.
 * Skips when anvil or the artifacts are missing. Uses anvil's public test keys only; no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient, createWalletClient, getAddress, http, keccak256, stringToHex,
  type Address, type Hex, type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { madBountyTools, type MadBountyV3Options } from '../src/index.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ANVIL = process.env.ANVIL_BIN ?? join(homedir(), '.foundry', 'bin', 'anvil');
const ART = (rel: string) => join(REPO, 'out', rel);
const CORE_ART = 'MADBountyCoreV3.sol/MADBountyCoreV3.json';
const TOKEN_ART = 'MADBountyCoreV3.t.sol/MockTokenV3.json';
const available = existsSync(ANVIL) && existsSync(ART(CORE_ART)) && existsSync(ART(TOKEN_ART));
const PORT = 8671;

// anvil default mnemonic accounts 0..3 (public test keys)
const K = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  poster: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  worker: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  fee: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
} as const satisfies Record<string, Hex>;
const A = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, privateKeyToAccount(v).address])) as Record<keyof typeof K, Address>;
const ctx = { toolCallId: 'v3-anvil', messages: [] } as never;

let proc: ChildProcess;
let rpc: string;
let pc: PublicClient;
let core: Address;
let token: Address;
let pins: Omit<MadBountyV3Options, 'sender'>;
let posterTools: ReturnType<typeof madBountyTools>;
let workerTools: ReturnType<typeof madBountyTools>;

const wallet = (k: Hex) => createWalletClient({ chain: foundry, transport: http(rpc), account: privateKeyToAccount(k) });

async function send(k: Hex, t: { to: Address; data: Hex; value?: bigint | string }) {
  // tool results carry every integer as a decimal string, including value: '0'
  const value = t.value === undefined ? 0n : BigInt(t.value);
  const hash = await wallet(k).sendTransaction({ to: t.to, data: t.data, value, chain: foundry });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`tx reverted: ${hash}`);
  return r;
}
/** Call a tool the way the AI SDK does: schema-validated input, then execute. */
async function run<T = any>(t: any, input: unknown): Promise<T> {
  return (await t.execute(input, ctx)) as T;
}

describe.skipIf(!available)('v3 tools on anvil (real MADBountyCoreV3 bytecode)', () => {
  beforeAll(async () => {
    const port = await new Promise<number>((res) => {
      const s = createServer();
      s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => res(typeof a === 'object' && a ? a.port : 0)); });
    });
    proc = spawn(ANVIL, ['--port', String(port), '--chain-id', '31337', '--silent'], { stdio: 'ignore' });
    rpc = `http://127.0.0.1:${port}`;
    pc = createPublicClient({ chain: foundry, transport: http(rpc), pollingInterval: 30 }) as PublicClient;
    for (let i = 0; ; i++) { try { await pc.getChainId(); break; } catch { if (i > 100) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 100)); } }

    const dep = wallet(K.deployer);
    const deploy = async (rel: string, args: unknown[]) => {
      const j = JSON.parse(readFileSync(ART(rel), 'utf8'));
      const hash = await dep.deployContract({ abi: j.abi, bytecode: j.bytecode.object, args: args as never, chain: foundry });
      return getAddress((await pc.waitForTransactionReceipt({ hash })).contractAddress!) as Address;
    };
    token = await deploy(TOKEN_ART, []);
    core = await deploy(CORE_ART, [token, A.fee]);
    const tokAbi = JSON.parse(readFileSync(ART(TOKEN_ART), 'utf8')).abi;
    for (const who of [A.poster, A.worker]) {
      await pc.waitForTransactionReceipt({
        hash: await dep.writeContract({ address: token, abi: tokAbi, functionName: 'mint', args: [who, 100_000n], chain: foundry }),
      });
    }
    pins = {
      chainId: foundry.id, core, token,
      runtimeCodeHash: keccak256((await pc.getCode({ address: core }))!) as Hex,
      publicClient: pc,
    };
    posterTools = madBountyTools({ v3: { ...pins, sender: A.poster } });
    workerTools = madBountyTools({ v3: { ...pins, sender: A.worker } });
  }, 60_000);

  afterAll(() => { proc?.kill('SIGTERM'); });

  let termsHash: Hex, evidenceHash: Hex;

  it('post: unsigned plan with exact approval; list and terms read it back as decimal strings', async () => {
    const now = (await pc.getBlock()).timestamp;
    const spec = stringToHex('deliver result');
    const plan = await run(posterTools.preparePlanV3, {
      action: 'post', acknowledgePublic: true,
      // an attempted override must be ignored: the sender comes from the host pins only
      from: A.worker,
      params: {
        reward: '100', tip: '5', workWindow: 86400, reviewWindow: 86400,
        openUntil: (now + 3600n).toString(), spec, mode: 'MAD',
      },
    });
    expect(plan.from).toBe(A.poster);
    expect(plan.acknowledgedPublic).toBe(true);
    expect(plan.transaction.to).toBe(core);
    expect(plan.transaction.value).toBe('0');
    expect(plan.approval.to).toBe(token);
    expect(plan.approval.amount).toBe('105');
    expect(plan.approval.spender).toBe(core);
    // BigInt is gone from the tool result: every integer is a decimal string.
    expect(JSON.stringify(plan)).not.toMatch(/\d+n\b/);

    await send(K.poster, plan.approval);
    await send(K.poster, plan.transaction);

    const list = await run(workerTools.listBountiesV3, { first: '1', limit: 10 });
    expect(list.count).toBe(1);
    expect(list.bounties[0].id).toBe('1');
    expect(list.bounties[0].reward).toBe('100');
    expect(list.bounties[0].state).toBe(1);
    expect(list.bounties[0].specHash).toBe(keccak256(spec));

    const terms = await run(workerTools.getTermsV3, { id: '1' });
    termsHash = terms.termsHash;
    expect(termsHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(terms.mode).toBe(0);
    expect(terms.poster).toBe(A.poster);
    expect(terms.tip).toBe('5');
    expect(terms.round).toBe(0);
    expect(terms.workWindow).toBe(86400);
  });

  it('claim, submit, replay evidence, accept and credit', async () => {
    const claim = await run(workerTools.preparePlanV3, { action: 'claim', id: '1', termsHash, acknowledgePublic: true });
    expect(claim.approval.amount).toBe('100');
    await send(K.worker, claim.approval);
    await send(K.worker, claim.transaction);

    const body = stringToHex('final deliverable');
    const submit = await run(workerTools.preparePlanV3, {
      action: 'submit', id: '1', round: 0, acknowledgePublic: true, delivery: { body },
    });
    expect(submit.approval).toBeUndefined();
    await send(K.worker, submit.transaction);

    const replay = await run(workerTools.replayV3, { id: '1', fromBlock: '0' });
    expect(replay.found).toBe(true);
    expect(replay.integrity.stateReconciled).toBe(true);
    expect(replay.evidence).toHaveLength(1);
    expect(replay.evidence[0].inline).toBe(true);
    expect(replay.evidence[0].bodyText).toBe('final deliverable');
    expect(replay.revisions).toEqual([]);
    expect(replay.bounty.round).toBe(0);
    evidenceHash = replay.bounty.evidenceHash;

    const review = await run(posterTools.preparePlanV3, {
      action: 'review', id: '1', round: 0, evidenceHash, accepted: true,
      feedback: stringToHex('accepted'), acknowledgePublic: true,
    });
    await send(K.poster, review.transaction);

    // MAD acceptance credits R - fee + D = 100 - 5 + 100
    const credit = await run(workerTools.getCreditV3, { id: '1', account: A.worker });
    expect(credit.credit).toBe('195');
    expect(credit.withdrawable).toBe(true);
  });

  it('withdraw plan empties the credit', async () => {
    const plan = await run(workerTools.preparePlanV3, { action: 'withdraw', id: '1', acknowledgePublic: true });
    await send(K.worker, plan.transaction);
    const after = await run(workerTools.getCreditV3, { id: '1', account: A.worker });
    expect(after.credit).toBe('0');
    expect(after.withdrawable).toBe(false);
  });
});
