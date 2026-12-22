// PURE: v3 preview model. Turns a v3 replay record into role-aware actions, plain-language
// settlement reasons and a readable history. No network, no wallet, no DOM.
import { keccak256, stringToHex, isAddress, getAddress, type Address, type Hex } from 'viem';
import type {
  ActionV3, PostV3, V3BountyReplay, V3ModeName, V3OutcomeName, V3Phase,
} from '@mad-bounty/sdk';
import { V3_MODE_NAMES, V3_STATE_NAMES, V3_OUTCOME_NAMES, V3_ZERO_ADDRESS, type JobV3 } from '@mad-bounty/sdk';
import { validateRuleCandidate } from './ruleConfirmation';
import { usdcShort, shortAddr } from '../model/format';

export const V3_MAX_REVISIONS = 3;
export const V3_COOLING_SECONDS = 86_400;

const eq = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const n = (v: bigint | number) => Number(v);

export type V3Role = 'poster' | 'worker' | 'judge' | 'observer';

export function roleOf(job: Pick<V3BountyReplay, 'poster' | 'worker' | 'judge' | 'mode'>, me?: Address | null): V3Role {
  if (!me) return 'observer';
  if (eq(me, job.poster)) return 'poster';
  if (eq(me, job.worker)) return 'worker';
  if (job.mode === 'VerifiedJudge' && eq(me, job.judge)) return 'judge';
  return 'observer';
}

export const ROLE_LABEL: Record<V3Role, string> = {
  poster: 'You are the poster', worker: 'You are the worker', judge: 'You are the named judge', observer: 'You are an observer',
};

export type V3ActionId =
  | 'cancel' | 'expireOpen' | 'acceptJudge' | 'claim' | 'submit' | 'expireWork'
  | 'reviewAccept' | 'reviewReject' | 'revise' | 'reverse' | 'expireReview' | 'finalizeReject'
  | 'withdraw' | 'withdrawFor';

export interface V3Action {
  id: V3ActionId;
  label: string;
  why: string;
  enabled: boolean;
  reason?: string;
  danger?: boolean;
  /** Which party the action belongs to. 'anyone' actions are permissionless closes or withdrawals. */
  role: V3Role | 'anyone';
  round?: number;
  evidenceHash?: Hex;
  beneficiary?: Address;
}

/** Direct read for public detail. Event-only fields are deliberately absent. */
export function snapshotJob(job: JobV3) {
  const mode = V3_MODE_NAMES[job.mode], phase = V3_STATE_NAMES[job.state], outcome = V3_OUTCOME_NAMES[job.outcome];
  if (!mode || !phase || phase === 'None' || !outcome) throw new Error('Unknown v3 state.');
  return {
    ...job, mode, outcome: outcome === 'None' ? null : outcome,
    judge: job.judge === V3_ZERO_ADDRESS ? null : job.judge,
    worker: job.worker === V3_ZERO_ADDRESS ? null : job.worker,
    phase: phase as V3Phase,
    fee: job.reward / 20n, outstandingByBeneficiary: {},
  };
}

export type V3JobLike = Pick<V3BountyReplay,
  'id' | 'mode' | 'phase' | 'poster' | 'worker' | 'judge' | 'judgeAccepted' | 'round' | 'deadline'
  | 'coolingUntil' | 'openUntil' | 'evidenceHash' | 'outstandingByBeneficiary'>;

/**
 * Role-aware actions for a v3 bounty at `now` (unix seconds). Mirrors the SDK preflight: deadlines are
 * inclusive (an action is open while now <= deadline; expiry needs now > deadline). Only actions the
 * viewer could take (their role, or a permissionless close/withdrawal) are listed.
 */
