// Integration: the app's v2 reader/writer against the REAL compiled MADBountyCoreV2 + FeeRouter + PanelVerifierV2 on a
// local anvil (chain id 84532 so CHAINS config applies). Uses anvil's public dev keys only. Skips without anvil/out/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, parseAbi, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { createReaderV2 } from '../src/chain/readsV2';
import { createWriterV2 } from '../src/chain/writesV2';
import { buildPostParamsV2, buildSpecJsonV2, deriveV2, type PostCtxV2 } from '../src/model/postFormV2';
import { defaultForm } from '../src/model/postForm';
import { availableActions } from '../src/model/actions';
import { outcomeOf } from '../src/model/outcome';
import type { V2Deployment } from '../src/config';
import type { PostFormState } from '../src/types';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ANVIL = join(homedir(), '.foundry/bin/anvil');
const art = (rel: string) => JSON.parse(readFileSync(join(REPO, 'out', rel), 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
const ARTS = ['MADBountyCoreV2.sol/MADBountyCoreV2.json', 'FeeRouter.sol/FeeRouter.json', 'PanelVerifierV2.sol/PanelVerifierV2.json', 'MADBountyCore.t.sol/MockUSDC.json', 'CoreV2.t.sol/GenesisStub.json'];
const ready = existsSync(ANVIL) && ARTS.every((a) => existsSync(join(REPO, 'out', a)));

// anvil default mnemonic accounts 0..5 (public test keys)
const K = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  agent: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  worker: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  funder: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  referrer: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  ops: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
} as const;
const acct = (k: keyof typeof K) => privateKeyToAccount(K[k] as Hex);
const usdcAbi = parseAbi(['function mint(address,uint256)', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)']);
const routerAbi = parseAbi(['function setCore(address)', 'function referralOwed(address) view returns (uint256)']);

function freePort(): Promise<number> {
  return new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => res(typeof a === 'object' && a ? a.port : 0)); }); s.on('error', rej); });
}

