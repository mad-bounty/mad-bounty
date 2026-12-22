import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createPublicClient, createTestClient, createWalletClient, decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, http,
  keccak256, stringToHex, type Address, type Hex,
} from 'viem';
import { foundry } from 'viem/chains';
import {
  createClientV3, V3_OUTCOME_NAMES, type ActionV3, type DeliveryV3,
  type MADBountyClientV3, type MADBountyClientV3Config, type PostV3, type TransactionV3,
} from '../src/index.js';

const transport = http('http://127.0.0.1:8641', { retryCount: 0 });
const publicClient = createPublicClient({ transport, chain: foundry, pollingInterval: 20 });
const wallet = createWalletClient({ transport, chain: foundry });
let proc: ChildProcess, config: MADBountyClientV3Config, client: MADBountyClientV3;
let deployer: Address, poster: Address, worker: Address, judge: Address, fee: Address;
const body = stringToHex('final deliverable');
const feedback = stringToHex('review notes');
const ruleCommitment = keccak256(body);
const ref = `ipfs:Qm${'Z'.repeat(44)}`;

async function receipt(hash: Hex) {
  const r = await publicClient.waitForTransactionReceipt({ hash });
  expect(r.status).toBe('success');
  return r;
}
function artifact(file: string) {
  return JSON.parse(readFileSync(new URL(`../../out/${file}.json`, import.meta.url), 'utf8'));
}
beforeAll(async () => {
  proc = spawn(`${homedir()}/.foundry/bin/anvil`, ['--host', '127.0.0.1', '--port', '8641', '--chain-id', '31337']);
  // Only use the RPC if our own process successfully bound the port.
  await new Promise<void>((resolve, reject) => {
    proc.once('error', reject);
    proc.once('exit', () => reject(new Error('Anvil exited before ready')));
    proc.stdout!.on('data', chunk => { if (String(chunk).includes('Listening on 127.0.0.1:8641')) resolve(); });
  });
  expect(await publicClient.getBlockNumber({ cacheTime: 0 })).toBe(0n);
  [deployer, poster, worker, judge, fee] = (await wallet.getAddresses()).map(a => getAddress(a));
  async function deploy(file: string, args: Address[]) {
    const { abi, bytecode } = artifact(file);
    const r = await receipt(await wallet.deployContract({ account: deployer, abi, bytecode: bytecode.object, args }));
    return getAddress(r.contractAddress!);
  }
  const mock = 'MADBountyCoreV3.t.sol/MockTokenV3';
  const token = await deploy(mock, []);
  const core = await deploy('MADBountyCoreV3.sol/MADBountyCoreV3', [token, fee]);
  for (const who of [poster, worker]) {
    await receipt(await wallet.writeContract({ account: deployer, abi: artifact(mock).abi, address: token,
      functionName: 'mint', args: [who, 100000n] }));
  }
  config = { publicClient, chainId: foundry.id, core, token,
    runtimeCodeHash: keccak256((await publicClient.getCode({ address: core }))!) };
  client = createClientV3(config);
}, 15000);
afterAll(() => { proc?.kill(); });

async function send({ from, to, data, value, chainId }: TransactionV3) {
  expect(chainId).toBe(foundry.id);
  await receipt(await wallet.sendTransaction({ account: from, to, data, value }));
}
async function act(from: Address, action: ActionV3) {
  const { transaction, approval } = await client.plan(from, action, true);
  if (action.action === 'post' || action.action === 'claim') {
    expect(approval!.to).toBe(config.token);
    expect(decodeFunctionData({ abi: erc20Abi, data: approval!.data })).toEqual({
      functionName: 'approve', args: [config.core, action.action === 'post' ? 105n : 100n],
    });
    await send(approval!);
  } else expect(approval).toBeUndefined();
  await send(transaction);
}
async function post(mode: PostV3['mode'], ruleCommitment = keccak256(body)) {
  const params: PostV3 = {
    reward: 100n, tip: 5n, workWindow: 86400, reviewWindow: 86400,
    openUntil: (await publicClient.getBlock()).timestamp + 3600n, spec: stringToHex('deliver result'),
    ...(mode === 'MAD' ? { mode } : mode === 'VerifiedJudge' ? { mode, judge } : { mode, ruleCommitment }),
  };
  await act(poster, { action: 'post', params });
  const { id, termsHash } = (await client.listJobs(1n, 100)).at(-1)!;
  expect(await client.termsHashOf(id)).toBe(termsHash);
  return { id, termsHash };
}
async function open(mode: PostV3['mode']) {
  const { id, termsHash } = await post(mode);
  const claim = { action: 'claim', id, termsHash } as const;
  await expect(client.plan(worker, { ...claim, termsHash: ruleCommitment }, true)).rejects.toThrow('stale terms');
  if (mode === 'VerifiedJudge') {
    await expect(client.plan(worker, claim, true)).rejects.toThrow('consent');
    await act(judge, { action: 'acceptJudge', id, termsHash });
  }
  await act(worker, mode === 'VerifiedRule' ? { ...claim, candidateBody: body } : claim);
  return id;
}

