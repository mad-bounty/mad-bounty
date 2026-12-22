// Real-anvil tests for the v3 replay: scenario transactions through MADBountyCoreV3, then replay
// from chain logs and reconcile against contract state. Port 8651, local anvil accounts only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keccak256, stringToBytes, toHex, decodeAbiParameters, encodeAbiParameters, parseEventLogs, type Hex, type Address } from 'viem';
import { startChainV3, V3_KEYS, V3_ADDR, TOKEN_ABI, type ChainV3 } from './v3ReplayAnvil.js';
import { madBountyCoreV3Abi } from '../src/abiV3.js';
import {
  replayV3, computeTermsHashV3, computeEvidenceHashV3, v3FeeOn, V3ReplayError,
  type V3Replay, type V3BountyReplay,
} from '../src/v3Replay.js';

const MODE = { MAD: 0, VerifiedJudge: 1, VerifiedRule: 2 } as const;
const R = 100_000_000n; // 100 USDC (6 decimals)
const T = 5_000_000n; // floor(R/20)
const DAY = 86_400n;

let chain: ChainV3;
let t: bigint;

interface Ctx { n: number }

async function tx(c: Ctx, key: keyof typeof V3_KEYS, fn: string, args: unknown[], ts?: bigint) {
  t = ts ?? t + 10n;
  await chain.setNext(t);
  const w = chain.wallet(V3_KEYS[key]);
  const hash = await w.writeContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: fn as never, args: args as never });
  const receipt = await chain.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${fn} reverted`);
  c.n++;
  return receipt;
}

async function read(fn: string, args: unknown[] = [], blockNumber?: bigint) {
  return chain.publicClient.readContract({ address: chain.core, abi: madBountyCoreV3Abi as never, functionName: fn as never, args: args as never, ...(blockNumber ? { blockNumber } : {}) }) as Promise<any>;
}

async function post(c: Ctx, key: keyof typeof V3_KEYS, mode: number, judge: Address, over: { reward?: bigint; tip?: bigint; spec?: Hex; openUntil?: bigint; ruleCommitment?: Hex } = {}) {
  const reward = over.reward ?? R;
  const tip = over.tip ?? (reward / 20n);
  const spec = over.spec ?? toHex('spec-v3');
  const openUntil = over.openUntil ?? t + 7n * DAY;
  await approveToken(c, key, reward + tip);
  const before = (await read('nextId')) as bigint;
  const judgeArg = mode === MODE.VerifiedJudge ? judge : '0x0000000000000000000000000000000000000000';
  await tx(c, key, 'post', [{ mode, judge: judgeArg, reward, tip, workWindow: DAY, reviewWindow: DAY, openUntil, ruleCommitment: over.ruleCommitment ?? '0x' + '0'.repeat(64), spec }]);
  return { id: before + 1n, reward, tip, spec, openUntil };
}

async function termsHash(id: bigint): Promise<Hex> {
  const b: any = await read('getBounty', [id]);
  return computeTermsHashV3({
    chainId: BigInt(chain.chainId), core: chain.core, id, mode: Number(b.mode), poster: b.poster, judge: b.judge,
    reward: b.reward, tip: b.tip, workWindow: Number(b.workWindow), reviewWindow: Number(b.reviewWindow),
    openUntil: b.openUntil, specHash: b.specHash, ruleCommitment: b.ruleCommitment,
  });
}

const inlineBody = toHex('the answer is 42');
const inlineDigest = keccak256(inlineBody);

async function approveToken(c: Ctx, key: keyof typeof V3_KEYS, amount: bigint) {
  const w = chain.wallet(V3_KEYS[key]);
  const h = await w.writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'approve', args: [chain.core, amount] });
  await chain.publicClient.waitForTransactionReceipt({ hash: h });
  c.n++;
}
async function claim(c: Ctx, id: bigint, key: keyof typeof V3_KEYS = 'worker') {
  await approveToken(c, key, (await read('getBounty', [id])).reward as bigint);
  await tx(c, key, 'claim', [id, await termsHash(id)]);
}
async function submitBody(c: Ctx, id: bigint, round: number, body: Hex = inlineBody) {
  await tx(c, 'worker', 'submit', [id, round, { body, artifactDigest: keccak256(body), ref: '0x', encRef: '0x' }]);
}

function bounty(r: V3Replay, id: bigint): V3BountyReplay {
  const b = r.bounties.find((x) => x.id === id);
  if (!b) throw new Error(`bounty ${id} missing from replay`);
  return b;
}

beforeAll(async () => {
  chain = await startChainV3();
  // Fund the actors.
  for (const k of ['poster', 'worker', 'judge', 'closer', 'poster2', 'worker2'] as const) {
    const hash = await chain.wallet(V3_KEYS.deployer).writeContract({ address: chain.token, abi: TOKEN_ABI, functionName: 'mint', args: [V3_ADDR[k], 10n ** 30n] });
    await chain.publicClient.waitForTransactionReceipt({ hash });
  }
  t = (await chain.blockTimestamp()) + 100n;
});
afterAll(async () => { await chain?.stop(); });

describe('v3 replay on real anvil receipts', () => {
  // Ids are assigned in test order. Keep the order stable.
  let idAccepted: bigint, idReversed: bigint, idFinalReject: bigint, idTimeout: bigint;
  let idUnresolved: bigint, idJudgeAccept: bigint, idJudgeReject: bigint, idRule: bigint;
  let idMissingFirst: bigint, idMissingRevision: bigint, idExpiredOpen: bigint, idCancelled: bigint;

  it('MAD accepted by the poster: a bilateral acceptance, NOT verified; inline evidence, fee, credits and withdrawals reconcile', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    idAccepted = p.id;
    await claim(c, p.id);
    await submitBody(c, p.id, 0);
    await tx(c, 'poster', 'review', [p.id, 0, (await read('evidenceHashOf', [p.id])) as Hex, true, toHex('looks good')]);
    // worker withdraws own credit; anyone withdraws for the fee recipient.
    await tx(c, 'worker', 'withdraw', [p.id]);
    await tx(c, 'closer', 'withdrawFor', [p.id, V3_ADDR.feeRecipient]);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, chunkSize: 7 });
    const b = bounty(r, p.id);
    expect(b.mode).toBe('MAD');
    expect(b.phase).toBe('Closed');
    expect(b.outcome).toBe('Accepted');
    expect(b.resolution?.kind).toBe('verdict');
    expect(b.resolution?.acceptanceBasis).toBe('poster');
    expect(b.resolution?.verified).toBe(false);
    expect(b.resolution?.bilateral).toBe(true);
    expect(b.resolution?.subjective).toBe(true);
    expect(b.resolution?.reproducible).toBe(false);
    expect(b.resolution?.rewardSunk).toBe(false);
    expect(b.resolution?.paidOnSilence).toBe(false);
    expect(b.acceptanceBasis).toBe('poster');
    // The poster is the only reviewer in MAD: the acceptance is bilateral, never verified.
    expect(b.verified).toBe(false);
    expect(b.fee).toBe(v3FeeOn(R));
    expect(b.evidence).toHaveLength(1);
    expect(b.evidence[0]!.body).toBe(inlineBody);
    expect(b.evidence[0]!.bodyText).toBe('the answer is 42');
    expect(b.evidence[0]!.inline).toBe(true);
    expect(b.evidence[0]!.artifactDigest).toBe(inlineDigest);
    expect(b.reviews).toHaveLength(1);
    expect(b.reviews[0]!.accepted).toBe(true);
    expect(b.reviews[0]!.reasonText).toBe('looks good');
    // worker: R - fee + D; fee recipient: fee; poster: tip returned.
    expect(b.creditedByBeneficiary[V3_ADDR.worker.toLowerCase()]).toBe(R - v3FeeOn(R) + R);
    expect(b.creditedByBeneficiary[V3_ADDR.feeRecipient.toLowerCase()]).toBe(v3FeeOn(R));
    expect(b.creditedByBeneficiary[V3_ADDR.poster.toLowerCase()]).toBe(T);
    expect(b.sunk).toBe(0n);
    expect(b.withdrawals).toHaveLength(2);
    expect(b.outstandingByBeneficiary[V3_ADDR.poster.toLowerCase()]).toBe(T);
    expect(b.outstanding).toBe(T);
    expect(b.credited).toBe(2n * R + T);
    expect(r.integrity.stateReconciled).toBe(true);
  });

  it('MAD rejected then reversed during cooling is a bilateral acceptance, NOT verified', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    idReversed = p.id;
    await claim(c, p.id);
    await submitBody(c, p.id, 0);
    const eh = (await read('evidenceHashOf', [p.id])) as Hex;
    await tx(c, 'poster', 'review', [p.id, 0, eh, false, toHex('not yet')]);
    expect(Number(await read('stateOf', [p.id]))).toBe(4); // Rejected
    await tx(c, 'poster', 'reverse', [p.id, 0, eh, toHex('reconsidered')]);
    t += DAY; // past cooling? no: reversal happened within cooling (only +10s). just normal close
    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(r, p.id);
    expect(b.outcome).toBe('ReversedAccepted');
    expect(b.verified).toBe(false);
    expect(b.resolution?.kind).toBe('verdict');
    expect(b.resolution?.acceptanceBasis).toBe('poster');
    expect(b.resolution?.verified).toBe(false);
    expect(b.resolution?.bilateral).toBe(true);
    expect(b.resolution?.subjective).toBe(true);
    expect(b.resolution?.reproducible).toBe(false);
    expect(b.resolution?.rewardSunk).toBe(false);
    expect(b.rejections).toHaveLength(1);
    expect(b.rejections[0]!.reasonText).toBe('not yet');
    expect(b.reversals).toHaveLength(1);
    expect(b.reversals[0]!.reasonText).toBe('reconsidered');
    expect(b.reviews[0]!.accepted).toBe(false);
    expect(b.coolingUntil).toBeGreaterThan(0n);
  });

  it('MAD rejected, cooling expires, finalizeReject sinks R+D and pays the caller the tip', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    idFinalReject = p.id;
    await claim(c, p.id);
    await submitBody(c, p.id, 0);
    const eh = (await read('evidenceHashOf', [p.id])) as Hex;
    await tx(c, 'poster', 'review', [p.id, 0, eh, false, toHex('no')]);
    const cooling = (await read('getBounty', [p.id])).coolingUntil as bigint;
    // strict: before coolingUntil it must not close
    await expect(tx(c, 'closer', 'finalizeReject', [p.id], cooling)).rejects.toThrow();
    await tx(c, 'closer', 'finalizeReject', [p.id], cooling + 1n);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(r, p.id);
    expect(b.outcome).toBe('RejectedBurned');
    expect(b.verified).toBe(false);
    expect(b.resolution?.kind).toBe('verdict');
    expect(b.resolution?.acceptanceBasis).toBe('none');
    expect(b.resolution?.rewardSunk).toBe(true); // R is sunk to BURN, never refunded
    expect(b.sunk).toBe(2n * R);
    expect(b.creditedByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
    expect(b.creditedByBeneficiary[V3_ADDR.poster.toLowerCase()] ?? 0n).toBe(0n);
    // Sunk is mirrored by exactly one BURN credit per leg; never double counted.
    const burnCredits = b.credits.filter((x) => x.beneficiary.toLowerCase() === '0x000000000000000000000000000000000000dead');
    expect(burnCredits.map((x) => x.leg).sort()).toEqual(['SinkReward', 'SinkStake']);
    expect(burnCredits.reduce((s, x) => s + x.amount, 0n)).toBe(2n * R);
    expect(b.credited).toBe(2n * R + T);
    expect(b.sunk).toBe(2n * R);
    // No fee on a burn.
    expect(b.creditedByBeneficiary[V3_ADDR.feeRecipient.toLowerCase()] ?? 0n).toBe(0n);
    expect(b.rejections[0]!.coolingUntil).toBe(cooling);
  });

  it('MAD review silence is a timeout that pays the worker and is NOT verified', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    idTimeout = p.id;
    await claim(c, p.id);
    await submitBody(c, p.id, 0);
    const deadline = (await read('getBounty', [p.id])).deadline as bigint;
    // strict expiry: at the deadline it cannot close
    await expect(tx(c, 'closer', 'expireReview', [p.id, 0, (await read('evidenceHashOf', [p.id])) as Hex], deadline)).rejects.toThrow();
    await tx(c, 'closer', 'expireReview', [p.id, 0, (await read('evidenceHashOf', [p.id])) as Hex], deadline + 1n);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(r, p.id);
    expect(b.outcome).toBe('TimeoutPaidWorker');
    expect(b.resolution).toEqual(expect.objectContaining({
      kind: 'timeout', acceptanceBasis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false,
      paidOnSilence: true, rewardSunk: false,
    }));
    expect(b.verified).toBe(false);
    expect(b.acceptanceBasis).toBe('none');
    expect(b.creditedByBeneficiary[V3_ADDR.worker.toLowerCase()]).toBe(R - v3FeeOn(R) + R);
    expect(b.creditedByBeneficiary[V3_ADDR.feeRecipient.toLowerCase()]).toBe(v3FeeOn(R));
    expect(b.creditedByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
    expect(b.creditedByBeneficiary[V3_ADDR.poster.toLowerCase()] ?? 0n).toBe(0n);
  });

  it('named judge silence is unresolved: D returned, R sunk, no fee', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.VerifiedJudge, V3_ADDR.judge);
    idUnresolved = p.id;
    const th = await termsHash(p.id);
    await tx(c, 'judge', 'acceptJudge', [p.id, th]);
    await claim(c, p.id);
    await submitBody(c, p.id, 0);
    const deadline = (await read('getBounty', [p.id])).deadline as bigint;
    await tx(c, 'closer', 'expireReview', [p.id, 0, (await read('evidenceHashOf', [p.id])) as Hex], deadline + 1n);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(r, p.id);
    expect(b.mode).toBe('VerifiedJudge');
    expect(b.judgeAccepted).toBe(true);
    expect(b.outcome).toBe('Unresolved');
    expect(b.resolution?.kind).toBe('unresolved');
    expect(b.resolution?.acceptanceBasis).toBe('none');
    expect(b.resolution?.rewardSunk).toBe(true);
    expect(b.resolution?.verified).toBe(false);
    expect(b.resolution?.bilateral).toBe(false);
    expect(b.verified).toBe(false);
    expect(b.sunk).toBe(R);
    expect(b.creditedByBeneficiary[V3_ADDR.worker.toLowerCase()]).toBe(R); // stake returned, reward not paid
    expect(b.creditedByBeneficiary[V3_ADDR.feeRecipient.toLowerCase()] ?? 0n).toBe(0n);
    expect(b.creditedByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
  });

  it('named judge accept and immediate named-judge rejection both reconcile', async () => {
    const c = { n: 0 };
    const a = await post(c, 'poster', MODE.VerifiedJudge, V3_ADDR.judge);
    idJudgeAccept = a.id;
    await tx(c, 'judge', 'acceptJudge', [a.id, await termsHash(a.id)]);
    await claim(c, a.id);
    await submitBody(c, a.id, 0);
    await tx(c, 'judge', 'review', [a.id, 0, (await read('evidenceHashOf', [a.id])) as Hex, true, toHex('ok')]);

    const b = await post(c, 'poster', MODE.VerifiedJudge, V3_ADDR.judge);
    idJudgeReject = b.id;
    await tx(c, 'judge', 'acceptJudge', [b.id, await termsHash(b.id)]);
    await claim(c, b.id);
    await submitBody(c, b.id, 0);
    await tx(c, 'judge', 'review', [b.id, 0, (await read('evidenceHashOf', [b.id])) as Hex, false, toHex('bad')]);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const ba = bounty(r, a.id);
    expect(ba.outcome).toBe('AcceptedJudge');
    expect(ba.verified).toBe(true);
    expect(ba.resolution?.kind).toBe('verdict');
    expect(ba.resolution?.acceptanceBasis).toBe('named-judge');
    expect(ba.resolution?.subjective).toBe(true); // the named judge's judgement, not an objective rule
    expect(ba.resolution?.reproducible).toBe(false);
    expect(ba.resolution?.bilateral).toBe(false);
    expect(ba.resolution?.rewardSunk).toBe(false);
    const bb = bounty(r, b.id);
    expect(bb.outcome).toBe('RejectedBurned');
    expect(bb.verified).toBe(false);
    expect(bb.resolution?.acceptanceBasis).toBe('none');
    expect(bb.resolution?.rewardSunk).toBe(true);
    expect(bb.rejections).toHaveLength(0); // named-judge rejection is immediate, no cooling event
    expect(bb.sunk).toBe(2n * R);
    // tip returned to poster by the judge's decision (not paid to the judge, who is not paid from forfeiture)
    expect(bb.creditedByBeneficiary[V3_ADDR.poster.toLowerCase()]).toBe(T);
    expect(bb.creditedByBeneficiary[V3_ADDR.judge.toLowerCase()] ?? 0n).toBe(0n);
  });

  it('deterministic rule settles atomically on submit as AcceptedRule', async () => {
    const c = { n: 0 };
    const commit = keccak256(inlineBody);
    const p = await post(c, 'poster', MODE.VerifiedRule, V3_ADDR.judge, { ruleCommitment: commit });
    idRule = p.id;
    await claim(c, p.id);
    await submitBody(c, p.id, 0);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(r, p.id);
    expect(b.mode).toBe('VerifiedRule');
    expect(b.outcome).toBe('AcceptedRule');
    expect(b.verified).toBe(true);
    expect(b.resolution?.kind).toBe('verdict');
    expect(b.resolution?.acceptanceBasis).toBe('exact-rule');
    expect(b.resolution?.reproducible).toBe(true); // anyone can recompute keccak256(body) == ruleCommitment
    expect(b.resolution?.subjective).toBe(false);
    expect(b.resolution?.bilateral).toBe(false);
    expect(b.resolution?.rewardSunk).toBe(false);
    expect(b.evidence[0]!.inline).toBe(true);
    expect(keccak256(b.evidence[0]!.body)).toBe(commit);
  });

  it('missing first delivery refunds R and sinks D; missing revised delivery sinks R+D; both are timeouts, never verified', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    idMissingFirst = p.id;
    await claim(c, p.id);
    let deadline = (await read('getBounty', [p.id])).deadline as bigint;
    await tx(c, 'closer', 'expireWork', [p.id, 0], deadline + 1n);

    const q = await post(c, 'poster2', MODE.MAD, V3_ADDR.judge);
    idMissingRevision = q.id;
    await claim(c, q.id, 'worker2');
    await tx(c, 'worker2', 'submit', [q.id, 0, { body: inlineBody, artifactDigest: inlineDigest, ref: '0x', encRef: '0x' }]);
    await tx(c, 'poster2', 'revise', [q.id, 0, (await read('evidenceHashOf', [q.id])) as Hex, toHex('improve the proof')]);
    deadline = (await read('getBounty', [q.id])).deadline as bigint;
    // revision one expired: round 1 is the claimed state
    await tx(c, 'closer', 'expireWork', [q.id, 1], deadline + 1n);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const bf = bounty(r, p.id);
    expect(bf.outcome).toBe('ExpiredMissingFirst');
    expect(bf.resolution?.kind).toBe('timeout');
    expect(bf.resolution?.verified).toBe(false);
    expect(bf.resolution?.acceptanceBasis).toBe('none');
    expect(bf.resolution?.rewardSunk).toBe(false); // R refunded to the poster; only D is sunk
    expect(bf.creditedByBeneficiary[V3_ADDR.poster.toLowerCase()]).toBe(R);
    expect(bf.sunk).toBe(R);
    expect(bf.creditedByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
    const br = bounty(r, q.id);
    expect(br.outcome).toBe('ExpiredMissingRevision');
    expect(br.resolution?.kind).toBe('timeout');
    expect(br.resolution?.verified).toBe(false);
    expect(br.resolution?.acceptanceBasis).toBe('none');
    expect(br.resolution?.rewardSunk).toBe(true); // after a revision, R and D are both sunk
    expect(br.revised).toBe(true);
    expect(br.round).toBe(1);
    expect(br.revisions).toHaveLength(1);
    expect(br.revisions[0]!.reasonText).toBe('improve the proof');
    expect(br.revisions[0]!.actor.toLowerCase()).toBe(V3_ADDR.poster2.toLowerCase());
    expect(br.revisions[0]!.round).toBe(1);
    expect(br.sunk).toBe(2n * R);
    expect(br.creditedByBeneficiary[V3_ADDR.poster2.toLowerCase()] ?? 0n).toBe(0n);
    expect(br.creditedByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
    expect(br.evidence).toHaveLength(1);
    expect(br.evidence[0]!.round).toBe(0);
  });

  it('expireOpen and cancel close an unclaimed bounty', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    idExpiredOpen = p.id;
    await tx(c, 'closer', 'expireOpen', [p.id], t + 8n * DAY);

    const q = await post(c, 'poster2', MODE.VerifiedJudge, V3_ADDR.judge);
    idCancelled = q.id;
    await tx(c, 'poster2', 'cancel', [q.id]);

    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const bo = bounty(r, p.id);
    expect(bo.outcome).toBe('ExpiredOpen');
    expect(bo.resolution?.kind).toBe('expired-open');
    expect(bo.resolution?.verified).toBe(false);
    expect(bo.resolution?.acceptanceBasis).toBe('none');
    expect(bo.resolution?.rewardSunk).toBe(false);
    expect(bo.creditedByBeneficiary[V3_ADDR.poster.toLowerCase()]).toBe(R);
    expect(bo.creditedByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
    const bc = bounty(r, q.id);
    expect(bc.outcome).toBe('Cancelled');
    expect(bc.resolution?.kind).toBe('cancelled');
    expect(bc.resolution?.verified).toBe(false);
    expect(bc.resolution?.acceptanceBasis).toBe('none');
    expect(bc.resolution?.rewardSunk).toBe(false);
    expect(bc.creditedByBeneficiary[V3_ADDR.poster2.toLowerCase()]).toBe(R + T);
  });

  it('all eleven outcomes are represented, resolution flags match the contract settlement, and totals agree with state', async () => {
    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const outcomes = new Set(r.bounties.map((b) => b.outcome));
    expect(outcomes).toEqual(new Set([
      'Accepted', 'ReversedAccepted', 'RejectedBurned', 'TimeoutPaidWorker', 'Unresolved', 'AcceptedJudge',
      'AcceptedRule', 'ExpiredMissingFirst', 'ExpiredMissingRevision', 'ExpiredOpen', 'Cancelled',
    ]));
    // Every outcome's resolution, checked against the contract:
    //  - verified only for a named judge (AcceptedJudge) or an exact rule (AcceptedRule);
    //  - MAD acceptance (Accepted, ReversedAccepted) is bilateral and NOT verified;
    //  - acceptanceBasis names who accepted; 'none' for anything that is not an acceptance;
    //  - subjective for a party's judgement (poster, named judge), reproducible only for the exact rule;
    //  - rewardSunk mirrors an actual SinkReward allocation of R to BURN in the contract's settlement;
    //  - a timeout is never verified.
    interface Expected {
      kind: string; basis: string; verified: boolean; bilateral: boolean;
      subjective: boolean; reproducible: boolean; rewardSunk: boolean;
    }
    const table: Record<string, Expected> = {
      Accepted: { kind: 'verdict', basis: 'poster', verified: false, bilateral: true, subjective: true, reproducible: false, rewardSunk: false },
      ReversedAccepted: { kind: 'verdict', basis: 'poster', verified: false, bilateral: true, subjective: true, reproducible: false, rewardSunk: false },
      AcceptedJudge: { kind: 'verdict', basis: 'named-judge', verified: true, bilateral: false, subjective: true, reproducible: false, rewardSunk: false },
      AcceptedRule: { kind: 'verdict', basis: 'exact-rule', verified: true, bilateral: false, subjective: false, reproducible: true, rewardSunk: false },
      RejectedBurned: { kind: 'verdict', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: true },
      TimeoutPaidWorker: { kind: 'timeout', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: false },
      ExpiredMissingFirst: { kind: 'timeout', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: false },
      ExpiredMissingRevision: { kind: 'timeout', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: true },
      Unresolved: { kind: 'unresolved', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: true },
      Cancelled: { kind: 'cancelled', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: false },
      ExpiredOpen: { kind: 'expired-open', basis: 'none', verified: false, bilateral: false, subjective: false, reproducible: false, rewardSunk: false },
    };
    expect(new Set(Object.keys(table))).toEqual(outcomes);
    for (const b of r.bounties) {
      const label = String(b.outcome);
      const e = table[label]!;
      expect(e, label).toBeDefined();
      expect(b.resolution, label).not.toBeNull();
      const res = b.resolution!;
      expect(res.kind, label).toBe(e.kind);
      expect(res.acceptanceBasis, label).toBe(e.basis);
      expect(b.acceptanceBasis, label).toBe(e.basis);
      expect(res.verified, label).toBe(e.verified);
      expect(b.verified, label).toBe(e.verified);
      expect(res.bilateral, label).toBe(e.bilateral);
      expect(res.subjective, label).toBe(e.subjective);
      expect(res.reproducible, label).toBe(e.reproducible);
      expect(res.rewardSunk, label).toBe(e.rewardSunk);
      // Contract truth: rewardSunk is exactly when the settlement emitted SinkReward for the full R.
      const sinkReward = b.sunkEvents.filter((k) => k.leg === 'SinkReward').reduce((s, k) => s + k.amount, 0n);
      expect(res.rewardSunk, label).toBe(sinkReward === b.reward);
      if (res.kind === 'timeout') expect(res.verified, label).toBe(false);
      if (res.verified) expect(['named-judge', 'exact-rule'], label).toContain(res.acceptanceBasis);
    }
    expect(r.bounties.map((b) => b.id)).toEqual(r.bounties.map((_, i) => BigInt(i + 1)));
    expect(r.totals.bounties).toBe(r.bounties.length);
    expect(r.totals.pending).toBe(0);
    expect(r.totals.credited).toBe(r.bounties.reduce((s, b) => s + b.credited, 0n));
    expect(r.totals.withdrawn).toBe(r.bounties.reduce((s, b) => s + b.withdrawn, 0n));
    expect(r.totals.outstanding).toBe(r.totals.credited - r.totals.withdrawn);
    expect(r.totals.sunk).toBe(r.bounties.reduce((s, b) => s + b.sunk, 0n));
    expect(r.totals.creditsOutstandingToBurn).toBe(r.totals.sunk); // nothing withdrawn from BURN yet
    expect(await read('totalOutstanding')).toBe(r.totals.outstanding);
    // WorkerReward is paid to the worker on every successful payment: verdict acceptances AND the
    // MAD timeout, which is paid (not verified). It is never paid on unresolved or burns.
    const paid = r.bounties.filter((b) => b.creditedByBeneficiary[V3_ADDR.worker.toLowerCase()] !== undefined
      && (b.creditedByBeneficiary[V3_ADDR.worker.toLowerCase()] ?? 0n) > b.reward);
    expect(paid.map((b) => b.outcome).sort()).toEqual(['Accepted', 'AcceptedJudge', 'AcceptedRule', 'ReversedAccepted', 'TimeoutPaidWorker']);
    expect(r.totals.byLeg.WorkerReward).toBe(paid.reduce((s, b) => s + b.reward - b.fee, 0n));
    // Fee is charged only on those successful payments, never on refunds/burns/unresolved.
    expect(r.totals.byLeg.Fee).toBe(paid.reduce((s, b) => s + b.fee, 0n));
  });

  it('chunking does not change the result and the terms/evidence hashes equal the contract views', async () => {
    const whole = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const one = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, chunkSize: 1 });
    expect(one.integrity.chunks).toBeGreaterThan(whole.integrity.chunks);
    expect(one.bounties).toEqual(whole.bounties);
    expect(one.totals).toEqual(whole.totals);
    expect(one.integrity.anchorBlockHash).toBe(whole.integrity.anchorBlockHash);
    expect(one.integrity.lastBlockHash).toBe(whole.integrity.lastBlockHash);

    const b = bounty(whole, idAccepted);
    expect(b.termsHash).toBe(await read('termsHashOf', [idAccepted]));
    expect(b.evidenceHash).toBe(await read('evidenceHashOf', [idAccepted]));
    expect(b.evidence[0]!.evidenceHash).toBe(computeEvidenceHashV3({
      chainId: BigInt(chain.chainId), core: chain.core, id: idAccepted, worker: V3_ADDR.worker, round: 0,
      body: inlineBody, artifactDigest: inlineDigest, ref: '0x', encRef: '0x',
    }));
  });

  it('a toBlock at the Submitted block replays the historical mid-lifecycle state and still reconciles', async () => {
    // Find the block where the timeout bounty was Submitted (not yet closed) and replay up to it.
    const whole = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(whole, idTimeout);
    const submitted = b.events.find((e) => e.name === 'Submitted')!;
    const mid = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, toBlock: submitted.blockNumber });
    const m = bounty(mid, idTimeout);
    expect(m.phase).toBe('Submitted');
    expect(m.outcome).toBeNull();
    expect(m.status).toBe('review');
    expect(m.resolution).toBeNull();
    expect(m.acceptanceBasis).toBe('none');
    expect(m.verified).toBe(false);
    expect(m.overdue).toBe(false);
    expect(mid.integrity.stateChecked).toBe(true);
  });

  it('partial history fails visibly: fromBlock after Posted, missing id, truncated logs', async () => {
    const whole = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(whole, idAccepted);
    const posted = b.events.find((e) => e.name === 'Posted')!;
    // Starting after the first Posted loses id 1's creation and breaks contiguity: MISSING_HISTORY or SEQUENCE.
    await expect(replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: posted.blockNumber + 1n }))
      .rejects.toMatchObject({ code: expect.stringMatching(/MISSING_HISTORY|SEQUENCE/) });

    // toBlock before the last bounty's Posted: contract state at toBlock is complete for that block,
    // so it reconciles to the shorter history.
    const last = r_last(whole);
    const lastPosted = last.events[0]!;
    const before = await replayV3(chain.publicClient as never, {
      chainId: chain.chainId, core: chain.core, fromBlock: 0, toBlock: lastPosted.blockNumber - 1n,
    });
    expect(before.bounties.map((x) => x.id)).not.toContain(last.id);
    // ... but claiming the whole range with a toBlock that is older than some scanned logs is impossible:
    // toBlock before a bounty exists while fromBlock is fine is simply a shorter, consistent history.

    // A client whose getLogs silently drops one log (the Posted of idAccepted) must fail visibly:
    // the next event for that bounty can no longer be placed in history.
    const lossy = Object.create(chain.publicClient as object) as typeof chain.publicClient;
    (lossy as any).getLogs = async (args: any) => {
      const logs = await chain.publicClient.getLogs(args as never);
      return logs.filter((l: any) => l.transactionHash.toLowerCase() !== posted.transactionHash.toLowerCase());
    };
    let threw: unknown = null;
    try {
      await replayV3(lossy as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    } catch (e) { threw = e; }
    expect(threw).toBeInstanceOf(V3ReplayError);
    expect((threw as V3ReplayError).code).toBe('MISSING_HISTORY');

    // Dropping the LAST placed event (the closing Closed of the highest id) is only detectable by
    // state reconciliation; it must still throw rather than return a partial history.
    const lossy2 = Object.create(chain.publicClient as object) as typeof chain.publicClient;
    const lastId = last.id;
    const lastClose = last.events[last.events.length - 1]!;
    expect(lastClose.name).toBe('Closed');
    (lossy2 as any).getLogs = async (args: any) => {
      const logs = await chain.publicClient.getLogs(args as never);
      return logs.filter((l: any) => l.transactionHash.toLowerCase() !== lastClose.transactionHash.toLowerCase());
    };
    await expect(replayV3(lossy2 as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 }))
      .rejects.toMatchObject({ code: expect.stringMatching(/STATE_MISMATCH|MISSING_HISTORY|SEQUENCE/) });
  });

  function r_last(r: V3Replay): V3BountyReplay { return r.bounties[r.bounties.length - 1]!; }

  it('configuration errors fail closed: wrong chain, missing explicit inputs, future toBlock', async () => {
    await expect(replayV3(chain.publicClient as never, { chainId: 8453, core: chain.core, fromBlock: 0 }))
      .rejects.toMatchObject({ code: 'CHAIN_MISMATCH' });
    await expect(replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: undefined as never }))
      .rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(replayV3(chain.publicClient as never, { chainId: chain.chainId, core: '0xnotanaddress' as never, fromBlock: 0 }))
      .rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    const head = await chain.publicClient.getBlockNumber({ cacheTime: 0 });
    await expect(replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, toBlock: head + 1000n }))
      .rejects.toMatchObject({ code: 'INVALID_CONFIG' });
  });

  it('a log returned for a contract that is not the core / an unrelated ABI is rejected', async () => {
    // Point the replay at the token address (not a v3 core): no v3 events, and FEE_RECIPIENT read fails.
    await expect(replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.token, fromBlock: 0 }))
      .rejects.toMatchObject({ code: expect.stringMatching(/RPC|UNKNOWN_EVENT|INVALID_CONFIG/) });
  });

  it('pending (not yet closed) bounties are reported as pending, not guessed', async () => {
    const c = { n: 0 };
    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge, { openUntil: t + 6n * DAY });
    await claim(c, p.id);
    const r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const b = bounty(r, p.id);
    expect(b.phase).toBe('Claimed');
    expect(b.status).toBe('working');
    expect(b.outcome).toBeNull();
    expect(b.resolution).toBeNull();
    expect(b.acceptanceBasis).toBe('none');
    expect(b.verified).toBe(false);
    expect(r.totals.pending).toBe(1);
    expect(b.overdue).toBe(false);
    expect(b.closesAt).toBe(b.deadline);
  });

  it('rejects a changed block hash within a chunk, across chunks, and for a log whose blockHash is not canonical', async () => {
    const head = await chain.publicClient.getBlockNumber({ cacheTime: 0 });
    const canonical1 = (await chain.publicClient.getBlock({ blockNumber: 1n })).hash as Hex;
    const altHash = ('0x' + 'ab'.repeat(32)) as Hex;
    expect(altHash).not.toBe(canonical1);

    // (a) The chunk's end block hash changes between the before/after reads of the same chunk.
    let a = 0;
    const within = Object.create(chain.publicClient as object) as typeof chain.publicClient;
    (within as any).getBlock = async (args: any) => {
      const blk = await chain.publicClient.getBlock(args as never);
      if (BigInt(args.blockNumber) === 1n && ++a >= 2) return { ...blk, hash: altHash };
      return blk;
    };
    await expect(replayV3(within as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, toBlock: head, chunkSize: 2 }))
      .rejects.toMatchObject({ code: 'REORG' });

    // (b) The anchor of the next chunk no longer matches the hash locked at the previous chunk's end.
    // Chunk [0,1] ends at block 1 with altHash; chunk [2,3] then reads the canonical block 1 as its anchor.
    let b = 0;
    const across = Object.create(chain.publicClient as object) as typeof chain.publicClient;
    (across as any).getBlock = async (args: any) => {
      const blk = await chain.publicClient.getBlock(args as never);
      if (BigInt(args.blockNumber) === 1n) {
        b++;
        return b <= 2 ? { ...blk, hash: altHash } : blk;
      }
      return blk;
    };
    await expect(replayV3(across as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, toBlock: head, chunkSize: 2 }))
      .rejects.toMatchObject({ code: 'REORG' });

    // (c) A log whose blockHash is not the canonical block hash is rejected, not replayed.
    const logs = await chain.publicClient.getLogs({ address: chain.core, fromBlock: 0n, toBlock: head });
    const target = logs[0]!;
    const badLog = Object.create(chain.publicClient as object) as typeof chain.publicClient;
    (badLog as any).getLogs = async (args: any) => {
      const ls = await chain.publicClient.getLogs(args as never);
      return ls.map((l: any) => l.transactionHash === target.transactionHash && l.logIndex === target.logIndex
        ? { ...l, blockHash: ('0x' + 'cd'.repeat(32)) } : l);
    };
    await expect(replayV3(badLog as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0, toBlock: head }))
      .rejects.toMatchObject({ code: 'REORG' });
  });

  it('typed external and encrypted deliveries replay structurally with no external fetch', async () => {
    const c = { n: 0 };
    const refText = 'https://evidence.example.invalid/b/1.json';
    const refHex = toHex(refText);
    const extDigest = keccak256(toHex('external artifact bytes, not on chain'));
    const pExt = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    await claim(c, pExt.id);
    await tx(c, 'worker', 'submit', [pExt.id, 0, { body: '0x', artifactDigest: extDigest, ref: refHex, encRef: '0x' }]);
    await tx(c, 'poster', 'review', [pExt.id, 0, (await read('evidenceHashOf', [pExt.id])) as Hex, true, toHex('ok')]);

    const encText = 'vault:v1:QUJDREVGR0hJSktMTU5PUA';
    const encHex = toHex(encText);
    const encDigest = keccak256(toHex('encrypted artifact ciphertext digest'));
    const pEnc = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    await claim(c, pEnc.id);
    await tx(c, 'worker', 'submit', [pEnc.id, 0, { body: '0x', artifactDigest: encDigest, ref: '0x', encRef: encHex }]);
    await tx(c, 'poster', 'review', [pEnc.id, 0, (await read('evidenceHashOf', [pEnc.id])) as Hex, true, toHex('ok')]);

    // The replay is a pure log/state reader: it must never dereference a typed reference.
    // Only the local anvil RPC transport may use fetch; any other URL would be an external fetch.
    const realFetch = (globalThis as any).fetch;
    let externalFetches = 0;
    let rpcFetches = 0;
    (globalThis as any).fetch = async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      if (url.startsWith(chain.rpcUrl)) { rpcFetches++; return realFetch(input, init); }
      externalFetches++;
      throw new Error(`replay must not fetch external content: ${url}`);
    };
    let r: V3Replay;
    try {
      r = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    } finally {
      (globalThis as any).fetch = realFetch;
    }
    expect(rpcFetches).toBeGreaterThan(0); // the interceptor was active for the RPC reads
    expect(externalFetches).toBe(0);

    const be = bounty(r, pExt.id);
    expect(be.outcome).toBe('Accepted');
    const eExt = be.evidence[0]!;
    expect(eExt.inline).toBe(false);
    expect(eExt.body).toBe('0x');
    expect(eExt.bodyText).toBeNull();
    expect(eExt.ref).toBe(refHex);
    expect(eExt.refText).toBe(refText);
    expect(eExt.encRef).toBe('0x');
    expect(eExt.encRefText).toBeNull();
    expect(eExt.artifactDigest).toBe(extDigest);
    expect(eExt.evidenceHash).toBe(await read('evidenceHashOf', [pExt.id]));
    expect(eExt.evidenceHash).toBe(computeEvidenceHashV3({
      chainId: BigInt(chain.chainId), core: chain.core, id: pExt.id, worker: V3_ADDR.worker, round: 0,
      body: '0x', artifactDigest: extDigest, ref: refHex, encRef: '0x',
    }));

    const bc = bounty(r, pEnc.id);
    expect(bc.outcome).toBe('Accepted');
    const eEnc = bc.evidence[0]!;
    expect(eEnc.inline).toBe(false);
    expect(eEnc.body).toBe('0x');
    expect(eEnc.ref).toBe('0x');
    expect(eEnc.refText).toBeNull();
    expect(eEnc.encRef).toBe(encHex);
    expect(eEnc.encRefText).toBe(encText);
    expect(eEnc.artifactDigest).toBe(encDigest);
    expect(eEnc.evidenceHash).toBe(await read('evidenceHashOf', [pEnc.id]));
    expect(r.integrity.stateReconciled).toBe(true);
  });

  it('digest mismatch fails the replay: inline artifactDigest != keccak256(body), and a tampered evidenceHash', async () => {
    const head = await chain.publicClient.getBlockNumber({ cacheTime: 0 });
    const submittedAbi = (madBountyCoreV3Abi as readonly any[]).find((x: any) => x.type === 'event' && x.name === 'Submitted');
    const nonIndexed = submittedAbi.inputs.filter((i: any) => !i.indexed);
    const logs = await chain.publicClient.getLogs({ address: chain.core, fromBlock: 0n, toBlock: head });
    const parsed = parseEventLogs({ abi: madBountyCoreV3Abi as never, logs: logs as never, strict: false }) as any[];
    const submitted = parsed.find((p) => p.eventName === 'Submitted' && p.args.id === idAccepted);
    expect(submitted).toBeTruthy();
    const raw = logs.find((l: any) => l.transactionHash === submitted.transactionHash && l.logIndex === submitted.logIndex)!;
    const values = decodeAbiParameters(nonIndexed as never, raw.data as Hex) as any[];
    const idxDigest = nonIndexed.findIndex((i: any) => i.name === 'artifactDigest');
    const idxEvidence = nonIndexed.findIndex((i: any) => i.name === 'evidenceHash');
    expect(values[idxDigest]).toBe(inlineDigest);

    const tamperedClient = (newData: Hex) => {
      const cl = Object.create(chain.publicClient as object) as typeof chain.publicClient;
      (cl as any).getLogs = async (args: any) => {
        const ls = await chain.publicClient.getLogs(args as never);
        return ls.map((l: any) => (l.transactionHash === raw.transactionHash && l.logIndex === raw.logIndex)
          ? { ...l, data: newData } : l);
      };
      return cl;
    };

    // artifactDigest no longer equals keccak256(body): the inline delivery is internally inconsistent.
    const badDigest = [...values];
    badDigest[idxDigest] = keccak256(toHex('some other content'));
    const err = await replayV3(tamperedClient(encodeAbiParameters(nonIndexed as never, badDigest as never)) as never,
      { chainId: chain.chainId, core: chain.core, fromBlock: 0 }).catch((e) => e);
    expect(err).toBeInstanceOf(V3ReplayError);
    expect((err as V3ReplayError).code).toBe('HASH_MISMATCH');
    expect((err as V3ReplayError).message).toMatch(/inline body digest does not equal artifactDigest/);

    // The event's evidenceHash must equal the hash recomputed from the delivery bytes.
    const badHash = [...values];
    badHash[idxEvidence] = ('0x' + '11'.repeat(32)) as Hex;
    const err2 = await replayV3(tamperedClient(encodeAbiParameters(nonIndexed as never, badHash as never)) as never,
      { chainId: chain.chainId, core: chain.core, fromBlock: 0 }).catch((e) => e);
    expect(err2).toBeInstanceOf(V3ReplayError);
    expect((err2 as V3ReplayError).code).toBe('HASH_MISMATCH');
    expect((err2 as V3ReplayError).message).toMatch(/evidenceHash/);
  });

  it('withdrawFor(BURN) after a sink moves real tokens and reconciles sink accounting against balances', async () => {
    const c = { n: 0 };
    const BURN = '0x000000000000000000000000000000000000dEaD' as Address;
    const bal = async (a: Address) => chain.publicClient.readContract({
      address: chain.token, abi: TOKEN_ABI, functionName: 'balanceOf', args: [a],
    }) as Promise<bigint>;

    const p = await post(c, 'poster', MODE.MAD, V3_ADDR.judge);
    await claim(c, p.id);
    await submitBody(c, p.id, 0);
    await tx(c, 'poster', 'review', [p.id, 0, (await read('evidenceHashOf', [p.id])) as Hex, false, toHex('no')]);
    const cooling = (await read('getBounty', [p.id])).coolingUntil as bigint;
    await tx(c, 'closer', 'finalizeReject', [p.id], cooling + 1n);

    const before = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const bb = bounty(before, p.id);
    expect(bb.sunk).toBe(2n * R);
    expect(bb.withdrawn).toBe(0n);
    expect(bb.withdrawals).toHaveLength(0);
    expect(bb.outstandingByBeneficiary[BURN.toLowerCase()]).toBe(2n * R);
    expect(before.totals.creditsOutstandingToBurn).toBe(before.totals.sunk);
    const coreBefore = await bal(chain.core);
    const burnBefore = await bal(BURN);
    expect(coreBefore).toBeGreaterThanOrEqual(2n * R);
    expect(burnBefore).toBe(0n);

    await tx(c, 'closer', 'withdrawFor', [p.id, BURN]);
    const after = await replayV3(chain.publicClient as never, { chainId: chain.chainId, core: chain.core, fromBlock: 0 });
    const ba = bounty(after, p.id);
    // Sunk is an allocation: it stays tallied when the allocation is later withdrawn.
    expect(ba.sunk).toBe(2n * R);
    expect(ba.withdrawals).toHaveLength(1);
    const w = ba.withdrawals[0]!;
    expect(w.beneficiary.toLowerCase()).toBe(BURN.toLowerCase());
    expect(w.caller.toLowerCase()).toBe(V3_ADDR.closer.toLowerCase());
    expect(w.amount).toBe(2n * R);
    expect(w.creditBefore).toBe(2n * R);
    expect(ba.withdrawn).toBe(2n * R);
    expect(ba.outstandingByBeneficiary[BURN.toLowerCase()]).toBe(0n);
    expect(ba.outstandingByBeneficiary[V3_ADDR.closer.toLowerCase()]).toBe(T);
    expect(ba.outstanding).toBe(T);
    expect(after.totals.creditsOutstandingToBurn).toBe(before.totals.creditsOutstandingToBurn - 2n * R);
    expect(after.totals.withdrawn - before.totals.withdrawn).toBe(2n * R);
    expect(after.totals.outstanding).toBe(before.totals.outstanding - 2n * R);
    expect(after.totals.sunk).toBe(before.totals.sunk);

    const coreAfter = await bal(chain.core);
    const burnAfter = await bal(BURN);
    expect(coreBefore - coreAfter).toBe(2n * R);
    expect(burnAfter - burnBefore).toBe(2n * R);
    // Replayed accounting equals the actual token movement.
    expect(after.totals.withdrawn - before.totals.withdrawn).toBe(coreBefore - coreAfter);

    // The sink credit is consumed: a second withdrawal has nothing to pay.
    await expect(tx(c, 'closer', 'withdrawFor', [p.id, BURN])).rejects.toThrow();
  });
});
