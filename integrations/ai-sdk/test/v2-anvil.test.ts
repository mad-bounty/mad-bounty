/**
 * v2 tools against the REAL MADBountyCoreV2 + FeeRouter bytecode on a local anvil (forge artifacts in ../../out).
 * Proves the tool calldata executes: post (referrer), postFor (funder typed-data signature), postBatch,
 * claim, submit, 3 revisions, accept → referral booked, reject → burn path, paramsHash parity with the core.
 * Skips when anvil or the artifacts are missing. Test keys are anvil's public default mnemonic keys.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient, createTestClient, createWalletClient, http, parseAbi,
  type Address, type Hex, type PublicClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { createV2Tools, madBountyCoreV2Abi, paramsHashV2, type ParamsV2 } from '../src/v2/index.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ANVIL = process.env.ANVIL_BIN ?? join(homedir(), '.foundry', 'bin', 'anvil');
const ART = (rel: string) => join(REPO, 'out', rel);
const NEEDED = ['MADBountyCore.t.sol/MockUSDC.json', 'CoreV2.t.sol/GenesisStub.json', 'FeeRouter.sol/FeeRouter.json', 'MADBountyCoreV2.sol/MADBountyCoreV2.json'];
const available = existsSync(ANVIL) && NEEDED.every((r) => existsSync(ART(r)));

// anvil default mnemonic, accounts 0..5 (public test keys)
const K = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  poster: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  worker: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  verifier: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  funder: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  referrer: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
} as const satisfies Record<string, Hex>;
const A = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, privateKeyToAccount(v).address])) as Record<keyof typeof K, Address>;

const usdcAbi = parseAbi([
  'function mint(address to, uint256 a)',
  'function approve(address s, uint256 a) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
]);
const routerAbi = parseAbi(['function setCore(address)', 'function referralOwed(address) view returns (uint256)']);
const ctx = { toolCallId: 'anvil', messages: [] } as never;

let proc: ChildProcess;
let pc: PublicClient;
let rpc: string;
let core: Address;
let usdc: Address;
let router: Address;
let tools: ReturnType<typeof createV2Tools>;
const wallet = (k: Hex) => createWalletClient({ chain: foundry, transport: http(rpc), account: privateKeyToAccount(k) });

async function send(k: Hex, t: { to: Address; data: Hex }) {
  const hash = await wallet(k).sendTransaction({ to: t.to, data: t.data, chain: foundry });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`tx reverted: ${hash}`);
  return r;
}
async function warp(s: number) {
  const tc = createTestClient({ chain: foundry, mode: 'anvil', transport: http(rpc) });
  await tc.increaseTime({ seconds: s });
  await tc.mine({ blocks: 1 });
}
const bounty = (id: bigint) => pc.readContract({ address: core, abi: madBountyCoreV2Abi, functionName: 'getBounty', args: [id] }) as Promise<any>;
const bal = (who: Address) => pc.readContract({ address: usdc, abi: usdcAbi, functionName: 'balanceOf', args: [who] });

describe.skipIf(!available)('v2 tools on anvil (real MADBountyCoreV2 bytecode)', () => {
  beforeAll(async () => {
    const port = await new Promise<number>((res) => {
      const s = createServer();
      s.listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => res(typeof a === 'object' && a ? a.port : 0)); });
    });
    // --code-size-limit: the current MADBountyCoreV2 build exceeds EIP-170 (24,576 B runtime). That is a core
    // deploy blocker tracked outside this package; this suite only proves the tool calldata against the bytecode.
    proc = spawn(ANVIL, ['--port', String(port), '--chain-id', '31337', '--silent', '--code-size-limit', '65536'], { stdio: 'ignore' });
    rpc = `http://127.0.0.1:${port}`;
    pc = createPublicClient({ chain: foundry, transport: http(rpc), pollingInterval: 50 }) as PublicClient;
    for (let i = 0; ; i++) { try { await pc.getChainId(); break; } catch { if (i > 100) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 100)); } }
    const dep = wallet(K.deployer);
    const deploy = async (rel: string, args: unknown[]) => {
      const j = JSON.parse(readFileSync(ART(rel), 'utf8'));
      const hash = await dep.deployContract({ abi: j.abi, bytecode: j.bytecode.object, args: args as never, chain: foundry });
      return (await pc.waitForTransactionReceipt({ hash })).contractAddress as Address;
    };
    usdc = await deploy(NEEDED[0]!, []);
    const genesis = await deploy(NEEDED[1]!, []);
    router = await deploy(NEEDED[2]!, [usdc, A.deployer, [], genesis]);
    core = await deploy(NEEDED[3]!, [usdc, router, A.deployer, 'ipfs://test/v2.txt', '0x' + '11'.repeat(32)]);
    await pc.waitForTransactionReceipt({ hash: await dep.writeContract({ address: router, abi: routerAbi, functionName: 'setCore', args: [core], chain: foundry }) });
    for (const who of ['poster', 'worker', 'funder'] as const) {
      await pc.waitForTransactionReceipt({ hash: await dep.writeContract({ address: usdc, abi: usdcAbi, functionName: 'mint', args: [A[who], 10_000_000_000n], chain: foundry }) });
    }
    tools = createV2Tools({ v2: { core, chainId: 31337, publicClient: pc } });
  }, 60_000);

  afterAll(() => { proc?.kill('SIGTERM'); });

  const approve = async (k: Hex, amount: number) => {
    const r = (await tools.prepareApproveV2.execute!({ amount, asset: 'USDC' } as never, ctx)) as any;
    expect(r.tx.to.toLowerCase()).toBe(usdc.toLowerCase()); // asset address read from core.usdc()
    await send(k, r.tx);
  };

  it('post with referrer → claim → submit → 3 revisions → 4th refused → accept pays worker and books referral', async () => {
    await approve(K.poster, 1000);
    const posted = (await tools.preparePostBountyV2.execute!({
      reward: 20, verifier: A.verifier, referrer: A.referrer, poster: A.poster, specText: '{"title":"anvil v2"}',
      workWindowHours: 1, reviewWindowHours: 12, openUntilDays: 30,
    } as never, ctx)) as any;
    expect(posted.warnings).toEqual([]);
    // parity: our paramsHash == the core's own paramsHash()
    const onchainPH = await pc.readContract({ address: core, abi: madBountyCoreV2Abi, functionName: 'paramsHash', args: [posted.params as never] });
    expect(paramsHashV2(posted.params as ParamsV2)).toBe(onchainPH);
    await send(K.poster, posted.tx);
    const id = 1n;
    let b = await bounty(id);
    expect(b.state).toBe(1); expect(b.deposit).toBe(2_000_000n); expect(b.referrer).toBe(A.referrer); expect(b.funder).toBe(A.poster);

    await approve(K.worker, 1000);
    await send(K.worker, ((await tools.prepareClaimV2.execute!({ id: '1' } as never, ctx)) as any).tx);
    for (let r = 1; r <= 3; r++) {
      await send(K.worker, ((await tools.prepareSubmitV2.execute!({ id: 1, manifest: JSON.stringify({work: `round ${r - 1} work`}) } as never, ctx)) as any).tx);
      const rev = (await tools.prepareRequestRevisionV2.execute!({ id: 1, note: `fix ${r}` } as never, ctx)) as any;
      expect(rev.round).toBe(r);
      await send(K.verifier, rev.tx);
      b = await bounty(id);
      expect(b.round).toBe(r); expect(b.state).toBe(2);
    }
    await send(K.worker, ((await tools.prepareSubmitV2.execute!({ id: 1, manifest: JSON.stringify({work:'final'}) } as never, ctx)) as any).tx);
    await expect(tools.prepareRequestRevisionV2.execute!({ id: 1, note: 'again' } as never, ctx)).rejects.toThrow(/3 revision/);

    const before = await bal(A.worker);
    const v = (await tools.getBountyV2.execute!({ id: 1 } as never, ctx)) as any;
    expect(v.state).toBe('Submitted'); expect(v.revisionsLeft).toBe(0);
    await send(K.verifier, ((await tools.prepareSettleV2.execute!({ id: 1, accept: true } as never, ctx)) as any).tx);
    expect((await bal(A.worker)) - before).toBe(20_000_000n - 1_000_000n + 2_000_000n); // R - 5% fee + D
    const after = (await tools.getBountyV2.execute!({ id: 1 } as never, ctx)) as any;
    expect(after.state).toBe('Paid'); expect(after.resolvedBy).toBe('Verdict'); expect(after.feePaidFormatted).toBe('1');
    // The capped onFee hook (200k gas) may leave the fee unbooked on a cold router; bookFee(id) is the
    // permissionless retry (D-8). Either way the referral must end up booked.
    // Measured on this bytecode: a cold router hook with a referrer does not fit the 200k cap (D-7), so the
    // fee lands unbooked and the bookFee tool books it.
    const paid = (await tools.getBountyV2.execute!({ id: 1 } as never, ctx)) as any;
    if (paid.unbookedFee !== '0') await send(K.worker, ((await tools.prepareBookFeeV2.execute!({ id: 1 } as never, ctx)) as any).tx);
    expect((await tools.getBountyV2.execute!({ id: 1 } as never, ctx) as any).unbookedFee).toBe('0');
    const ref = await pc.readContract({ address: router, abi: routerAbi, functionName: 'referralOwed', args: [A.referrer] });
    expect(ref).toBe(100_000n); // 10% of the 1 USDC fee
  }, 60_000);

  it('postFor: funder signs the returned typed data, poster sends; funder pays and owns the bounty', async () => {
    await approve(K.funder, 1000);
    const input = { reward: 3, verifier: A.verifier, funder: A.funder, poster: A.poster, specText: 'funded job', reviewWindowHours: 12 };
    const step1 = (await tools.preparePostBountyV2.execute!(input as never, ctx)) as any;
    expect(step1.tx).toBeNull();
    const td = step1.typedData;
    const sig = await wallet(K.funder).signTypedData({
      domain: td.domain, types: td.types, primaryType: 'FundPost',
      message: { ...td.message, nonce: BigInt(td.message.nonce), deadline: BigInt(td.message.deadline) },
    });
    const step2 = (await tools.preparePostBountyV2.execute!({ ...input, funderDeadline: Number(td.message.deadline), funderSignature: sig } as never, ctx)) as any;
    const fBefore = await bal(A.funder); const pBefore = await bal(A.poster);
    await send(K.poster, step2.tx);
    expect(fBefore - (await bal(A.funder))).toBe(3_000_000n);
    expect(await bal(A.poster)).toBe(pBefore);
    const b = await bounty(2n);
    expect(b.funder).toBe(A.funder); expect(b.agent).toBe(A.poster); expect(b.deposit).toBe(300_000n);
  }, 60_000);

  it('postBatch: one tx, children share referrer + parent spec; getParentV2 lists them', async () => {
    const res = (await tools.preparePostBatchV2.execute!({
      parentSpecText: 'batch parent', referrer: A.referrer,
      children: [{ reward: 1, verifier: A.verifier, reviewWindowHours: 12 }, { reward: 2, verifier: A.verifier, reviewWindowHours: 12 }, { reward: 4, verifier: A.verifier, reviewWindowHours: 12 }],
    } as never, ctx)) as any;
    expect(res.requiresApproval.amountRaw).toBe('7000000');
    await send(K.poster, res.tx);
    const p = (await tools.getParentV2.execute!({ parentId: 1 } as never, ctx)) as any;
    expect(p.childIds).toEqual(['3', '4', '5']);
    expect(p.totalRewardFormatted).toBe('7');
    expect(p.referrer).toBe(A.referrer);
    expect((await bounty(4n)).parentId).toBe(1n);
  }, 60_000);

  it('reject: state Rejected; after 24h cooling R + D are burned (no refund mode)', async () => {
    const id = 3n; // $1 child, deposit $0.10
    await send(K.worker, ((await tools.prepareClaimV2.execute!({ id }as never, ctx)) as any).tx);
    await send(K.worker, ((await tools.prepareSubmitV2.execute!({ id, manifest: JSON.stringify({work:'junk'}) } as never, ctx)) as any).tx);
    const rej = (await tools.prepareSettleV2.execute!({ id, accept: false, note: 'does not meet spec' } as never, ctx)) as any;
    expect(rej.tx.summary).toMatch(/1\.1 USDC .*burn/);
    await send(K.verifier, rej.tx);
    expect((await bounty(id)).state).toBe(4);
    await warp(24 * 3600 + 10);
    const dead = '0x000000000000000000000000000000000000dEaD' as Address;
    const d0 = await bal(dead);
    await send(K.worker, { to: core, data: (await import('../src/v2/encode.js')).encodeV2('finalizeReject', [id]) });
    expect((await bal(dead)) - d0).toBe(1_100_000n);
    expect((await bounty(id)).state).toBe(6);
  }, 60_000);

  it('MAD asset is refused on a core without MAD set (no made-up token address)', async () => {
    await expect(tools.preparePostBountyV2.execute!({ reward: 1000, verifier: A.verifier, specText: 's', asset: 'MAD' } as never, ctx)).rejects.toThrow(/MAD/);
  });
});