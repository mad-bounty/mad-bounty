// v2 post form (docs/V2-SPEC.md §2 C1/C3/C7/C10/C12, §3, §12.1). Written before the implementation (RED first).
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, keccak256, toHex, type Address } from 'viem';
import { defaultForm, buildSpecJson, derive } from '../src/model/postForm';
import {
  BOUNDS_V2, buildPostParamsV2, deriveV2, describeV2, encodeVerifierInitV2, fundPostTypedData, minDepositV2,
  paramsHashV2, verifierAddressForV2, type PostCtxV2,
} from '../src/model/postFormV2';
import type { PostFormState } from '../src/types';

const ME = '0x1111111111111111111111111111111111111111' as Address;
const A2 = '0x2222222222222222222222222222222222222222' as Address;
const A3 = '0x3333333333333333333333333333333333333333' as Address;
const NOW = 1_800_000_000;
const V2_ADAPTERS = {
  panel: '0x7000000000000000000000000000000000000007' as Address,
  onchainCheck: '0x8000000000000000000000000000000000000008' as Address,
  hashReveal: '0x9000000000000000000000000000000000000009' as Address,
};
const CTX: PostCtxV2 = { me: ME, feeBps: 500n, now: NOW, adapters: V2_ADAPTERS, madEnabled: false };
const USDC = 1_000_000n;
const MAD = 10n ** 18n;

function form(over: Partial<PostFormState> = {}): PostFormState {
  return {
    ...defaultForm(),
    coreVersion: 2,
    title: 'Photograph the storefront',
    instructions: 'Take a clear photo of the shop sign and post it to IPFS.',
    criteria: ['The sign is readable'],
    evidenceFormat: 'photo.jpg | image/jpeg',
    rewardUsdc: '100',
    ...over,
  };
}

test('defaultForm keeps v1 defaults and adds v2 fields (v1 posting unchanged)', () => {
  const f = defaultForm();
  assert.equal(f.coreVersion, 1);
  assert.equal(f.asset, 'USDC');
  assert.equal(f.funder, '');
  assert.equal(f.referrer, '');
  // v1 derive still uses the 2% / $1 floor
  assert.equal(derive({ ...form(), coreVersion: 1 }, { me: ME, feeBps: 500n, now: NOW }).minDeposit, 2_000_000n);
});

test('C3: v2 min deposit is ceil(10%) with no $1 floor', () => {
  assert.equal(minDepositV2(100n * USDC), 10n * USDC);
  assert.equal(minDepositV2(1n * USDC), 100_000n);
  assert.equal(minDepositV2(1_000_001n), 100_001n, 'ceil, like the core');
  const d = deriveV2(form({ rewardUsdc: '1' }), CTX);
  assert.deepEqual(d.errors, {});
  assert.equal(d.deposit, 100_000n);
  assert.equal(d.minDeposit, 100_000n);
  const low = deriveV2(form({ rewardUsdc: '100', depositUsdc: '9.99' }), CTX);
  assert.match(low.errors.depositUsdc!, /at least 10\.00/);
  assert.match(low.errors.depositUsdc!, /10%/);
  assert.equal(deriveV2(form({ rewardUsdc: '100', depositUsdc: '100' }), CTX).ok, true, 'deposit up to 100% of reward');
  assert.ok(deriveV2(form({ rewardUsdc: '100', depositUsdc: '100.01' }), CTX).errors.depositUsdc);
});

test('v2 money: fee, worker payout, reject always burns (C1)', () => {
  const d = deriveV2(form(), CTX);
  assert.equal(d.ok, true);
  assert.equal(d.reward, 100n * USDC);
  assert.equal(d.fee, 5n * USDC);
  assert.equal(d.workerGetsOnAccept, 105n * USDC);
  assert.equal(d.burnedOnReject, 110n * USDC);
  assert.equal(d.agentBackOnReject, 0n);
});

test('C1: REFUND is not available on v2', () => {
  const d = deriveV2(form({ rejectMode: 'Refund' }), CTX);
  assert.equal(d.ok, false);
  assert.match(d.errors.rejectMode!, /v2/);
});

test('USDC reward bounds stay $1..$1,000', () => {
  for (const [r, ok] of [['0.99', false], ['1', true], ['1000', true], ['1000.01', false]] as const) {
    assert.equal(deriveV2(form({ rewardUsdc: r }), CTX).ok, ok, r);
  }
});

test('C10: MAD asset needs the token to be set on the core', () => {
  const d = deriveV2(form({ asset: 'MAD', rewardUsdc: '500' }), CTX);
  assert.equal(d.ok, false);
  assert.match(d.errors.asset!, /not live|launch/i);
});