export function v3Actions(job: V3JobLike, me: Address | null | undefined, now: number, myCredit?: bigint): V3Action[] {
  const out: V3Action[] = [];
  const role = roleOf(job, me);
  const phase: V3Phase = job.phase;
  const past = (t: bigint) => now > n(t);

  if (phase === 'Open') {
    if (role === 'poster') {
      out.push({ id: 'cancel', role: 'poster', label: 'Cancel before claim', why: 'Returns the reward and tip to you. No fee.', enabled: true });
    }
    if (job.mode === 'VerifiedJudge' && role === 'judge') {
      if (!job.judgeAccepted) {
        out.push({ id: 'acceptJudge', role: 'judge', label: 'Accept judge role', why: 'Consents to the exact funded terms (termsHash) before any worker can claim.', enabled: true });
      }
    }
    if (me && role !== 'poster' && role !== 'judge') {
      const blocked = job.mode === 'VerifiedJudge' && !job.judgeAccepted;
      out.push({
        id: 'claim', role: 'worker', label: 'Claim and stake', why: 'Stake an amount equal to the reward. Claim binds the exact termsHash.',
        enabled: !blocked, reason: blocked ? 'The named judge must accept the terms first.' : undefined,
      });
    }
    if (past(job.openUntil)) {
      out.push({ id: 'expireOpen', role: 'anyone', label: 'Close expired open bounty', why: 'The open deadline passed with no claim. Reward and tip return to the poster.', enabled: true });
    }
  }

  if (phase === 'Claimed') {
    if (role === 'worker') {
      out.push({ id: 'submit', role: 'worker', label: 'Submit delivery', why: `Round ${job.round}: the delivery binds the round and its evidence hash.`, enabled: true, round: job.round });
    }
    if (past(job.deadline)) {
      out.push({ id: 'expireWork', role: 'anyone', label: 'Close missed work deadline', why: 'A first miss refunds the reward and sinks the stake; a missed revision sinks both.', enabled: true, round: job.round });
    }
  }

  if (phase === 'Submitted') {
    const reviewer: V3Role | null = job.mode === 'MAD' ? 'poster' : job.mode === 'VerifiedJudge' ? 'judge' : null;
    if (reviewer && role === reviewer) {
      const round = job.round, evidenceHash = job.evidenceHash;
      out.push({ id: 'reviewAccept', role: reviewer, label: 'Accept delivery', why: job.mode === 'MAD' ? 'Bilateral acceptance: credits the worker reward − fee + stake. Not verified.' : 'Verified acceptance by the named judge. Subjective, not reproducible.', enabled: true, round, evidenceHash });
      out.push({ id: 'reviewReject', role: reviewer, label: 'Reject delivery', why: job.mode === 'MAD' ? 'Rejection sinks reward and stake after a 24h cooling window. You can reverse it during cooling.' : 'A named-judge rejection sinks reward and stake immediately.', enabled: true, danger: true, round, evidenceHash });
      out.push({
        id: 'revise', role: reviewer, label: 'Request a revision', why: `Asks for a bounded revision with a reason (round ${job.round} → ${job.round + 1}).`,
        enabled: job.round < V3_MAX_REVISIONS, reason: job.round < V3_MAX_REVISIONS ? undefined : 'The maximum of 3 revisions is reached.', round, evidenceHash,
      });
    }
    if (reviewer && past(job.deadline)) {
      out.push({
        id: 'expireReview', role: 'anyone', label: 'Close review deadline', why: job.mode === 'MAD'
          ? 'Poster silence past the review deadline pays the worker as a timeout — not verified work.'
          : 'Judge silence is unresolved: the stake returns to the worker and the reward is sunk. Silence never pays the worker as verified.',
        enabled: true, round: job.round, evidenceHash: job.evidenceHash,
      });
    }
  }

  if (phase === 'Rejected') {
    if (job.mode === 'MAD' && role === 'poster') {
      const open = now <= n(job.coolingUntil);
      out.push({
        id: 'reverse', role: 'poster', label: 'Reverse the rejection', why: 'Only the poster can reverse a MAD rejection, and only during the 24h cooling window. The delivery becomes accepted.',
        enabled: open, reason: open ? undefined : 'The cooling window has ended.', round: job.round, evidenceHash: job.evidenceHash,
      });
    }
    if (past(job.coolingUntil)) {
      out.push({ id: 'finalizeReject', role: 'anyone', label: 'Finalize rejection', why: 'After cooling, the reward and stake go to the dead-address sink. A rejecting party is never paid from forfeiture.', enabled: true });
    }
  }

  if (me && myCredit !== undefined && myCredit > 0n) {
    out.push({ id: 'withdraw', role: 'anyone', label: `Withdraw ${usdcShort(myCredit)}`, why: 'Pull your credited balance. Credits are accounting entries, not cash.', enabled: true });
  }
  for (const [who, amount] of Object.entries(job.outstandingByBeneficiary ?? {})) {
    if (amount > 0n && !eq(who, me)) {
      out.push({ id: 'withdrawFor', role: 'anyone', beneficiary: who as Address, label: `Withdraw ${usdcShort(amount)} for ${shortAddr(who)}`, why: 'Fixed-beneficiary pull credit. Anyone can trigger it; the tokens always go to the beneficiary.', enabled: true });
    }
  }
  return out;
}

