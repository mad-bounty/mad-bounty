// PURE: role-aware v3 actions, settlement reasons, deadlines, readable history and post validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, stringToHex, type Address, type Hex } from 'viem';
import type { V3BountyReplay, V3OutcomeName } from '@mad-bounty/sdk';
import {
  actionInput, buildPostV3, deadlineRows, EMPTY_POST, historyOf, outcomeReason, roleOf, unsignedExport,
  v3Actions, MODE_LABEL, V3_MAX_REVISIONS, type V3JobLike, type PostDraft,
} from '../src/v3/model';

const A = '0x1111111111111111111111111111111111111111' as Address;
const B = '0x2222222222222222222222222222222222222222' as Address;
const C = '0x3333333333333333333333333333333333333333' as Address;
const H = `0x${'ab'.repeat(32)}` as Hex;
const NOW = 1_000_000;

function job(patch: Partial<V3JobLike> = {}): V3JobLike {
  return {
    id: 7n, mode: 'MAD', phase: 'Open', poster: A, worker: null, judge: null, judgeAccepted: false,
    round: 0, deadline: BigInt(NOW + 100), coolingUntil: 0n, openUntil: BigInt(NOW + 100), evidenceHash: H,
    outstandingByBeneficiary: {}, ...patch,
  };
}
const ids = (x: { id: string }[]) => x.map((a) => a.id);

test('roleOf names poster, worker, judge and observer', () => {
  assert.equal(roleOf(job(), A), 'poster');
  assert.equal(roleOf(job({ phase: 'Claimed', worker: B }), B), 'worker');
  assert.equal(roleOf(job({ mode: 'VerifiedJudge', judge: C }), C), 'judge');
  assert.equal(roleOf(job({ mode: 'MAD', judge: C }), C), 'observer');
  assert.equal(roleOf(job(), undefined), 'observer');
});

test('Open: poster can cancel, judge consents, others claim only after consent, expiry needs the deadline passed', () => {
  assert.deepEqual(ids(v3Actions(job(), A, NOW)), ['cancel']);
  const judgeJob = job({ mode: 'VerifiedJudge', judge: C });
  assert.deepEqual(ids(v3Actions(judgeJob, C, NOW)), ['acceptJudge']);
  const blocked = v3Actions(judgeJob, B, NOW);
  assert.deepEqual(ids(blocked), ['claim']);
  assert.equal(blocked[0]!.enabled, false);
  assert.match(blocked[0]!.reason!, /judge must accept/i);
  const open = v3Actions(job({ mode: 'VerifiedJudge', judge: C, judgeAccepted: true }), B, NOW);
  assert.equal(open.find((a) => a.id === 'claim')?.enabled, true);
  assert.deepEqual(ids(v3Actions(job(), B, NOW)), ['claim']);
  // inclusive deadline: at openUntil still not expired; one second later it is
  assert.deepEqual(ids(v3Actions(job(), B, NOW + 100)), ['claim']);
  assert.deepEqual(ids(v3Actions(job(), B, NOW + 101)), ['claim', 'expireOpen']);
  assert.deepEqual(ids(v3Actions(job(), A, NOW + 101)), ['cancel', 'expireOpen']);
  // the judge never gets a claim action
  assert.equal(ids(v3Actions(judgeJob, C, NOW + 101)).includes('claim'), false);
});

test('Claimed: only the worker submits; anyone can close a missed work deadline', () => {
  const j = job({ phase: 'Claimed', worker: B, round: 0 });
  assert.deepEqual(ids(v3Actions(j, B, NOW)), ['submit']);
  assert.equal(v3Actions(j, B, NOW)[0]!.round, 0);
  assert.deepEqual(ids(v3Actions(j, A, NOW)), []);
  assert.deepEqual(ids(v3Actions(j, A, NOW + 101)), ['expireWork']);
  assert.deepEqual(ids(v3Actions(j, B, NOW + 101)), ['submit', 'expireWork']);
});

