// PURE: post wizard for MADBountyCoreV2 (docs/V2-SPEC.md §2 C1/C3/C7/C10/C12, §3, §12.1–12.2).
// Reuses the v1 form model for text, windows, claim authorizer and the shared verifier checks, then applies the
// v2 rules on top: 10% deposit floor, per-bounty asset, funder, referrer, burn-only rejects, Panel adapter.
// The app never posts batches (postBatch) — that is an SDK/MCP path; app/SPEC.md has no batch UI.
import { encodeAbiParameters, formatUnits, getAddress, isAddress, keccak256, parseUnits, type Address, type Hex } from 'viem';
import { ZERO_ADDRESS } from '@mad-bounty/sdk';
import type { PostDerived, PostFormState, VerifierChoice, VerifierKind } from '../types';
import type { PostParamsV2 } from '../chain/abiV2';
import {
  BOUNDS, buildSpecJson, derive, encodeVerifierInit, panelConfigV2, verifierAddressForV2, type PostCtx,
} from './postForm';
import { duration, shortAddr, utc, verifierKindLabel } from './format';

export { verifierAddressForV2 } from './postForm';

export const BOUNDS_V2 = {
  ...BOUNDS,
  MIN_DEPOSIT_BPS: 1_000n,
  MIN_REWARD_MAD: 500n * 10n ** 18n,
  MAX_REWARD_MAD: 500_000n * 10n ** 18n,
  MAX_PANEL: 7,
  MAX_BACKUPS: 2,
} as const;

export interface PostCtxV2 extends Omit<PostCtx, 'adapters'> {
  /** v2 periphery for the chain (config V2_DEPLOYMENTS[chain].adapters). */
  adapters?: { panel?: Address; onchainCheck?: Address; hashReveal?: Address };
  /** core.mad() != 0: MAD-asset bounties are possible (set once after token launch). */
  madEnabled: boolean;
}

export interface PostDerivedV2 extends PostDerived {
  asset: 'USDC' | 'MAD';
  /** funder is another address: post goes through postFor with the funder's FundPost signature. */
  needsFunderSig: boolean;
  funder?: Address;
}

const DECIMALS = { USDC: 6, MAD: 18 } as const;

/** ceil(10%) — MADBountyCoreV2.minDeposit. No absolute floor (C3). */
export function minDepositV2(reward: bigint): bigint {
  return (reward * BOUNDS_V2.MIN_DEPOSIT_BPS + 9_999n) / 10_000n;
}

/** '12.50 USDC' / '500.00 MAD' (2 decimals minimum, never rounds). */
export function assetAmount(units: bigint, asset: 'USDC' | 'MAD'): string {
  const s = formatUnits(units, DECIMALS[asset]);
  const [w, f = ''] = s.split('.');
  return `${w}.${f.padEnd(2, '0')} ${asset}`;
}

function parseAmount(text: string, asset: 'USDC' | 'MAD'): bigint | undefined {
  const t = text.trim();
  const dec = DECIMALS[asset];
  if (!new RegExp(`^\\d+(\\.\\d{1,${dec}})?$`).test(t)) return undefined;
  try { return parseUnits(t, dec); } catch { return undefined; }
}

function addr(v: string): Address | undefined {
  const t = v.trim();
  if (!isAddress(t, { strict: false })) return undefined;
  const body = t.slice(2);
  try {
    const c = getAddress(t);
    if (body !== body.toLowerCase() && body !== body.toUpperCase() && c !== t) return undefined; // bad checksum
    return c;
  } catch { return undefined; }
}
const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** v1 derive() needs v1 adapter keys; map them onto the v2 periphery so its shared checks run unchanged. */
function v1Ctx(ctx: PostCtxV2): PostCtx {
  const a = ctx.adapters ?? {};
  return { me: ctx.me, feeBps: ctx.feeBps, now: ctx.now, adapters: { multi: a.panel, fallback: a.panel, panel: a.panel, hashReveal: a.hashReveal, onchainCheck: a.onchainCheck } };
}