// ------------------------------------------------------------------ settlement reasons

export interface SettlementReason { title: string; text: string; verified: boolean | null; tone: 'ok' | 'warn' | 'danger' | 'muted' }

const REASONS: Record<V3OutcomeName, SettlementReason> = {
  None: { title: 'Still open', text: 'No outcome yet. The bounty is still in progress.', verified: null, tone: 'muted' },
  Cancelled: { title: 'Cancelled by the poster', text: 'The poster cancelled before any claim. Reward and tip were returned to the poster. No fee.', verified: null, tone: 'muted' },
  ExpiredOpen: { title: 'Expired unclaimed', text: 'The open deadline passed before anyone claimed. Reward and tip were returned to the poster. No fee.', verified: null, tone: 'muted' },
  Accepted: { title: 'Accepted by the poster (MAD)', text: 'Bilateral acceptance: the worker is credited reward − fee + stake. This is the poster\'s judgement, not verified work.', verified: false, tone: 'ok' },
  ReversedAccepted: { title: 'Rejection reversed by the poster', text: 'The poster reversed a MAD rejection during the 24h cooling window. The delivery is accepted: worker credited reward − fee + stake. Bilateral, not verified.', verified: false, tone: 'ok' },
  RejectedBurned: { title: 'Rejected', text: 'Reward and worker stake were credited to the dead-address sink after cooling (immediately for a named judge). Token supply is unchanged. A rejecting party is never paid from forfeiture.', verified: null, tone: 'danger' },
  TimeoutPaidWorker: { title: 'Paid on poster silence', text: 'The poster stayed silent past the review deadline, so the worker was paid as a timeout. A timeout is not acceptance and not verified work.', verified: false, tone: 'warn' },
  ExpiredMissingFirst: { title: 'First delivery missed', text: 'The worker missed the first delivery deadline. The reward was refunded to the poster and the worker stake went to the dead-address sink.', verified: null, tone: 'danger' },
  ExpiredMissingRevision: { title: 'Revision deadline missed', text: 'The worker missed a revised delivery deadline. Reward and stake went to the dead-address sink; the poster does not receive them.', verified: null, tone: 'danger' },
  AcceptedJudge: { title: 'Accepted by the named judge', text: 'The named judge accepted the delivery. Verified by that judge\'s judgement — subjective, not reproducible by anyone else.', verified: true, tone: 'ok' },
  Unresolved: { title: 'Unresolved: judge silent', text: 'The named judge stayed silent past the deadline. The worker stake was returned and the reward was sunk. No fee. Silence never pays the worker as verified.', verified: null, tone: 'warn' },
  AcceptedRule: { title: 'Accepted by the exact rule', text: 'The inline body matched the committed rule on submission: keccak256(body) == ruleCommitment. Verified and reproducible by anyone from public bytes.', verified: true, tone: 'ok' },
};