test('Submitted: the reviewer depends on mode; revise stops at the revision limit; silence closes after the deadline', () => {
  const mad = job({ phase: 'Submitted', worker: B, round: 1 });
  assert.deepEqual(ids(v3Actions(mad, A, NOW)), ['reviewAccept', 'reviewReject', 'revise']);
  assert.deepEqual(ids(v3Actions(mad, B, NOW)), []);
  assert.deepEqual(ids(v3Actions(mad, A, NOW + 101)), ['reviewAccept', 'reviewReject', 'revise', 'expireReview']);
  const maxed = job({ phase: 'Submitted', worker: B, round: V3_MAX_REVISIONS });
  const revise = v3Actions(maxed, A, NOW).find((a) => a.id === 'revise')!;
  assert.equal(revise.enabled, false);
  assert.match(revise.reason!, /maximum/i);
  const judged = job({ mode: 'VerifiedJudge', phase: 'Submitted', worker: B, judge: C, judgeAccepted: true });
  assert.deepEqual(ids(v3Actions(judged, C, NOW)), ['reviewAccept', 'reviewReject', 'revise']);
  assert.deepEqual(ids(v3Actions(judged, A, NOW)), []);
  assert.match(v3Actions(judged, A, NOW + 101)[0]!.why, /unresolved/i);
  // deterministic rule has no reviewer: submission resolves it atomically
  const ruled = job({ mode: 'VerifiedRule', phase: 'Submitted', worker: B });
  assert.deepEqual(ids(v3Actions(ruled, A, NOW)), []);
  assert.deepEqual(ids(v3Actions(ruled, B, NOW)), []);
});

test('Rejected: only the poster reverses, only during cooling; finalize after cooling', () => {
  const j = job({ phase: 'Rejected', worker: B, round: 0, coolingUntil: BigInt(NOW + 86_400) });
  assert.deepEqual(ids(v3Actions(j, A, NOW)), ['reverse']);
  assert.equal(v3Actions(j, A, NOW)[0]!.enabled, true);
  assert.deepEqual(ids(v3Actions(j, B, NOW)), []);
  assert.equal(v3Actions(j, A, NOW + 86_401).find((a) => a.id === 'reverse')!.enabled, false);
  assert.deepEqual(ids(v3Actions(j, B, NOW + 86_401)), ['finalizeReject']);
  // a named-judge rejection is immediate: no reverse, coolingUntil is already past
  const judged = job({ mode: 'VerifiedJudge', phase: 'Rejected', worker: B, judge: C, coolingUntil: 0n });
  assert.equal(ids(v3Actions(judged, A, NOW)).includes('reverse'), false);
  assert.deepEqual(ids(v3Actions(judged, B, NOW)), ['finalizeReject']);
});

test('withdrawals: own credit and fixed-beneficiary credits for anyone', () => {
  const j = job({ phase: 'Closed', worker: B, outstandingByBeneficiary: { [B]: 50n, [C]: 10n } });
  assert.deepEqual(ids(v3Actions(j, B, NOW, 50n)), ['withdraw', 'withdrawFor']);
  const other = v3Actions(j, B, NOW, 50n).find((a) => a.id === 'withdrawFor')!;
  assert.equal(other.beneficiary, C);
  assert.match(other.label, /for 0x3333/);
  assert.deepEqual(ids(v3Actions(j, A, NOW, 0n)), ['withdrawFor', 'withdrawFor']);
  assert.deepEqual(ids(v3Actions(j, A, NOW)), ['withdrawFor', 'withdrawFor']);
});

test('every outcome has a plain-language settlement reason with the right verified flag', () => {
  const outcomes: V3OutcomeName[] = ['None', 'Cancelled', 'ExpiredOpen', 'Accepted', 'ReversedAccepted', 'RejectedBurned', 'TimeoutPaidWorker',
    'ExpiredMissingFirst', 'ExpiredMissingRevision', 'AcceptedJudge', 'Unresolved', 'AcceptedRule'];
  for (const o of outcomes) {
    const r = outcomeReason(o);
    assert.ok(r.title.length > 3 && r.text.length > 20, o);
  }
  assert.equal(outcomeReason('AcceptedRule').verified, true);
  assert.equal(outcomeReason('AcceptedJudge').verified, true);
  assert.equal(outcomeReason('Accepted').verified, false);
  assert.match(outcomeReason('RejectedBurned').text, /dead.address/i);
  assert.equal(outcomeReason('TimeoutPaidWorker').verified, false);
  assert.match(outcomeReason('TimeoutPaidWorker').text, /not verified/i);
  assert.match(outcomeReason('Unresolved').text, /sunk/i);
  assert.match(outcomeReason('RejectedBurned').text, /never paid from forfeiture/i);
  assert.equal(outcomeReason(null).title, 'Still open');
  assert.equal(MODE_LABEL.VerifiedRule.includes('deterministic'), true);
});

test('deadlineRows marks the active deadline per phase', () => {
  const open = deadlineRows(job(), NOW);
  assert.equal(open.length, 1);
  assert.equal(open[0]!.active, true);
  assert.equal(open[0]!.passed, false);
  const review = deadlineRows(job({ phase: 'Submitted', deadline: BigInt(NOW - 1) }), NOW);
  assert.equal(review.find((r) => r.key === 'review')?.passed, true);
  const cooling = deadlineRows(job({ phase: 'Rejected', coolingUntil: BigInt(NOW + 5) }), NOW);
  assert.equal(cooling.find((r) => r.key === 'cooling')?.active, true);
});