/** verifierInit for the v2 adapters. Panel = abi.encode(address[] signers, uint8 m, address[] backups, uint32 step). */
export function encodeVerifierInitV2(choice: VerifierChoice): Hex {
  const panel = panelConfigV2(choice);
  if (panel) {
    return encodeAbiParameters(
      [{ type: 'address[]' }, { type: 'uint8' }, { type: 'address[]' }, { type: 'uint32' }],
      [panel.signers, panel.m, panel.backups, panel.step],
    );
  }
  if (choice.kind === 'teeML') return '0x';
  return encodeVerifierInit(choice); // HashReveal / OnchainCheck keep the v1 encodings; self/address → '0x'
}

export function deriveV2(form: PostFormState, ctx: PostCtxV2): PostDerivedV2 {
  const asset = form.asset;
  // shared checks (text, windows, claim authorizer, signers, rule windows); reject mode forced to Burn (C1)
  const base = derive({ ...form, rejectMode: 'Burn', coreVersion: 2 }, v1Ctx(ctx));
  const errors: PostDerived['errors'] = { ...base.errors };
  delete errors.rewardUsdc; delete errors.depositUsdc;
  const warnings = [...base.warnings];
  const e = (k: keyof PostDerived['errors'], m: string) => { if (!errors[k]) errors[k] = m; };

  if (form.rejectMode === 'Refund') e('rejectMode', 'REFUND does not exist on v2: every final reject burns the reward and the deposit.');

  // ---- asset + money (C10, G-3, C3)
  if (asset === 'MAD' && !ctx.madEnabled) e('asset', 'MAD bounties are not live yet: the MAD token is set on the core once, after launch. Use USDC.');
  const min = asset === 'MAD' ? BOUNDS_V2.MIN_REWARD_MAD : BOUNDS.MIN_REWARD;
  const max = asset === 'MAD' ? BOUNDS_V2.MAX_REWARD_MAD : BOUNDS.MAX_REWARD;
  let reward = 0n;
  const rt = form.rewardUsdc.trim();
  if (!rt) e('rewardUsdc', 'Set a reward.');
  else {
    const r = parseAmount(rt, asset);
    if (r === undefined) e('rewardUsdc', `Reward must be a ${asset} amount with up to ${DECIMALS[asset]} decimals.`);
    else if (r < min) e('rewardUsdc', `Reward must be at least ${assetAmount(min, asset)}.`);
    else if (r > max) e('rewardUsdc', `Reward must be at most ${assetAmount(max, asset)}.`);
    else reward = r;
  }
  const minDeposit = minDepositV2(reward);
  let deposit = minDeposit;
  const dt = form.depositUsdc.trim();
  if (dt !== '') {
    const d = parseAmount(dt, asset);
    if (d === undefined) e('depositUsdc', `Deposit must be a ${asset} amount.`);
    else {
      deposit = d;
      if (d < minDeposit) e('depositUsdc', `Deposit must be at least ${assetAmount(minDeposit, asset)} (10% of the reward).`);
      else if (reward > 0n && d > reward) e('depositUsdc', `Deposit cannot exceed the reward (${assetAmount(reward, asset)}).`);
    }
  }

  // ---- funder (C7)
  let funder: Address | undefined;
  let needsFunderSig = false;
  if (form.funder.trim() !== '') {
    funder = addr(form.funder);
    if (!funder) e('funder', 'Funder must be a valid, correctly checksummed address.');
    else if (!same(funder, ctx.me)) needsFunderSig = true;
  }
  const payer = needsFunderSig ? funder : ctx.me;

  // ---- referrer (C12)
  if (form.referrer.trim() !== '') {
    const r = addr(form.referrer);
    if (!r) e('referrer', 'Referrer must be a valid, correctly checksummed address.');
    else if (asset === 'MAD') e('referrer', 'A referrer is paid from the USDC fee, so it only works on USDC bounties.');
    else if (same(r, payer)) warnings.push('The referrer is the funder, so the referral share pays nothing (the core ignores a funder naming itself).');
  }

  // ---- verifier menu (§3)
  const v = form.verifier;
  if (v.kind === 'teeML') {
    errors.verifier = 'The TeeML judge is not on the v2 menu. Pick yourself, another address, a panel, or a rule check.';
  } else if (v.kind === 'fallback' && !errors.verifier) {
    const n = v.signers.map((s) => s.trim()).filter(Boolean).length;
    const reviewSec = Math.round(form.reviewWindowHours * 3600);
    if (n - 1 > BOUNDS_V2.MAX_BACKUPS) errors.verifier = 'A v2 panel ladder has one lead reviewer and at most 2 backups.';
    else if (n > 1 && v.stepSeconds < BOUNDS.MIN_WINDOW) errors.verifier = 'Each backup step must be at least 1h.';
    else if (n > 1 && v.stepSeconds * (n - 1) + BOUNDS.INCLUSION_MARGIN > reviewSec)
      errors.verifier = `Backup steps × ${n - 1} + 12h must fit in the review window (${duration(reviewSec)}). Shorten the step or lengthen review.`;
  }

  const ok = Object.keys(errors).length === 0;
  const fee = reward * ctx.feeBps / 10_000n;
  const dep = errors.depositUsdc ? 0n : deposit;
  return {
    reward, deposit: dep, minDeposit, feeBps: ctx.feeBps, fee,
    workerGetsOnAccept: reward > 0n ? reward - fee + dep : 0n,
    burnedOnReject: reward + dep,
    agentBackOnReject: 0n,
    errors, warnings, ok, asset, needsFunderSig, funder,
  };
}