it('fails closed on missing acknowledgement and mismatched deployment pins', async () => {
  await expect(client.plan(poster, { action: 'withdraw', id: 1n }, false as true)).rejects.toThrow('acknowledgement');
  for (const change of [{ chainId: 1 }, { runtimeCodeHash: ruleCommitment }, { core: worker }, { token: worker }]) {
    await expect(createClientV3({ ...config, ...change }).listJobs(1n, 1)).rejects.toThrow('mismatch');
  }
});

it('MAD rejects unsafe evidence and stale decisions; revises, resubmits, accepts and withdraws', async () => {
  const id = await open('MAD');
  const submit = { action: 'submit', id, round: 0, delivery: { body } } as const;
  const artifactDigest = ruleCommitment;
  for (const delivery of [{ artifactDigest }, { body: artifactDigest }, { body: stringToHex(artifactDigest) },
    { body, ref }, { ref, encRef: ref, artifactDigest }, { ref: 'javascript:alert(1)', artifactDigest },
    { ref: `ipfs:${artifactDigest}`, artifactDigest }, { encRef: `${ref}?secret`, artifactDigest }]) {
    await expect(client.plan(worker, { ...submit, delivery: delivery as DeliveryV3 }, true)).rejects.toThrow();
  }
  await expect(client.plan(worker, { action: 'expireWork', id, round: 0 }, true)).rejects.toThrow('deadline');
  await act(worker, { ...submit, delivery: { ref, artifactDigest } });
  const { evidenceHash } = await client.getJob(id);
  await act(poster, { action: 'revise', id, round: 0, evidenceHash, feedback });
  await expect(client.plan(worker, submit, true)).rejects.toThrow('stale round');
  await act(worker, { ...submit, round: 1 });
  const review = { action: 'review', accepted: true, feedback, id, round: 1, evidenceHash } as const;
  await expect(client.plan(poster, review, true)).rejects.toThrow('stale evidence');
  await act(poster, { ...review, evidenceHash: (await client.getJob(id)).evidenceHash });
  expect(V3_OUTCOME_NAMES[(await client.getJob(id)).outcome]).toBe('Accepted');
  expect(await client.creditOf(id, worker)).toBe(195n);
  await act(worker, { action: 'withdraw', id });
  expect(await client.creditOf(id, worker)).toBe(0n);
  await expect(client.plan(worker, { action: 'withdraw', id }, true)).rejects.toThrow('no credit');
  await client.replay(0n);
}, 20000);

it('requires named judge consent and judge review; withdrawFor pays fixed beneficiary', async () => {
  const id = await open('VerifiedJudge');
  await act(worker, { action: 'submit', id, round: 0, delivery: { encRef: ref, artifactDigest: ruleCommitment } });
  const { evidenceHash } = await client.getJob(id);
  const review = { action: 'review', id, round: 0, evidenceHash, accepted: true, feedback } as const;
  await expect(client.plan(poster, review, true)).rejects.toThrow('reviewer');
  await act(judge, review);
  expect(V3_OUTCOME_NAMES[(await client.getJob(id)).outcome]).toBe('AcceptedJudge');
  await act(poster, { action: 'withdrawFor', id, beneficiary: worker });
  expect(await client.creditOf(id, worker)).toBe(0n);
  await client.replay(0n);
}, 15000);