test('v2 app chain layer against the real v2 core on anvil', { skip: !ready && 'needs ~/.foundry/bin/anvil and forge build artifacts', timeout: 120_000 }, async (t) => {
  const port = await freePort();
  // NOTE: --disable-code-size-limit because MADBountyCoreV2 runtime (via_ir, runs=200) is 25,452 B > EIP-170's 24,576 B.
  // That is a Phase-6 deploy blocker owned by src/v2 (Base enforces EIP-170); this test only exercises the app layer.
  const proc: ChildProcess = spawn(ANVIL, ['--port', String(port), '--chain-id', '84532', '--silent', '--disable-code-size-limit'], { stdio: 'ignore' });
  t.after(() => proc.kill('SIGKILL'));
  const rpc = `http://127.0.0.1:${port}`;
  const pc = createPublicClient({ chain: baseSepolia, transport: http(rpc) }) as PublicClient;
  for (let i = 0; i < 50; i++) { try { await pc.getBlockNumber(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const wc = (k: keyof typeof K) => createWalletClient({ account: acct(k), chain: baseSepolia, transport: http(rpc) });
  const deploy = async (rel: string, args: unknown[] = []) => {
    const a = art(rel);
    const hash = await wc('deployer').deployContract({ abi: a.abi, bytecode: a.bytecode.object, args } as never);
    return (await pc.waitForTransactionReceipt({ hash })).contractAddress as Address;
  };
  const send = async (k: keyof typeof K, to: Address, abi: Abi, functionName: string, args: unknown[]) =>
    pc.waitForTransactionReceipt({ hash: await wc(k).writeContract({ address: to, abi, functionName, args } as never) });

  const usdc = await deploy(ARTS[3]!);
  const genesis = await deploy(ARTS[4]!);
  const router = await deploy(ARTS[1]!, [usdc, acct('ops').address, [], genesis]);
  const core = await deploy(ARTS[0]!, [usdc, router, acct('ops').address, 'https://madbounty.org/manual/v2.txt', `0x${'ab'.repeat(32)}`]);
  await send('deployer', router, routerAbi as Abi, 'setCore', [core]);
  const panel = await deploy(ARTS[2]!, [core]);
  for (const k of ['agent', 'worker', 'funder'] as const) await send('deployer', usdc, usdcAbi as Abi, 'mint', [acct(k).address, 1_000_000_000n]);

  const deployment: V2Deployment = { core, deployBlock: 0n, usdc, adapters: { panel, onchainCheck: panel, hashReveal: panel } };
  const reader = createReaderV2(84532, { publicClient: pc, deployment });
  const writer = (k: keyof typeof K) => createWriterV2({ chainId: 84532, walletClient: wc(k), account: acct(k), reader });
  const now = async () => Number((await pc.getBlock()).timestamp);

  const base = (over: Partial<PostFormState>): PostFormState => ({
    ...defaultForm(), coreVersion: 2, title: 'Anvil v2 bounty', instructions: 'Do the thing and submit a link.',
    criteria: ['It works'], evidenceFormat: 'link | text/uri-list', rewardUsdc: '20', reviewWindowHours: 24, ...over,
  });
  const ctxFor = async (me: Address): Promise<PostCtxV2> => ({ me, feeBps: await reader.feeBps(), now: await now(), adapters: deployment.adapters, madEnabled: !!(await reader.mad()) });

  await t.test('post (self verifier, referrer) → claim → submit → accept, all read back through readsV2', async () => {
    const ctx = await ctxFor(acct('agent').address);
    const f = base({ referrer: acct('referrer').address });
    assert.equal(deriveV2(f, ctx).ok, true);
    const posted = await writer('agent').post(buildPostParamsV2(f, ctx), buildSpecJsonV2(f, ctx));
    const v = await reader.getBountyView(posted.id);
    assert.equal(v.coreVersion, 2);
    assert.equal(v.spec.kind, 'verified', 'spec bytes appended and hash-verified');
    assert.equal(v.title, 'Anvil v2 bounty');
    assert.equal(v.bounty.deposit, 2_000_000n, '10% deposit');
    assert.equal(v.bounty.rejectMode, 'Burn');
    assert.equal(v.v2!.asset, 'USDC');
    assert.equal(v.v2!.referrer, acct('referrer').address);
    assert.equal(v.v2!.funder, acct('agent').address);
    assert.equal(v.verifierKind, 'self');
    assert.equal(v.vaultBalance, 20_000_000n);
    const list = await reader.listBounties();
    assert.ok(list.some((b) => b.id === posted.id && b.coreVersion === 2));

    await writer('worker').claim(posted.id);
    await writer('worker').submit(posted.id, 'public:' + JSON.stringify({url:'https://example.com/done'}));
    const sub = await reader.getBountyView(posted.id);
    assert.equal(sub.bounty.state, 'Submitted');
    assert.equal(sub.v2!.everSubmitted, true);
    const acc = availableActions(sub, acct('agent').address, await now()).find((a) => a.id === 'accept')!;
    assert.equal(acc.enabled, true);
    await writer('agent').settle(posted.id, true);
    const paid = await reader.getBountyView(posted.id);
    assert.equal(paid.bounty.state, 'Paid');
    assert.equal(paid.v2!.resolvedBy, 'Verdict');
    assert.equal(outcomeOf(paid.timeline).path, 'accept');
    // The capped router hook can run out of gas on cold router storage (core then marks the fee unbooked and
    // anyone may bookFee — decision D-1/RT2 H-4b). Book it if needed, then the referrer holds exactly 10% of the fee.
    const coreRd = parseAbi(['function unbookedFee(uint256) view returns (uint256)', 'function bookFee(uint256)']);
    const unbooked = (await pc.readContract({ address: core, abi: coreRd, functionName: 'unbookedFee', args: [posted.id] })) as bigint;
    if (unbooked > 0n) await send('agent', core, coreRd as Abi, 'bookFee', [posted.id]);
    t.diagnostic(`router hook booked in-tx: ${unbooked === 0n}`);
    assert.equal(await pc.readContract({ address: router, abi: routerAbi, functionName: 'referralOwed', args: [acct('referrer').address] }), 100_000n, 'referrer = 10% of the 1.00 USDC fee');
  });

  await t.test('postFor: a separate funder signs FundPost; reward pulled from the funder; funder may cancel', async () => {
    const ctx = await ctxFor(acct('agent').address);
    const f = base({ funder: acct('funder').address, title: 'Funded by principal' });
    const d = deriveV2(f, ctx);
    assert.equal(d.ok && d.needsFunderSig, true);
    const p = buildPostParamsV2(f, ctx);
    const w = writer('agent');
    const deadline = BigInt(ctx.now + 3600);
    const td = await w.fundPostRequest(p, deadline);
    const sig = await wc('funder').signTypedData(td as never);
    await send('funder', usdc, usdcAbi as Abi, 'approve', [core, p.reward]);
    const before = (await pc.readContract({ address: usdc, abi: usdcAbi, functionName: 'balanceOf', args: [acct('funder').address] })) as bigint;
    await assert.rejects(w.postFor(p, buildSpecJsonV2(f, ctx), deadline, (sig.slice(0, -2) + (sig.endsWith('1b') ? '1c' : '1b')) as Hex), /signature/i, 'a tampered sig is refused before gas');
    const r = await w.postFor(p, buildSpecJsonV2(f, ctx), deadline, sig);
    const after = (await pc.readContract({ address: usdc, abi: usdcAbi, functionName: 'balanceOf', args: [acct('funder').address] })) as bigint;
    assert.equal(before - after, 20_000_000n);
    const v = await reader.getBountyView(r.id);
    assert.equal(v.v2!.funder, acct('funder').address);
    assert.equal(v.bounty.agent, acct('agent').address);
    assert.equal(availableActions(v, acct('funder').address, await now()).find((a) => a.id === 'cancel')!.enabled, true);
    await writer('funder').cancel(r.id);
    assert.equal((await reader.getBountyView(r.id)).bounty.state, 'Cancelled');
  });

  await t.test('Panel adapter verifierInit is accepted by the real PanelVerifierV2 (ladder)', async () => {
    const ctx = await ctxFor(acct('agent').address);
    const f = base({ title: 'Panel ladder', reviewWindowHours: 24, verifier: { kind: 'fallback', signers: [acct('referrer').address, acct('ops').address], stepSeconds: 6 * 3600 } });
    assert.equal(deriveV2(f, ctx).ok, true);
    const r = await writer('agent').post(buildPostParamsV2(f, ctx), buildSpecJsonV2(f, ctx));
    const v = await reader.getBountyView(r.id);
    assert.equal(v.verifierKind, 'multi');
    assert.equal(v.bounty.verifier.toLowerCase(), panel.toLowerCase());
    const cfg = await pc.readContract({ address: panel, abi: parseAbi(['function config(uint256) view returns (address[], uint8, address[], uint32)']), functionName: 'config', args: [r.id] });
    const lc = (x: unknown): unknown => (typeof x === 'string' ? x.toLowerCase() : Array.isArray(x) ? x.map(lc) : x);
    assert.deepEqual(lc(cfg), lc([[acct('referrer').address], 1, [acct('ops').address], 21600]));
  });
});