test('C10/G-3: MAD bounds 500..500,000 MAD, 18 decimals, 10% deposit', () => {
  const c = { ...CTX, madEnabled: true };
  for (const [r, ok] of [['499.99', false], ['500', true], ['500000', true], ['500000.1', false]] as const) {
    assert.equal(deriveV2(form({ asset: 'MAD', rewardUsdc: r }), c).ok, ok, r);
  }
  const d = deriveV2(form({ asset: 'MAD', rewardUsdc: '1000' }), c);
  assert.equal(d.reward, 1000n * MAD);
  assert.equal(d.minDeposit, 100n * MAD);
  assert.equal(d.fee, 50n * MAD);
  assert.equal(BOUNDS_V2.MIN_REWARD_MAD, 500n * MAD);
  assert.equal(BOUNDS_V2.MAX_REWARD_MAD, 500_000n * MAD);
});

test('C12: referrer must be a valid address, USDC only; funder naming itself gets nothing', () => {
  assert.ok(deriveV2(form({ referrer: '0x12' }), CTX).errors.referrer);
  const self = deriveV2(form({ referrer: ME }), CTX);
  assert.equal(self.ok, true);
  assert.ok(self.warnings.some((w) => /referr/i.test(w) && /nothing/i.test(w)));
  const mad = deriveV2(form({ asset: 'MAD', rewardUsdc: '500', referrer: A2 }), { ...CTX, madEnabled: true });
  assert.match(mad.errors.referrer!, /USDC/);
  const ok = buildPostParamsV2(form({ referrer: A2 }), CTX);
  assert.equal(ok.referrer, A2);
});

test('C7: funder field: blank or me → post(); another address → postFor needs the funder signature', () => {
  assert.equal(buildPostParamsV2(form(), CTX).funder, '0x0000000000000000000000000000000000000000');
  assert.equal(deriveV2(form(), CTX).needsFunderSig, false);
  assert.equal(buildPostParamsV2(form({ funder: ME }), CTX).funder, '0x0000000000000000000000000000000000000000');
  assert.equal(deriveV2(form({ funder: ME }), CTX).needsFunderSig, false);
  const other = deriveV2(form({ funder: A3 }), CTX);
  assert.equal(other.ok, true);
  assert.equal(other.needsFunderSig, true);
  assert.equal(buildPostParamsV2(form({ funder: A3 }), CTX).funder, A3);
  assert.ok(deriveV2(form({ funder: 'nope' }), CTX).errors.funder);
  // referrer == the external funder also gets nothing
  assert.ok(deriveV2(form({ funder: A3, referrer: A3 }), CTX).warnings.some((w) => /nothing/i.test(w)));
});

test('§3 menu: TeeML is not offered on v2; adapters resolve to v2 addresses', () => {
  assert.match(deriveV2(form({ verifier: { kind: 'teeML', enclaveSigners: [A2], promptPrefix: '"', promptSuffix: 's', windowSeconds: 3600 } }), CTX).errors.verifier!, /v2/);
  assert.equal(verifierAddressForV2({ kind: 'multi', signers: [A2, A3], threshold: 2 }, CTX), V2_ADAPTERS.panel);
  assert.equal(verifierAddressForV2({ kind: 'fallback', signers: [A2, A3], stepSeconds: 3600 }, CTX), V2_ADAPTERS.panel);
  assert.equal(verifierAddressForV2({ kind: 'hashReveal', answer: 'x', salt: '', revealWindowSeconds: 3600 }, CTX), V2_ADAPTERS.hashReveal);
  assert.equal(verifierAddressForV2({ kind: 'onchainCheck', target: A2, calldata: '0x', expectedReturn: '0x', checkWindowSeconds: 3600 }, CTX), V2_ADAPTERS.onchainCheck);
  assert.equal(verifierAddressForV2({ kind: 'self' }, CTX), ME);
});