test('historyOf is chronological and readable: evidence, reasons, credits and withdrawals', () => {
  const b = {
    id: 1n, outcome: 'RejectedBurned',
    evidence: [{ round: 0, worker: B, evidenceHash: H, submittedAt: 1n, reviewDeadline: 2n, body: '0x', bodyText: 'the final report', artifactDigest: H,
      ref: '0x', refText: null, encRef: '0x', encRefText: null, inline: true, blockNumber: 10n, logIndex: 1, transactionHash: H }],
    revisions: [{ round: 1, fromRound: 0, actor: A, previousEvidenceHash: H, newDeadline: 3n, reason: '0x', reasonText: 'please add tests', timestamp: 1n, blockNumber: 11n, logIndex: 0, transactionHash: H }],
    reviews: [{ round: 0, actor: A, evidenceHash: H, accepted: false, reason: '0x', reasonText: 'missing tests', timestamp: 1n, blockNumber: 12n, logIndex: 0, transactionHash: H }],
    rejections: [{ round: 0, actor: A, evidenceHash: H, coolingUntil: 86_400n, reason: '0x', reasonText: 'no', timestamp: 1n, blockNumber: 12n, logIndex: 1, transactionHash: H }],
    reversals: [], credits: [{ beneficiary: A, leg: 'RewardRefund', legCode: 0, amount: 5n, blockNumber: 13n, logIndex: 0, transactionHash: H }],
    sunkEvents: [{ amount: 100n, leg: 'SinkReward', legCode: 7, blockNumber: 13n, logIndex: 1, transactionHash: H }],
    withdrawals: [{ beneficiary: A, caller: C, amount: 5n, creditBefore: 5n, blockNumber: 14n, logIndex: 0, transactionHash: H }],
    resolution: { kind: 'verdict', outcome: 'RejectedBurned', acceptanceBasis: 'none', verified: false, subjective: false, reproducible: false, bilateral: false, paidOnSilence: false, rewardSunk: true, by: A, at: 13n, transactionHash: H },
  } as unknown as V3BountyReplay;
  const h = historyOf(b);
  assert.deepEqual(h.map((x) => x.kind), ['evidence', 'revision', 'review', 'rejection', 'credit', 'sunk', 'close', 'withdrawal']);
  assert.match(h[0]!.detail!, /the final report/);
  assert.match(h[1]!.detail!, /please add tests/);
  assert.match(h[2]!.title, /Rejected by/);
  assert.match(h[6]!.title, /Rejected$/);
  assert.equal(h[7]!.amount, 5n);
});

test('buildPostV3 validates the exact contract bounds and builds SDK params', () => {
  const base: PostDraft = { ...EMPTY_POST, reward: '100', tip: '5', spec: 'deliver the report', openHours: '24' };
  const ok = buildPostV3(base, NOW, A);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.params.reward, 100n);
    assert.equal(ok.params.tip, 5n);
    assert.equal(ok.params.workWindow, 86400);
    assert.equal(ok.params.openUntil, BigInt(NOW + 86400));
    assert.equal(ok.params.mode, 'MAD');
  }
  const tooTip = buildPostV3({ ...base, tip: '6' }, NOW, A);
  assert.equal(tooTip.ok, false);
  if (!tooTip.ok) assert.match(tooTip.errors.join(' '), /5% of the reward/);
  assert.equal(buildPostV3({ ...base, tip: '0' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, reward: '0' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, reward: '1.5' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, workHours: '23' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, reviewHours: '721' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, openHours: '0' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, spec: '   ' }, NOW, A).ok, false);
  assert.equal(buildPostV3({ ...base, spec: 'x'.repeat(2049) }, NOW, A).ok, false);
  const noJudge = buildPostV3({ ...base, mode: 'VerifiedJudge' }, NOW, A);
  assert.equal(noJudge.ok, false);
  assert.equal(buildPostV3({ ...base, mode: 'VerifiedJudge', judge: A }, NOW, A).ok, false);
  const judge = buildPostV3({ ...base, mode: 'VerifiedJudge', judge: C }, NOW, A);
  assert.equal(judge.ok, true);
  if (judge.ok) assert.equal(judge.params.mode === 'VerifiedJudge' && judge.params.judge, C);
  const noRule = buildPostV3({ ...base, mode: 'VerifiedRule' }, NOW, A);
  assert.equal(noRule.ok, false);
  const rule = buildPostV3({ ...base, mode: 'VerifiedRule', ruleBody: 'exact body' }, NOW, A);
  assert.equal(rule.ok, true);
  if (rule.ok) {
    assert.equal(rule.params.mode === 'VerifiedRule' && rule.params.ruleCommitment, keccak256(stringToHex('exact body')));
  }
  // NO trimming on ruleBody: whitespace is preserved
  const ruleWithSpace = buildPostV3({ ...base, mode: 'VerifiedRule', ruleBody: ' exact body ' }, NOW, A);
  assert.equal(ruleWithSpace.ok, true);
  if (ruleWithSpace.ok) {
    assert.equal(ruleWithSpace.params.mode === 'VerifiedRule' && ruleWithSpace.params.ruleCommitment, keccak256(stringToHex(' exact body ')));
    assert.notEqual(ruleWithSpace.params.mode === 'VerifiedRule' && ruleWithSpace.params.ruleCommitment, keccak256(stringToHex('exact body')));
  }
  // Empty string is now rejected (must be 1..2048 bytes)
  const emptyRule = buildPostV3({ ...base, mode: 'VerifiedRule', ruleBody: '' }, NOW, A);
  assert.equal(emptyRule.ok, false);
  if (!emptyRule.ok) assert.match(emptyRule.errors.join(' '), /1 to 2048/i);
});

