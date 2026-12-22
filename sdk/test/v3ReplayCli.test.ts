// CLI test: the portable `replay-v3.mjs` binary against a real anvil chain on port 8651.
// Requires a built SDK (dist/) and forge artifacts (out/); both are produced by the normal test flow.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { keccak256, toHex } from 'viem';
import { REPO } from './anvil.js';
import { startChainV3, V3_KEYS, V3_ADDR, TOKEN_ABI, type ChainV3 } from './v3ReplayAnvil.js';
import { madBountyCoreV3Abi } from '../src/abiV3.js';
import { computeTermsHashV3, computeEvidenceHashV3 } from '../src/v3Replay.js';

const CLI = join(REPO, 'sdk', 'scripts', 'replay-v3.mjs');
const DIST = join(REPO, 'sdk', 'dist', 'v3Replay.js');
let chain: ChainV3;
let t: bigint;
let id: bigint;
let claimBlock: bigint;

async function run(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60_000 });
}

beforeAll(async () => {
  if (!existsSync(DIST)) throw new Error(`missing ${DIST}; run \`npm run build\` in sdk/ first`);
  chain = await startChainV3();
  for (const k of ['poster', 'worker', 'closer'] as const) {
    const h = await chain.wallet(V3_KEYS.deployer).writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'mint', args: [V3_ADDR[k], 10n ** 30n] });
    await chain.publicClient.waitForTransactionReceipt({ hash: h });
  }
  t = (await chain.blockTimestamp()) + 100n;
  const R = 100_000_000n, T = 5_000_000n, DAY = 86_400n;
  await chain.setNext(t + 1n);
  let h = await chain.wallet(V3_KEYS.poster).writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'approve', args: [chain.core, R + T] });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  await chain.setNext(t + 2n);
  const spec = toHex('cli spec');
  h = await chain.wallet(V3_KEYS.poster).writeContract({
    address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'post' as never,
    args: [{ mode: 0, judge: '0x0000000000000000000000000000000000000000', reward: R, tip: T, workWindow: DAY, reviewWindow: DAY, openUntil: t + 7n * DAY, ruleCommitment: '0x' + '0'.repeat(64), spec }] as never,
  });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  id = 1n;
  // claim
  const b: any = await chain.publicClient.readContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'getBounty' as never, args: [id] as never });
  const th = computeTermsHashV3({ chainId: BigInt(chain.chainId), core: chain.core, id, mode: 0, poster: b.poster, judge: b.judge, reward: b.reward, tip: b.tip, workWindow: Number(b.workWindow), reviewWindow: Number(b.reviewWindow), openUntil: b.openUntil, specHash: b.specHash, ruleCommitment: b.ruleCommitment });
  await chain.setNext(t + 3n);
  h = await chain.wallet(V3_KEYS.worker).writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'approve', args: [chain.core, R] });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  await chain.setNext(t + 4n);
  h = await chain.wallet(V3_KEYS.worker).writeContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'claim' as never, args: [id, th] as never });
  claimBlock = (await chain.publicClient.waitForTransactionReceipt({ hash: h })).blockNumber;
  // submit inline
  const body = toHex('cli body');
  await chain.setNext(t + 5n);
  h = await chain.wallet(V3_KEYS.worker).writeContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'submit' as never, args: [id, 0, { body, artifactDigest: keccak256(body), ref: '0x', encRef: '0x' }] as never });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  // accept
  const b2: any = await chain.publicClient.readContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'getBounty' as never, args: [id] as never });
  await chain.setNext(t + 6n);
  h = await chain.wallet(V3_KEYS.poster).writeContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'review' as never, args: [id, 0, b2.evidenceHash, true, toHex('ok')] as never });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });

  // Second bounty: VerifiedRule accepted atomically on submit (verified, reproducible).
  const body2 = toHex('rule body');
  const commit2 = keccak256(body2);
  await chain.setNext(t + 7n);
  h = await chain.wallet(V3_KEYS.poster).writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'approve', args: [chain.core, R + T] });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  await chain.setNext(t + 8n);
  h = await chain.wallet(V3_KEYS.poster).writeContract({
    address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'post' as never,
    args: [{ mode: 2, judge: '0x0000000000000000000000000000000000000000', reward: R, tip: T, workWindow: DAY, reviewWindow: DAY, openUntil: t + 7n * DAY, ruleCommitment: commit2, spec }] as never,
  });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  const id2 = 2n;
  const br: any = await chain.publicClient.readContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'getBounty' as never, args: [id2] as never });
  const th2 = computeTermsHashV3({ chainId: BigInt(chain.chainId), core: chain.core, id: id2, mode: 2, poster: br.poster, judge: br.judge, reward: br.reward, tip: br.tip, workWindow: Number(br.workWindow), reviewWindow: Number(br.reviewWindow), openUntil: br.openUntil, specHash: br.specHash, ruleCommitment: br.ruleCommitment });
  await chain.setNext(t + 9n);
  h = await chain.wallet(V3_KEYS.worker).writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'approve', args: [chain.core, R] });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  await chain.setNext(t + 10n);
  h = await chain.wallet(V3_KEYS.worker).writeContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'claim' as never, args: [id2, th2] as never });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  await chain.setNext(t + 11n);
  h = await chain.wallet(V3_KEYS.worker).writeContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: 'submit' as never, args: [id2, 0, { body: body2, artifactDigest: commit2, ref: '0x', encRef: '0x' }] as never });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  t += 10n;
});
afterAll(async () => { await chain?.stop(); });