test('Panel verifierInit = abi.encode(address[] sorted, uint8 m, address[] backups, uint32 step) — cast vector', () => {
  // cast abi-encode "f(address[],uint8,address[],uint32)" "[0x11..,0x22..]" 2 "[0x33..]" 21600 | cast keccak
  const ladder = encodeVerifierInitV2({ kind: 'fallback', signers: [A2, A3], stepSeconds: 21600 });
  // fallback → panel [first], m=1, backups = rest
  assert.equal(ladder, encodeAbiParameters(
    [{ type: 'address[]' }, { type: 'uint8' }, { type: 'address[]' }, { type: 'uint32' }], [[A2], 1, [A3], 21600]));
  const panel = encodeVerifierInitV2({ kind: 'multi', signers: [A2, ME], threshold: 2 });
  assert.equal(panel, encodeAbiParameters(
    [{ type: 'address[]' }, { type: 'uint8' }, { type: 'address[]' }, { type: 'uint32' }], [[ME, A2], 2, [], 0]), 'sorted ascending, no backups');
  const vec = encodeAbiParameters([{ type: 'address[]' }, { type: 'uint8' }, { type: 'address[]' }, { type: 'uint32' }], [[ME, A2], 2, [A3], 21600]);
  assert.equal(keccak256(vec), '0x978944533b59276bd4ee18e07a7b450df278b904820db1a78c20c4d39330ceee');
  // rule adapters keep the v1 encodings
  assert.equal(encodeVerifierInitV2({ kind: 'hashReveal', answer: 'secret answer', salt: '', revealWindowSeconds: 3600 }),
    encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint32' }], [keccak256(encodeAbiParameters([{ type: 'bytes' }], [toHex('secret answer')])), 3600]));
  assert.equal(encodeVerifierInitV2({ kind: 'self' }), '0x');
});

test('Panel ladder rules: <= 2 backups, step*backups + 12h <= review window', () => {
  assert.ok(deriveV2(form({ verifier: { kind: 'fallback', signers: [ME, A2, A3, '0x4444444444444444444444444444444444444444'], stepSeconds: 3600 }, reviewWindowHours: 72 }), CTX).errors.verifier);
  assert.ok(deriveV2(form({ reviewWindowHours: 24, verifier: { kind: 'fallback', signers: [A2, A3, ME], stepSeconds: 6 * 3600 + 1 } }), CTX).errors.verifier);
  assert.equal(deriveV2(form({ reviewWindowHours: 24, verifier: { kind: 'fallback', signers: [A2, A3, ME], stepSeconds: 6 * 3600 } }), CTX).ok, true);
  assert.ok(deriveV2(form({ verifier: { kind: 'fallback', signers: [A2, A3], stepSeconds: 1800 } }), CTX).errors.verifier, 'step >= 1h');
});

test('rule adapters: window >= 1h and + 12h <= review window', () => {
  assert.ok(deriveV2(form({ reviewWindowHours: 12, verifier: { kind: 'hashReveal', answer: 'long secret answer', salt: '', revealWindowSeconds: 3600 } }), CTX).errors.verifier);
  assert.equal(deriveV2(form({ reviewWindowHours: 13, verifier: { kind: 'hashReveal', answer: 'long secret answer', salt: '', revealWindowSeconds: 3600 } }), CTX).ok, true);
});

test('buildPostParamsV2: full Params v2 tuple, spec hash from the same ctx', () => {
  const f = form({ verifier: { kind: 'address', address: A2 } });
  const p = buildPostParamsV2(f, CTX);
  assert.equal(p.verifier, A2);
  assert.equal(p.reward, 100n * USDC);
  assert.equal(p.deposit, 10n * USDC);
  assert.equal(p.asset, 0);
  assert.equal(p.parentId, 0n);
  assert.equal(p.workWindow, 86400);
  assert.equal(p.openUntil, BigInt(NOW + 7 * 86400));
  assert.equal(p.specHash, keccak256(toHex(buildSpecJson(f, CTX))));
  assert.equal('rejectMode' in p, false, 'v2 Params has no rejectMode');
  assert.equal(buildPostParamsV2(form({ asset: 'MAD', rewardUsdc: '500' }), { ...CTX, madEnabled: true }).asset, 1);
});

test('spec JSON on v2 names the panel adapter and stays madb-spec/1', () => {
  const spec = JSON.parse(buildSpecJson(form({ verifier: { kind: 'multi', signers: [A2, A3], threshold: 2 } }), CTX));
  assert.equal(spec.specVersion, 'madb-spec/1');
  assert.equal(spec.verifier.type, 'other');
  assert.equal(spec.verifier.address, V2_ADAPTERS.panel);
  assert.equal(spec.verifier.config.adapter, 'PanelVerifierV2');
  assert.equal(spec.verifier.config.threshold, 2);
});

test('paramsHashV2 matches cast vector (funder zeroed)', () => {
  const p = {
    verifier: ME, claimAuthorizer: '0x0000000000000000000000000000000000000000' as Address, reward: 100_000_000n, deposit: 10_000_000n,
    workWindow: 86400, reviewWindow: 86400, openUntil: 1_800_604_800n, specHash: `0x${'11'.repeat(32)}` as const,
    encKey: '0x' as const, verifierInit: '0x' as const, asset: 0, funder: A3, referrer: A2, parentId: 0n,
  };
  assert.equal(paramsHashV2(p), '0x29877296720236d230b40dc395eb656ebce7f72477fbf7d79fc8f3000f393b2f');
  const td = fundPostTypedData({ params: p, poster: ME, nonce: 0n, deadline: 1_800_000_000n, chainId: 84532, core: '0x5555555555555555555555555555555555555555' });
  assert.equal(td.domain.name, 'MADBounty');
  assert.equal(td.domain.version, '2');
  assert.equal(td.message.funder, A3);
  assert.equal(td.message.paramsHash, '0x29877296720236d230b40dc395eb656ebce7f72477fbf7d79fc8f3000f393b2f');
});

test('describeV2 is plain about burn-only rejects, deposit floor and referrer', () => {
  const f = form({ referrer: A2 });
  const lines = describeV2(f, deriveV2(f, CTX), CTX).join('\n');
  assert.match(lines, /10%/);
  assert.match(lines, /burn/i);
  assert.doesNotMatch(lines, /comes back to you/);
  assert.match(lines, /referr/i);
});