export function outcomeReason(outcome: V3OutcomeName | null | undefined): SettlementReason {
  return REASONS[outcome ?? 'None'] ?? REASONS.None;
}

export const MODE_LABEL: Record<V3ModeName, string> = {
  MAD: 'MAD mode — bilateral risk',
  VerifiedJudge: 'Verified — named judge',
  VerifiedRule: 'Verified — deterministic rule',
};

export const MODE_BLURB: Record<V3ModeName, string> = {
  MAD: 'Poster acceptance is bilateral, not verified. Rejection sinks reward and stake after 24h cooling, and only the poster can reverse it during cooling. Poster silence past the review deadline pays the worker as a timeout — not verified work.',
  VerifiedJudge: 'A named judge must accept the exact funded terms before any claim. The judge can decide or request a bounded revision. If the judge stays silent the result is unresolved: the stake returns to the worker and the reward is sunk.',
  VerifiedRule: 'A rule is checked atomically during submission, for example keccak256(body) == ruleCommitment. A failed proof reverts and the worker may retry before the work deadline. A timeout never overrides an objective result. BEFORE CLAIMING: you must enter the exact UTF-8 candidate body (1-2048 bytes, no trimming) and confirm it matches the onchain ruleCommitment. A mismatch means your stake is lost.',
};

/**
 * Risk warning for VerifiedRule raw claims: shown before any claim or approval.
 * The UI must require the exact candidate body (1..2048 UTF-8 bytes) and confirm
 * keccak256(stringToHex(body)) === ruleCommitment before allowing the claim to proceed.
 */
export const VERIFIED_RULE_CLAIM_RISK =
  'Raw claim risk: You are staking an amount equal to the reward. ' +
  'If the submitted body does not match the rule exactly (byte-for-byte), ' +
  'your stake will be lost. No trimming or normalization is applied — ' +
  'whitespace, capitalization, and encoding must match exactly. ' +
  'Verify the candidate body carefully before claiming.';

// ------------------------------------------------------------------ deadlines

export interface DeadlineRow { key: string; label: string; at: bigint; active: boolean; passed: boolean }

/** The deadlines that matter for the current phase, in order. */
export function deadlineRows(job: Pick<V3BountyReplay, 'phase' | 'openUntil' | 'deadline' | 'coolingUntil'>, now: number): DeadlineRow[] {
  const rows: DeadlineRow[] = [
    { key: 'open', label: 'Open deadline', at: job.openUntil, active: job.phase === 'Open', passed: now > n(job.openUntil) },
  ];
  if (job.phase === 'Claimed') rows.push({ key: 'work', label: 'Work deadline', at: job.deadline, active: true, passed: now > n(job.deadline) });
  if (job.phase === 'Submitted') rows.push({ key: 'review', label: 'Review deadline', at: job.deadline, active: true, passed: now > n(job.deadline) });
  if (job.phase === 'Rejected') rows.push({ key: 'cooling', label: 'Cooling ends', at: job.coolingUntil, active: true, passed: now > n(job.coolingUntil) });
  return rows;
}

// ------------------------------------------------------------------ readable history

export interface HistoryItem {
  kind: 'evidence' | 'revision' | 'review' | 'rejection' | 'reversal' | 'credit' | 'sunk' | 'withdrawal' | 'close';
  at: bigint;
  order: bigint;
  round?: number;
  actor?: string;
  title: string;
  detail?: string;
  amount?: bigint;
  txHash: Hex;
}

