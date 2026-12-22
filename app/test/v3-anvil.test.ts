// Integration: the app's v3 local preview (pinned Anvil config + SDK client) runs the full lifecycle
// against the real MADBountyCoreV3 on 127.0.0.1:8681. Public Anvil test keys only. Skips without anvil/out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient, createTestClient, createWalletClient, http, keccak256, stringToHex,
  type Abi, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { getV3Client, sendLocalV3Plan, type Eip1193 } from '../src/chain/v3';
import { V3_ANVIL_PIN, V3_LOCAL_RPC } from '../src/v3/pinned';
import { snapshotJob, actionInput, buildPostV3, EMPTY_POST, historyOf, outcomeReason, v3Actions } from '../src/v3/model';
import type { ActionV3, MADBountyClientV3, PlanV3, V3BountyReplay, V3Replay } from '@mad-bounty/sdk';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ANVIL = join(homedir(), '.foundry/bin/anvil');
const ARTS = ['MADBountyCoreV3.sol/MADBountyCoreV3.json', 'MADBountyCoreV3.t.sol/MockTokenV3.json'];
const ready = existsSync(ANVIL) && ARTS.every((a) => existsSync(join(REPO, 'out', a)));
const art = (rel: string) => JSON.parse(readFileSync(join(REPO, 'out', rel), 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
const K = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  poster: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  worker: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  judge: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  closer: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
} as const;
const acct = (k: keyof typeof K) => privateKeyToAccount(K[k] as Hex);

function portBusy(): Promise<boolean> {
  return new Promise((res) => {
    const s = createServer();
    s.once('error', () => res(true));
    s.once('listening', () => s.close(() => res(false)));
    s.listen(8681, '127.0.0.1');
  });
}

test('v3 preview lifecycle on Anvil 8681 through the pinned config and SDK', { skip: !ready && 'needs anvil + forge build artifacts', timeout: 180_000 }, async (t) => {
  assert.equal(await portBusy(), false, 'port 8681 is already in use; the v3 preview test needs a fresh Anvil on 8681');
  const proc: ChildProcess = spawn(ANVIL, ['--host', '127.0.0.1', '--port', '8681', '--chain-id', '31337', '--silent'], { stdio: 'ignore' });
  t.after(() => { proc.kill(); });
  const transport = http(V3_LOCAL_RPC, { retryCount: 0 });
  const pub = createPublicClient({ chain: foundry, transport });
  for (let i = 0; i < 100; i++) { try { await pub.getChainId(); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  assert.equal(await pub.getChainId(), 31337);

  // Deploy exactly like scripts/v3-local-deploy.mjs: account #0, mock token then core, fee = account #0.
  const deployer = createWalletClient({ chain: foundry, transport, account: acct('deployer') });
  const deploy = async (rel: string, args: unknown[]) => {
    const a = art(rel);
    const r = await pub.waitForTransactionReceipt({ hash: await deployer.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args }) });
    assert.equal(r.status, 'success');
    return r.contractAddress as Address;
  };
  const token = await deploy('MADBountyCoreV3.t.sol/MockTokenV3.json', []);
  const core = await deploy('MADBountyCoreV3.sol/MADBountyCoreV3.json', [token, acct('deployer').address]);
  const runtimeCodeHash = keccak256((await pub.getCode({ address: core }))!);
  assert.equal(core.toLowerCase(), V3_ANVIL_PIN.core.toLowerCase(), 'deployed core must equal the pinned core');
  assert.equal(token.toLowerCase(), V3_ANVIL_PIN.token.toLowerCase(), 'deployed token must equal the pinned token');
  assert.equal(runtimeCodeHash, V3_ANVIL_PIN.runtimeCodeHash, 'deployed runtime must equal the pinned runtime hash');

  const client: MADBountyClientV3 = getV3Client(V3_ANVIL_PIN);
  const testClient = createTestClient({ chain: foundry, mode: 'anvil', transport });
  const tokenAbi = art('MADBountyCoreV3.t.sol/MockTokenV3.json').abi;
  for (const who of [acct('poster').address, acct('worker').address]) {
    const r = await pub.waitForTransactionReceipt({ hash: await deployer.writeContract({ abi: tokenAbi, address: token, functionName: 'mint', args: [who, 100_000n] }) });
    assert.equal(r.status, 'success');
  }
  async function send(from: Address, tx: { to: Address; data: Hex; value: bigint }) {
    const w = createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(Object.entries(K).find(([, k]) => privateKeyToAccount(k as Hex).address.toLowerCase() === from.toLowerCase())![1] as Hex) });
    // Explicit gas: Anvil's eth_estimateGas intermittently returns a refund-reduced limit below
    // what the claim actually consumes on the next block ("out of gas"). Local test accounts only.
    const hash = await w.sendTransaction({ ...tx, gas: 500_000n });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') {
      let reason = 'unknown';
      try { await pub.call({ account: from, to: tx.to, data: tx.data, blockNumber: r.blockNumber - 1n }); } catch (e) { reason = (e as Error).message; }
      assert.fail(`send reverted (tx ${hash}, block ${r.blockNumber}, to ${tx.to}, data ${tx.data.slice(0, 10)}): ${reason}`);
    }
  }
  async function act(from: Address, action: ActionV3) {
    const plan: PlanV3 = await client.plan(from, action, true);
    if (plan.approval) await send(from, plan.approval);
    await send(from, plan.transaction);
  }
  async function replay(id: bigint): Promise<V3BountyReplay> {
    const r: V3Replay = await client.replay(0n);
    const b = r.bounties.find((x) => x.id === id);
    assert.ok(b, `bounty ${id} in replay`);
    return b;
  }
  const now = async () => Number((await pub.getBlock()).timestamp);
  const poster = acct('poster').address, worker = acct('worker').address, judge = acct('judge').address, closer = acct('closer').address;
  async function post(mode: 'MAD' | 'VerifiedJudge' | 'VerifiedRule', ruleBody?: string, judgeAddr?: Address) {
    const draft = { ...EMPTY_POST, mode, reward: '100', tip: '5', spec: 'deliver the report', judge: judgeAddr ?? '', ruleBody: ruleBody ?? '' };
    const built = buildPostV3(draft, await now(), poster);
    assert.equal(built.ok, true, built.ok ? '' : built.errors.join('; '));
    if (!built.ok) throw new Error('unreachable');
    await act(poster, { action: 'post', params: built.params });
    // post() returns ++nextId, so the new id is the value of nextId after the transaction.
    return (await pub.readContract({ address: core, abi: art('MADBountyCoreV3.sol/MADBountyCoreV3.json').abi, functionName: 'nextId' })) as bigint;
  }

  await t.test('MAD: post, claim, submit, reject, reverse, withdraw — replay shows readable history', async () => {
    const id = await post('MAD');
    let b = await replay(id);
    assert.equal(b.phase, 'Open');
    assert.deepEqual(v3Actions(b, poster, await now()).map((a) => a.id), ['cancel']);
    await act(worker, actionInput({ id: 'claim', label: '', why: '', enabled: true, role: 'worker' }, b, {}));
    b = await replay(id);
    assert.equal(b.phase, 'Claimed');
    assert.deepEqual(v3Actions(b, worker, await now()).map((a) => a.id), ['submit']);
    await act(worker, actionInput({ id: 'submit', label: '', why: '', enabled: true, role: 'worker', round: b.round }, b, { body: 'first delivery' }));
    b = await replay(id);
    assert.equal(b.phase, 'Submitted');
    assert.deepEqual(v3Actions(b, poster, await now()).map((a) => a.id), ['reviewAccept', 'reviewReject', 'revise']);
    const reject = v3Actions(b, poster, await now()).find((a) => a.id === 'reviewReject')!;
    await act(poster, actionInput(reject, b, { feedback: 'missing the appendix' }));
    b = await replay(id);
    assert.equal(b.phase, 'Rejected');
    const rev = v3Actions(b, poster, await now()).find((a) => a.id === 'reverse');
    assert.ok(rev && rev.enabled);
    await act(poster, actionInput(rev, b, { feedback: 'appendix was there' }));
    b = await replay(id);
    assert.equal(b.phase, 'Closed');
    assert.equal(b.outcome, 'ReversedAccepted');
    assert.equal(outcomeReason(b.outcome).verified, false);
    const h = historyOf(b);
    // Credits: worker reward (R - f), worker stake, fee to the fee recipient, tip returned to the poster.
    assert.deepEqual(h.slice(0, 4).map((x) => x.kind), ['evidence', 'review', 'rejection', 'reversal']);
    assert.equal(h.slice(4, -1).every((x) => x.kind === 'credit'), true);
    assert.equal(h.slice(4, -1).length, 4);
    assert.equal(h[h.length - 1]!.kind, 'close');
    assert.match(h[0]!.detail!, /first delivery/);
    assert.match(h[1]!.detail!, /missing the appendix/);
    assert.match(h[3]!.detail!, /appendix was there/);
    // worker credit = reward - fee + stake = 100 - 5 + 100 = 195; withdraw through the plan
    const credit = await client.creditOf(id, worker);
    assert.equal(credit, 195n);
    const wd = v3Actions(b, worker, await now(), credit).find((a) => a.id === 'withdraw');
    assert.ok(wd);
    await act(worker, actionInput(wd, b, {}));
    b = await replay(id);
    // The worker's credit is cleared; the fee and the returned tip remain claimable by their own beneficiaries.
    assert.equal(b.outstandingByBeneficiary[worker.toLowerCase()] ?? 0n, 0n);
    assert.equal(b.outstanding, 10n);
    assert.equal(b.withdrawals.length, 1);
    assert.equal(b.withdrawals[0]!.amount, 195n);
  });

  await t.test('VerifiedRule: the committed body resolves atomically on submit', async () => {
    const id = await post('VerifiedRule', 'exact delivery body');
    const candidate = await replay(id);
    const claim = v3Actions(candidate, worker, await now()).find(a => a.id === 'claim')!;
    assert.throws(() => actionInput(claim, candidate, { body: 'wrong' }));
    await act(worker, actionInput(claim, candidate, { body: 'exact delivery body' }));
    const b0 = await replay(id);
    await act(worker, { action: 'submit', id, round: b0.round, delivery: { body: stringToHex('exact delivery body') } });
    const b = await replay(id);
    assert.equal(b.phase, 'Closed');
    assert.equal(b.outcome, 'AcceptedRule');
    assert.equal(outcomeReason(b.outcome).verified, true);
    assert.equal(b.acceptanceBasis, 'exact-rule');
  });

  await t.test('VerifiedRule: claim with candidateBody (pre-stake confirmation)', async () => {
    const ruleBody = 'exact matching body';
    const id = await post('VerifiedRule', ruleBody);
    const b = await replay(id);
    assert.equal(b.mode, 'VerifiedRule');
    // Claim with candidateBody passes the exact body hash to the contract
    await act(worker, { action: 'claim', id, termsHash: b.termsHash, candidateBody: stringToHex(ruleBody) });
    const claimed = await replay(id);
    assert.equal(claimed.phase, 'Claimed');
    // Submit with the exact body succeeds
    await act(worker, { action: 'submit', id, round: claimed.round, delivery: { body: stringToHex(ruleBody) } });
    const closed = await replay(id);
    assert.equal(closed.outcome, 'AcceptedRule');
  });

  await t.test('VerifiedRule: wrong candidate body on claim fails (hash mismatch)', async () => {
    const ruleBody = 'exact body';
    const wrongBody = 'wrong body';
    const id = await post('VerifiedRule', ruleBody);
    const b = await replay(id);
    // Attempting to claim with a mismatched candidateBody should revert
    await assert.rejects(
      client.plan(worker, { action: 'claim', id, termsHash: b.termsHash, candidateBody: stringToHex(wrongBody) }, true),
      /rule.*mismatch|invalid/i
    );
  });

  await t.test('VerifiedRule: trimming is not applied — whitespace must match exactly', async () => {
    const ruleBodyWithSpace = '  spaced ☃\n';
    const ruleBodyTrimmed = 'spaced';
    const id = await post('VerifiedRule', ruleBodyWithSpace);
    const open = snapshotJob(await client.getJob(id));
    const claim = v3Actions(open, worker, await now()).find(a => a.id === 'claim')!;
    assert.throws(() => actionInput(claim, open, { body: ruleBodyWithSpace.trim() }));
    await act(worker, actionInput(claim, open, { body: ruleBodyWithSpace }));
    const b = snapshotJob(await client.getJob(id));
    const submit = v3Actions(b, worker, await now()).find(a => a.id === 'submit')!;
    assert.throws(() => actionInput(submit, b, { body: ruleBodyWithSpace.trim() }));
    const exact = actionInput(submit, b, { body: ruleBodyWithSpace });
    assert.deepEqual(exact, { action: 'submit', id, round: b.round, delivery: { body: stringToHex(ruleBodyWithSpace) } });
    await act(worker, exact);
    const accepted = await replay(id);
    assert.equal(accepted.outcome, 'AcceptedRule');

    // Post another job with the trimmed version
    const id2 = await post('VerifiedRule', ruleBodyTrimmed);
    await act(worker, { action: 'claim', id: id2, termsHash: (await replay(id2)).termsHash, candidateBody: stringToHex(ruleBodyTrimmed) });
    const b2 = await replay(id2);
    // Submitting the version WITH space should revert (mismatch)
    await assert.rejects(
      client.plan(worker, { action: 'submit', id: id2, round: b2.round, delivery: { body: stringToHex(ruleBodyWithSpace) } }, true),
      /rule|mismatch/i
    );
  });

  await t.test('VerifiedJudge: named consent gates the claim; the judge accepts; credits are reproducible', async () => {
    const id = await post('VerifiedJudge', undefined, judge);
    let b = await replay(id);
    assert.equal(b.judgeAccepted, false);
    // a worker cannot claim before the named judge accepts the exact terms
    await assert.rejects(client.plan(worker, { action: 'claim', id, termsHash: b.termsHash }, true), /judge consent/i);
    assert.equal(v3Actions(b, worker, await now())[0]!.enabled, false);
    await act(judge, actionInput({ id: 'acceptJudge', label: '', why: '', enabled: true, role: 'judge' }, b, {}));
    b = await replay(id);
    assert.equal(b.judgeAccepted, true);
    await act(worker, { action: 'claim', id, termsHash: b.termsHash });
    b = await replay(id);
    await act(worker, { action: 'submit', id, round: b.round, delivery: { body: stringToHex('judged work') } });
    b = await replay(id);
    assert.deepEqual(v3Actions(b, judge, await now()).map((a) => a.id), ['reviewAccept', 'reviewReject', 'revise']);
    await act(judge, { action: 'review', id, round: b.round, evidenceHash: b.evidenceHash, accepted: true, feedback: stringToHex('looks right') });
    b = await replay(id);
    assert.equal(b.outcome, 'AcceptedJudge');
    assert.equal(outcomeReason(b.outcome).verified, true);
    assert.equal(b.acceptanceBasis, 'named-judge');
  });

  await t.test('MAD silence: expireReview after the deadline pays the worker as a timeout, not verified', async () => {
    const id = await post('MAD');
    await act(worker, { action: 'claim', id, termsHash: (await replay(id)).termsHash });
    let b = await replay(id);
    await act(worker, { action: 'submit', id, round: b.round, delivery: { body: stringToHex('no review will come') } });
    b = await replay(id);
    await testClient.increaseTime({ seconds: 86_401 });
    await testClient.mine({ blocks: 1 });
    const expire = v3Actions(b, closer, await now()).find((a) => a.id === 'expireReview');
    assert.ok(expire, 'expireReview is permissionless after the review deadline');
    await act(closer, actionInput(expire, b, {}));
    b = await replay(id);
    assert.equal(b.outcome, 'TimeoutPaidWorker');
    assert.equal(outcomeReason(b.outcome).verified, false);
    assert.equal(b.resolution?.paidOnSilence, true);
  });

  for (const change of ['none', 'account', 'chain', 'after-account', 'after-chain', 'after-code', 'after-edit', 'after-stale', 'after-cancel', 'destination', 'spender', 'stale', 'revert', 'action-revert']) {
    await t.test(`injected confirmation: ${change}`, async () => {
      const id = await post('MAD');
      const input: ActionV3 = { action: 'claim', id, termsHash: await client.termsHashOf(id) };
      const plan = await client.plan(worker, input, true);
      if (change === 'destination') Object.assign(plan.transaction, { to: token });
      if (change === 'spender') Object.assign(plan.approval!, { spender: poster });
      if (change === 'stale') await act(poster, { action: 'cancel', id });
      const sent: Address[] = [];
      const provider: Eip1193 = { async request({ method, params }) {
        const phase = sent.length ? 'after-' : '';
        if (method === 'eth_accounts') return change === phase + 'account' ? [poster, worker] : [worker];
        if (method === 'eth_chainId' && change === phase + 'chain') return '0x1';
        if (method === 'eth_getCode' && change === phase + 'code' && String(params?.[0]).toLowerCase() === core) return '0x00';
        if (method === 'eth_sendTransaction') {
          const tx = params![0] as { to: Address; data: Hex; gas?: Hex };
          sent.push(tx.to.toLowerCase() as Address);
          if (change === 'revert' || (sent.length === 2 && change === 'action-revert')) Object.assign(tx, { data: '0xdeadbeef', gas: '0x30000' });
          const hash = await pub.transport.request({ method, params });
          if (sent.length === 1 && change === 'after-stale') await act(poster, { action: 'cancel', id });
          return hash;
        }
        return pub.transport.request({ method, params });
      } };
      const result = sendLocalV3Plan(V3_ANVIL_PIN, provider, plan, {
        input, account: worker, current: () => !(change === 'after-cancel' && sent.length),
      }, () => {
        if (change === 'after-edit') Object.assign(plan.transaction, { data: '0x00' });
      });
      if (change === 'none') {
        await result;
        assert.deepEqual(sent, [token, core]);
        assert.equal((await replay(id)).phase, 'Claimed');
      } else {
        await assert.rejects(result, change.endsWith('revert') ? /Transaction reverted/ : /account|chain|runtime|changed|stale/i);
        assert.deepEqual(sent, change === 'action-revert' ? [token, core] : change.startsWith('after-') || change === 'revert' ? [token] : []);
      }
    });
  }

  await t.test('the client rejects a config whose runtime hash does not match the pinned one', async () => {
    const wrong = getV3Client({ ...V3_ANVIL_PIN, runtimeCodeHash: `0x${'11'.repeat(32)}` });
    await assert.rejects(wrong.getJob(1n), /runtime mismatch/i);
  });
});