/** Params v2 (14 fields). Spec bytes and params must come from the SAME ctx so the specHash matches. */
export function buildPostParamsV2(form: PostFormState, ctx: PostCtxV2): PostParamsV2 {
  const f: PostFormState = { ...form, coreVersion: 2, rejectMode: 'Burn' };
  const d = deriveV2(f, ctx);
  const spec = buildSpecJson(f, v1Ctx(ctx));
  const ca = form.claimAuthorizer.trim() === '' ? ZERO_ADDRESS : (addr(form.claimAuthorizer) ?? ZERO_ADDRESS);
  const ref = form.referrer.trim() === '' || form.asset === 'MAD' ? ZERO_ADDRESS : (addr(form.referrer) ?? ZERO_ADDRESS);
  return {
    verifier: verifierAddressForV2(form.verifier, v1Ctx(ctx)) ?? ZERO_ADDRESS,
    claimAuthorizer: ca,
    reward: d.reward,
    deposit: d.deposit,
    workWindow: Math.round(form.workWindowHours * 3600),
    reviewWindow: Math.round(form.reviewWindowHours * 3600),
    openUntil: BigInt(ctx.now + Math.max(0, Math.round(form.openDays * 86400))),
    specHash: keccak256(new TextEncoder().encode(spec)),
    encKey: '0x',
    verifierInit: encodeVerifierInitV2(form.verifier),
    asset: form.asset === 'MAD' ? 1 : 0,
    funder: d.needsFunderSig && d.funder ? d.funder : ZERO_ADDRESS,
    referrer: ref,
    parentId: 0n,
  };
}

/** The spec JSON for a v2 post (verifier block names the v2 adapter). */
export function buildSpecJsonV2(form: PostFormState, ctx: PostCtxV2): string {
  return buildSpecJson({ ...form, coreVersion: 2, rejectMode: 'Burn' }, v1Ctx(ctx));
}