const clean = (s: string | null | undefined, max = 400) => {
  const t = (s ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

/** Chronological, human-readable evidence and feedback history from a verified replay record. */
export function historyOf(b: V3BountyReplay): HistoryItem[] {
  const items: HistoryItem[] = [];
  const base = (blockNumber: bigint, logIndex: number) => ({ at: blockNumber, order: BigInt(logIndex) });
  for (const e of b.evidence) {
    const body = clean(e.bodyText, 500);
    const ref = clean(e.refText ?? e.encRefText ?? '', 200);
    items.push({
      kind: 'evidence', ...base(e.blockNumber, e.logIndex), round: e.round, actor: e.worker, txHash: e.transactionHash,
      title: `Round ${e.round} delivery from ${shortAddr(e.worker)}`,
      detail: [body ? `“${body}”` : '', ref ? `reference ${ref}` : '', `artifact digest ${e.artifactDigest}`].filter(Boolean).join(' · '),
    });
  }
  for (const r of b.revisions) {
    items.push({ kind: 'revision', ...base(r.blockNumber, r.logIndex), round: r.round, actor: r.actor, txHash: r.transactionHash,
      title: `Revision requested by ${shortAddr(r.actor)} (round ${r.fromRound} → ${r.round})`, detail: clean(r.reasonText) || 'No reason text.' });
  }
  for (const r of b.reviews) {
    items.push({ kind: 'review', ...base(r.blockNumber, r.logIndex), round: r.round, actor: r.actor, txHash: r.transactionHash,
      title: `${r.accepted ? 'Accepted' : 'Rejected'} by ${shortAddr(r.actor)} (round ${r.round})`, detail: clean(r.reasonText) || 'No reason text.' });
  }
  for (const r of b.rejections) {
    items.push({ kind: 'rejection', ...base(r.blockNumber, r.logIndex), round: r.round, actor: r.actor, txHash: r.transactionHash,
      title: `Rejected by ${shortAddr(r.actor)} (round ${r.round}) — cooling until ${new Date(n(r.coolingUntil) * 1000).toISOString()}`, detail: clean(r.reasonText) || 'No reason text.' });
  }
  for (const r of b.reversals) {
    items.push({ kind: 'reversal', ...base(r.blockNumber, r.logIndex), round: r.round, actor: r.actor, txHash: r.transactionHash,
      title: `Rejection reversed by ${shortAddr(r.actor)} (round ${r.round})`, detail: clean(r.reasonText) || 'No reason text.' });
  }
  for (const c of b.credits) {
    items.push({ kind: 'credit', ...base(c.blockNumber, c.logIndex), actor: c.beneficiary, amount: c.amount, txHash: c.transactionHash,
      title: `Credited ${usdcShort(c.amount)} to ${shortAddr(c.beneficiary)}`, detail: c.leg });
  }
  for (const s of b.sunkEvents) {
    items.push({ kind: 'sunk', ...base(s.blockNumber, s.logIndex), amount: s.amount, txHash: s.transactionHash,
      title: `Sunk ${usdcShort(s.amount)}`, detail: s.leg });
  }
  for (const w of b.withdrawals) {
    items.push({ kind: 'withdrawal', ...base(w.blockNumber, w.logIndex), actor: w.caller, amount: w.amount, txHash: w.transactionHash,
      title: `Withdrew ${usdcShort(w.amount)} to ${shortAddr(w.beneficiary)}`, detail: `triggered by ${shortAddr(w.caller)}` });
  }
  if (b.resolution) {
    const reason = outcomeReason(b.outcome);
    items.push({ kind: 'close', at: b.resolution.at, order: 1_000_000n, actor: b.resolution.by, txHash: b.resolution.transactionHash,
      title: `Closed: ${reason.title}`, detail: `by ${shortAddr(b.resolution.by)} · outcome ${b.outcome}` });
  }
  return items.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.order < y.order ? -1 : x.order > y.order ? 1 : 0));
}

// ------------------------------------------------------------------ post form (pure)

export interface PostDraft {
  mode: V3ModeName;
  reward: string;      // token units, decimal string
  tip: string;
  workHours: string;
  reviewHours: string;
  openHours: string;
  spec: string;
  judge: string;
  ruleBody: string;
}