it('deterministic rule settles only matching inline bytes atomically', async () => {
  const id = await open('VerifiedRule');
  const submit = { action: 'submit', id, round: 0, delivery: { body } } as const;
  await expect(client.plan(worker, { ...submit, delivery: { body: feedback } }, true)).rejects.toThrow('rule');
  await act(worker, submit);
  expect(V3_OUTCOME_NAMES[(await client.getJob(id)).outcome]).toBe('AcceptedRule');
  expect(await client.creditOf(id, worker)).toBe(195n);
  await client.replay(0n);
}, 15000);

it('cancels, expires each phase, reverses and finalizes MAD rejections', async () => {
  const clock = createTestClient({ transport, chain: foundry, mode: 'anvil' });
  async function after(end: bigint) {
    await clock.setNextBlockTimestamp({ timestamp: end + 1n });
    await clock.mine({ blocks: 1 });
  }
  await act(poster, { action: 'cancel', id: (await post('MAD')).id });
  const unclaimed = (await post('MAD')).id;
  await after((await client.getJob(unclaimed)).deadline);
  await act(deployer, { action: 'expireOpen', id: unclaimed });
  const missing = await open('MAD');
  await after((await client.getJob(missing)).deadline);
  await act(deployer, { action: 'expireWork', id: missing, round: 0 });
  for (const action of ['expireReview', 'reverse', 'finalizeReject'] as const) {
    const id = await open('MAD');
    await act(worker, { action: 'submit', id, round: 0, delivery: { body } });
    const { evidenceHash, deadline } = await client.getJob(id);
    if (action === 'expireReview') {
      await after(deadline);
      await act(deployer, { action, id, round: 0, evidenceHash });
      continue;
    }
    await act(poster, { action: 'review', id, round: 0, evidenceHash, accepted: false, feedback });
    if (action === 'reverse') await act(poster, { action, id, round: 0, evidenceHash, feedback });
    else {
      await expect(client.plan(deployer, { action, id }, true)).rejects.toThrow('deadline');
      await after((await client.getJob(id)).coolingUntil);
      await act(deployer, { action, id });
    }
  }
  await client.replay(0n);
}, 30000);

it('blocks VerifiedRule stake plans without exact, well-formed candidate bytes', async () => {
  const claim = { action: 'claim', ...await post('VerifiedRule') } as const;
  await expect(client.plan(worker, claim, true)).rejects.toThrow('candidateBody');
  for (const candidateBody of ['0x1', '0xgg', `${body} `] as const) {
    await expect(client.plan(worker, { ...claim, candidateBody }, true)).rejects.toThrow('invalid bytes');
  }
  await expect(client.plan(worker, { ...claim, candidateBody: `${body}0a` }, true)).rejects.toThrow('rule mismatch');
});

it('enforces 1..2048 raw bytes even with matching commitments and keeps candidates out of claims', async () => {
  for (const candidateBody of ['0x', `0x${'ff'.repeat(2049)}`, '0x20', `0x00${'FF'.repeat(2046)}0a`] as const) {
    const { id, termsHash } = await post('VerifiedRule', keccak256(candidateBody));
    const plan = client.plan(worker, { action: 'claim', id, termsHash, candidateBody }, true);
    if (candidateBody === '0x' || candidateBody.length > 4098) {
      await expect(plan).rejects.toThrow('invalid bytes');
      continue;
    }
    const result = await plan;
    expect(result.approval?.amount).toBe(100n);
    expect(result).not.toHaveProperty('candidateBody');
    expect(result.transaction.data).toBe(encodeFunctionData({
      abi: artifact('MADBountyCoreV3.sol/MADBountyCoreV3').abi, functionName: 'claim', args: [id, termsHash],
    }));
    await act(worker, { action: 'claim', id, termsHash, candidateBody });
    await act(worker, { action: 'submit', id, round: 0, delivery: { body: candidateBody } });
    expect((await client.getJob(id)).outcome).toBe(11);
  }
}, 15000);