test('unsignedExport carries the exact approval amount and never signs', () => {
  const plan = {
    approval: { chainId: 31337, from: A, to: B, data: '0x095ea7b3' as Hex, value: 0n, amount: 105n, spender: C },
    transaction: { chainId: 31337, from: A, to: C, data: '0x1234' as Hex, value: 0n },
  };
  const out = JSON.parse(unsignedExport(A, plan, 'Post a v3 bounty'));
  assert.equal(out.schema, 'mad-bounty-v3-unsigned/1');
  assert.equal(out.sender, A);
  assert.equal(out.transactions.length, 2);
  assert.equal(out.transactions[0].kind, 'approval');
  assert.equal(out.transactions[0].exactAmount, '105');
  assert.equal(out.transactions[0].spender, C);
  assert.equal(out.transactions[0].to, B);
  assert.equal(out.transactions[1].kind, 'action');
  assert.equal(out.transactions[1].to, C);
  const noApproval = JSON.parse(unsignedExport(A, { transaction: plan.transaction }, 'x'));
  assert.equal(noApproval.transactions.length, 1);
});

test('actionInput maps UI actions to SDK actions with exact round and evidence hash', () => {
  const j = { id: 9n, round: 2, evidenceHash: H, termsHash: H, mode: 'MAD' as const, ruleCommitment: H };
  assert.deepEqual(actionInput({ id: 'claim', label: '', why: '', enabled: true, role: 'worker' }, j, {}), { action: 'claim', id: 9n, termsHash: H });
  assert.deepEqual(actionInput({ id: 'submit', label: '', why: '', enabled: true, role: 'worker', round: 2 }, j, { body: 'hi' }), { action: 'submit', id: 9n, round: 2, delivery: { body: stringToHex('hi') } });
  const reject = actionInput({ id: 'reviewReject', label: '', why: '', enabled: true, role: 'poster', round: 2, evidenceHash: H }, j, { feedback: 'no' });
  assert.equal(reject.action, 'review');
  assert.equal(reject.action === 'review' && reject.accepted, false);
  assert.equal(reject.action === 'review' && reject.feedback, stringToHex('no'));
  assert.equal(actionInput({ id: 'revise', label: '', why: '', enabled: true, role: 'poster', round: 2, evidenceHash: H }, j, { feedback: 'again' }).action, 'revise');
  assert.deepEqual(actionInput({ id: 'withdrawFor', label: '', why: '', enabled: true, role: 'anyone', beneficiary: B }, j, {}), { action: 'withdrawFor', id: 9n, beneficiary: B });
  assert.equal(actionInput({ id: 'expireReview', label: '', why: '', enabled: true, role: 'anyone', round: 2, evidenceHash: H }, j, {}).action, 'expireReview');
  const ruleJob = { ...j, mode: 'VerifiedRule' as const, ruleCommitment: keccak256(stringToHex('  raw bytes  ')) };
  assert.throws(() => actionInput({ id: 'claim', label: '', why: '', enabled: true, role: 'worker' }, ruleJob, { body: 'raw bytes' }), /does not match/);
  const exact = actionInput({ id: 'claim', label: '', why: '', enabled: true, role: 'worker' }, ruleJob, { body: '  raw bytes  ' });
  assert.equal(exact.action === 'claim' && exact.candidateBody, stringToHex('  raw bytes  '));
  assert.throws(() => actionInput({ id: 'submit', label: '', why: '', enabled: true, role: 'worker' }, ruleJob, { body: 'raw bytes' }), /does not match/);
  const submitted = actionInput({ id: 'submit', label: '', why: '', enabled: true, role: 'worker', round: 2 }, ruleJob, { body: '  raw bytes  ' });
  assert.equal(submitted.action === 'submit' && submitted.delivery.body, stringToHex('  raw bytes  '));
});