export const EMPTY_POST: PostDraft = { mode: 'MAD', reward: '', tip: '', workHours: '24', reviewHours: '24', openHours: '24', spec: '', judge: '', ruleBody: '' };

const HOUR = 3600;
const MIN_WINDOW = 24 * HOUR, MAX_WINDOW = 30 * 24 * HOUR;

export type PostBuild = { ok: true; params: PostV3; ruleCommitment?: Hex } | { ok: false; errors: string[] };

/** Validate a post draft and build exact SDK PostV3 params. `now` is unix seconds. */
export function buildPostV3(d: PostDraft, now: number, me?: Address | null): PostBuild {
  const errors: string[] = [];
  const units = (s: string) => (/^\d+$/.test(s.trim()) ? BigInt(s.trim()) : null);
  const reward = units(d.reward), tip = units(d.tip);
  if (reward === null || reward <= 0n) errors.push('Reward must be a positive whole number of token units.');
  if (tip === null || tip <= 0n) errors.push('Finalizer tip must be a positive whole number of token units.');
  if (reward !== null && tip !== null && tip > reward / 20n) errors.push('Tip must be at most 5% of the reward (reward / 20).');
  const win = (label: string, s: string) => {
    const v = Number(s);
    if (!Number.isInteger(v) || v * HOUR < MIN_WINDOW || v * HOUR > MAX_WINDOW) errors.push(`${label} must be 24 to 720 hours.`);
    return v * HOUR;
  };
  const workWindow = win('Work window', d.workHours);
  const reviewWindow = win('Review window', d.reviewHours);
  const open = Number(d.openHours);
  if (!Number.isInteger(open) || open < 1 || open * HOUR > MAX_WINDOW) errors.push('Open deadline must be 1 to 720 hours from now.');
  const spec = d.spec.trim();
  const specBytes = new TextEncoder().encode(spec);
  if (!spec) errors.push('Specification text is required.');
  if (specBytes.length > 2048) errors.push('Specification must be at most 2048 bytes (the contract inline limit).');
  let judge: Address | undefined;
  let ruleCommitment: Hex | undefined;
  if (d.mode === 'VerifiedJudge') {
    if (!isAddress(d.judge)) errors.push('Enter the judge address.');
    else {
      judge = getAddress(d.judge);
      if (me && eq(judge, me)) errors.push('The judge cannot be the poster.');
      if (judge.toLowerCase() === '0x0000000000000000000000000000000000000000') errors.push('The judge cannot be the zero address.');
    }
  }
  if (d.mode === 'VerifiedRule') {
    const body = d.ruleBody; // NO trimming: the exact string becomes the commitment
    const bodyBytes = new TextEncoder().encode(body);
    if (bodyBytes.length < 1 || bodyBytes.length > 2048) {
      errors.push('Rule body must be 1 to 2048 UTF-8 bytes. No trimming is applied — the exact text you enter becomes the commitment.');
    } else {
      ruleCommitment = keccak256(stringToHex(body));
      const checked = validateRuleCandidate(body, ruleCommitment);
      if (!checked.valid) errors.push(checked.error!);
    }
  }
  if (errors.length) return { ok: false, errors };
  const base = {
    reward: reward!, tip: tip!, workWindow, reviewWindow,
    openUntil: BigInt(now + open * HOUR), spec: stringToHex(spec) as Hex,
  };
  const params: PostV3 = d.mode === 'MAD' ? { ...base, mode: 'MAD' }
    : d.mode === 'VerifiedJudge' ? { ...base, mode: 'VerifiedJudge', judge: judge! }
      : { ...base, mode: 'VerifiedRule', ruleCommitment: ruleCommitment! };
  return { ok: true, params, ruleCommitment };
}