const base = () => ['--rpc', chain.rpcUrl, '--chain-id', String(chain.chainId), '--core', chain.core, '--from-block', '0'];

describe('replay-v3 CLI', () => {
  it('prints JSON that matches the library replay', async () => {
    const r = await run([...base(), '--json']);
    expect(r.status, r.stderr).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.schema).toBe('mad-bounty-v3-replay/1');
    expect(j.chainId).toBe(chain.chainId);
    expect(j.core.toLowerCase()).toBe(chain.core.toLowerCase());
    expect(j.bounties).toHaveLength(2);
    expect(j.bounties[0].id).toBe('1');
    expect(j.bounties[0].outcome).toBe('Accepted');
    // MAD acceptance by the poster is bilateral, NOT verified.
    expect(j.bounties[0].resolution.kind).toBe('verdict');
    expect(j.bounties[0].resolution.acceptanceBasis).toBe('poster');
    expect(j.bounties[0].resolution.verified).toBe(false);
    expect(j.bounties[0].resolution.bilateral).toBe(true);
    expect(j.bounties[0].resolution.reproducible).toBe(false);
    expect(j.bounties[0].acceptanceBasis).toBe('poster');
    expect(j.bounties[0].verified).toBe(false);
    expect(j.bounties[0].credited).toBe('205000000');
    // VerifiedRule acceptance is verified and reproducible.
    expect(j.bounties[1].outcome).toBe('AcceptedRule');
    expect(j.bounties[1].resolution.acceptanceBasis).toBe('exact-rule');
    expect(j.bounties[1].resolution.verified).toBe(true);
    expect(j.bounties[1].resolution.reproducible).toBe(true);
    expect(j.bounties[1].resolution.subjective).toBe(false);
    expect(j.bounties[1].verified).toBe(true);
    expect(j.integrity.stateReconciled).toBe(true);
    expect(typeof j.bounties[0].evidenceHash).toBe('string');
  });

  it('prints a human summary, and can restrict to one bounty', async () => {
    const r = await run([...base(), '--summary']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('#1 MAD phase=Closed round=0 outcome=Accepted how=verdict basis=poster bilateral-NOT-VERIFIED');
    expect(r.stdout).not.toContain('outcome=Accepted how=verdict verified');
    expect(r.stdout).toContain('#2 VerifiedRule phase=Closed round=0 outcome=AcceptedRule how=verdict basis=exact-rule verified-reproducible');
    expect(r.stdout).toContain('state reconciled: yes');
    expect(r.stdout).toContain('totals: bounties=2 closed=2 pending=0');
    const one = await run([...base(), '--summary', '--bounty', '1']);
    expect(one.status).toBe(0);
    expect(one.stdout).toContain('#1 MAD');
    expect(one.stdout).not.toContain('#2 ');
  });

  it('fails visibly with exit 2 and machine-readable stderr on partial history or a wrong chain', async () => {
    // Start reading at the Claimed block: the Posted log is before it, so the bounty's history is partial.
    const partial = await run(['--rpc', chain.rpcUrl, '--chain-id', String(chain.chainId), '--core', chain.core, '--from-block', String(claimBlock), '--json']);
    expect(partial.status).toBe(2);
    const err = JSON.parse(partial.stderr.trim().split('\n').pop()!);
    expect(err.ok).toBe(false);
    expect(['MISSING_HISTORY', 'SEQUENCE']).toContain(err.error);
    expect(partial.stdout).toBe('');

    const wrongChain = await run(['--rpc', chain.rpcUrl, '--chain-id', '8453', '--core', chain.core, '--from-block', '0']);
    expect(wrongChain.status).toBe(2);
    expect(JSON.parse(wrongChain.stderr.trim().split('\n').pop()!).error).toBe('CHAIN_MISMATCH');
  });

  it('refuses missing required flags and never defaults an address or chain', async () => {
    const missing = await run(['--rpc', chain.rpcUrl, '--chain-id', String(chain.chainId), '--from-block', '0']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('--core is required');
    const noFrom = await run(['--rpc', chain.rpcUrl, '--chain-id', String(chain.chainId), '--core', chain.core]);
    expect(noFrom.status).toBe(1);
    expect(noFrom.stderr).toContain('--from-block is required');
    const help = await run(['--help']);
    expect(help.status).toBe(0);
    expect(help.stderr).toContain('no deployed v3 core');
  });
});
void computeEvidenceHashV3;