const PARAMS_TUPLE = [{
  type: 'tuple',
  components: [
    { name: 'verifier', type: 'address' }, { name: 'claimAuthorizer', type: 'address' }, { name: 'reward', type: 'uint96' },
    { name: 'deposit', type: 'uint96' }, { name: 'workWindow', type: 'uint32' }, { name: 'reviewWindow', type: 'uint32' },
    { name: 'openUntil', type: 'uint64' }, { name: 'specHash', type: 'bytes32' }, { name: 'encKey', type: 'bytes' },
    { name: 'verifierInit', type: 'bytes' }, { name: 'asset', type: 'uint8' }, { name: 'funder', type: 'address' },
    { name: 'referrer', type: 'address' }, { name: 'parentId', type: 'uint256' },
  ],
}] as const;

/** MADBountyCoreV2.paramsHash: keccak256(abi.encode(params with funder zeroed)). */
export function paramsHashV2(p: PostParamsV2): Hex {
  return keccak256(encodeAbiParameters(PARAMS_TUPLE, [{ ...p, funder: ZERO_ADDRESS }]));
}

/** EIP-712 request the FUNDER signs so the poster can call postFor (domain "MADBounty" v2, C7 / review-1 F-1). */
export function fundPostTypedData(a: { params: PostParamsV2; poster: Address; nonce: bigint; deadline: bigint; chainId: number; core: Address }) {
  return {
    domain: { name: 'MADBounty', version: '2', chainId: a.chainId, verifyingContract: a.core },
    types: {
      FundPost: [
        { name: 'funder', type: 'address' }, { name: 'poster', type: 'address' }, { name: 'paramsHash', type: 'bytes32' },
        { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'FundPost',
    message: { funder: a.params.funder, poster: a.poster, paramsHash: paramsHashV2(a.params), nonce: a.nonce, deadline: a.deadline },
  } as const;
}

/** Plain-language lines for the v2 confirm screen. */
export function describeV2(form: PostFormState, d: PostDerivedV2, ctx: PostCtxV2): string[] {
  const a = (n: bigint) => assetAmount(n, d.asset);
  const v = form.verifier;
  const verifier = verifierAddressForV2(v, v1Ctx(ctx));
  const who = v.kind === 'self' ? 'you (the poster)'
    : v.kind === 'address' ? shortAddr(v.address.trim())
      : v.kind === 'multi' || v.kind === 'fallback' ? `Panel${verifier ? ' ' + shortAddr(verifier) : ''}`
        : `${verifierKindLabel(v.kind as VerifierKind)}${verifier ? ' ' + shortAddr(verifier) : ''}`;
  const lines: string[] = [];
  lines.push(d.needsFunderSig && d.funder
    ? `${shortAddr(d.funder)} funds the ${a(d.reward)} reward (they sign a one-time approval; refunds go back to them).`
    : `You lock ${a(d.reward)} as the reward.`);
  lines.push(`A worker must lock ${a(d.deposit)} to claim (minimum is 10% of the reward: ${a(d.minDeposit)}).`);
  lines.push(`Verifier: ${who}. If a reject becomes final, the reward and the deposit burn. Nobody gets them back.`);
  lines.push(`Work window ${duration(Math.round(form.workWindowHours * 3600))}; review window ${duration(Math.round(form.reviewWindowHours * 3600))} (extendable once per claim). The verifier may ask for up to 3 revisions.`);
  lines.push(`Claims close ${utc(ctx.now + Math.round(form.openDays * 86400))}. Unclaimed, the reward goes back to the funder. Once work has been submitted you can no longer cancel.`);
  lines.push(d.asset === 'MAD'
    ? `On accept: the worker gets ${a(d.workerGetsOnAccept)} (reward − ${a(d.fee)} fee + their deposit). The MAD fee is burned.`
    : `On accept: the worker gets ${a(d.workerGetsOnAccept)} (reward − ${a(d.fee)} fee at ${Number(d.feeBps) / 100}% + their deposit).`);
  if (d.asset === 'USDC' && form.referrer.trim()) lines.push(`Referrer ${shortAddr(form.referrer.trim())} receives 10% of the fee when the bounty is paid.`);
  lines.push('If the verifier stays silent past the review window, the worker is paid automatically.');
  lines.push('Bounties are immutable: no admin, no pause.');
  return lines;
}