/** Unsigned export: a portable JSON a signer can inspect and sign with any tool. Never sent by the app. */
export function unsignedExport(sender: Address, plan: { approval?: { chainId: number; from: Address; to: Address; data: Hex; value: bigint; amount: bigint; spender: Address }; transaction: { chainId: number; from: Address; to: Address; data: Hex; value: bigint } }, note: string): string {
  const tx = (t: { chainId: number; from: Address; to: Address; data: Hex; value: bigint }) => ({
    chainId: t.chainId, from: t.from, to: t.to, value: `0x${t.value.toString(16)}`, data: t.data,
  });
  const body = {
    schema: 'mad-bounty-v3-unsigned/1',
    note,
    sender,
    transactions: [
      ...(plan.approval ? [{ kind: 'approval', exactAmount: plan.approval.amount.toString(), spender: plan.approval.spender, ...tx(plan.approval) }] : []),
      { kind: 'action', ...tx(plan.transaction) },
    ],
  };
  return JSON.stringify(body, null, 2);
}

/** Build the SDK ActionV3 for a chosen action, with the viewer's inputs. */
export function actionInput(a: V3Action, job: Pick<V3BountyReplay, 'id' | 'round' | 'evidenceHash' | 'termsHash' | 'mode' | 'ruleCommitment'>, input: { feedback?: string; body?: string; accepted?: boolean }): ActionV3 {
  const id = job.id;
  const fb = () => stringToHex((input.feedback ?? '').trim()) as Hex;
  switch (a.id) {
    case 'cancel': return { action: 'cancel', id };
    case 'expireOpen': return { action: 'expireOpen', id };
    case 'acceptJudge': return { action: 'acceptJudge', id, termsHash: job.termsHash };
    case 'claim': {
      if (job.mode !== 'VerifiedRule') return { action: 'claim', id, termsHash: job.termsHash };
      const checked = validateRuleCandidate(input.body ?? '', job.ruleCommitment);
      if (!checked.valid) throw new Error(checked.error);
      return { action: 'claim', id, termsHash: job.termsHash, candidateBody: checked.candidateBody! };
    }
    case 'submit':
      if (job.mode === 'VerifiedRule') {
        const checked = validateRuleCandidate(input.body ?? '', job.ruleCommitment);
        if (!checked.valid) throw new Error(checked.error);
      }
      return { action: 'submit', id, round: a.round ?? job.round, delivery: { body: stringToHex(input.body ?? '') as Hex } };
    case 'expireWork': return { action: 'expireWork', id, round: a.round ?? job.round };
    case 'reviewAccept': return { action: 'review', id, round: a.round ?? job.round, evidenceHash: a.evidenceHash ?? job.evidenceHash, accepted: input.accepted ?? true, feedback: fb() };
    case 'reviewReject': return { action: 'review', id, round: a.round ?? job.round, evidenceHash: a.evidenceHash ?? job.evidenceHash, accepted: input.accepted ?? false, feedback: fb() };
    case 'revise': return { action: 'revise', id, round: a.round ?? job.round, evidenceHash: a.evidenceHash ?? job.evidenceHash, feedback: fb() };
    case 'reverse': return { action: 'reverse', id, round: a.round ?? job.round, evidenceHash: a.evidenceHash ?? job.evidenceHash, feedback: fb() };
    case 'expireReview': return { action: 'expireReview', id, round: a.round ?? job.round, evidenceHash: a.evidenceHash ?? job.evidenceHash };
    case 'finalizeReject': return { action: 'finalizeReject', id };
    case 'withdraw': return { action: 'withdraw', id };
    case 'withdrawFor': return { action: 'withdrawFor', id, beneficiary: a.beneficiary! };
  }
}

/** Actions that need free-text feedback from the viewer. */
export const NEEDS_FEEDBACK: V3ActionId[] = ['reviewAccept', 'reviewReject', 'revise', 'reverse'];
/** Actions that need a delivery body. */
export const NEEDS_BODY: V3ActionId[] = ['submit'];
