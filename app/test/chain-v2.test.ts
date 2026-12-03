// v2 chain layer: direct viem ABI parity with the forge artifact, Params encoding, FundPost digest,
// v2 struct → view mapping, v2 events in the outcome model, version badge, and backwards compatibility.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeFunctionData, hashTypedData, keccak256, toEventSelector, toFunctionSelector, type AbiEvent, type AbiFunction, type Address,
} from 'viem';
import { coreV2Abi, decodeBountyV2, toContractParamsV2 } from '../src/chain/abiV2';
import { fundPostTypedData } from '../src/model/postFormV2';
import { V2_DEPLOYMENTS, v2Of } from '../src/config';
import { outcomeOf } from '../src/model/outcome';
import { availableActions } from '../src/model/actions';
import { coreVersionLabel, parseHashRoute, bountyHref } from '../src/model/version';
import type { BountyView, TimelineEvent } from '../src/types';

const here = dirname(fileURLToPath(import.meta.url));
const ART = resolve(here, '../../out/MADBountyCoreV2.sol/MADBountyCoreV2.json');
const ME = '0x1111111111111111111111111111111111111111' as Address;
const A2 = '0x2222222222222222222222222222222222222222' as Address;
const A3 = '0x3333333333333333333333333333333333333333' as Address;
const Z = '0x0000000000000000000000000000000000000000' as Address;

const sig = (x: AbiFunction | AbiEvent) => `${x.name}(${x.inputs.map(function t(i: any): string { return i.type.startsWith('tuple') ? `(${i.components.map(t).join(',')})${i.type.slice(5)}` : i.type; }).join(',')})`;

test('v2 ABI subset matches the forge artifact (selectors + event topics)', { skip: !existsSync(ART) && 'run forge build' }, () => {
  const art = JSON.parse(readFileSync(ART, 'utf8')).abi as (AbiFunction | AbiEvent)[];
  const artFns = new Map(art.filter((x) => x.type === 'function').map((x) => [x.name + '/' + x.inputs.length, toFunctionSelector(sig(x))]));
  const artEvs = new Map(art.filter((x) => x.type === 'event').map((x) => [x.name, toEventSelector(sig(x))]));
  let fns = 0; let evs = 0;
  for (const x of coreV2Abi as readonly any[]) {
    if (x.type === 'function') { fns++; assert.equal(toFunctionSelector(sig(x)), artFns.get(x.name + '/' + x.inputs.length), `fn ${x.name}`); }
    if (x.type === 'event') { evs++; assert.equal(toEventSelector(sig(x)), artEvs.get(x.name), `event ${x.name}`); }
  }
  assert.ok(fns >= 20 && evs >= 15, `subset covers the app surface (${fns} fns, ${evs} events)`);
  // getBounty output field order must match the artifact (decodeBountyV2 reads by name)
  const gb = art.find((x) => x.type === 'function' && x.name === 'getBounty') as AbiFunction;
  const mine = (coreV2Abi as readonly any[]).find((x) => x.name === 'getBounty');
  assert.deepEqual(mine.outputs[0].components.map((c: any) => `${c.name}:${c.type}`), (gb.outputs[0] as any).components.map((c: any) => `${c.name}:${c.type}`));
});

const P = {
  verifier: ME, claimAuthorizer: Z, reward: 100_000_000n, deposit: 10_000_000n, workWindow: 86400, reviewWindow: 86400,
  openUntil: 1_800_604_800n, specHash: `0x${'11'.repeat(32)}` as const, encKey: '0x' as const, verifierInit: '0x' as const,
  asset: 0, funder: Z, referrer: A2, parentId: 0n,
};

test('post(Params v2) calldata matches cast calldata vector', () => {
  const data = encodeFunctionData({ abi: coreV2Abi, functionName: 'post', args: [toContractParamsV2(P)] });
  assert.equal(data.slice(0, 10), '0x9a87e553');
  assert.equal(keccak256(data), '0x9371eaed8aaedf29ee045bffbab408e13fa69dc3da1b4638bc38f21f288e607f');
});

test('FundPost EIP-712 digest matches the core typehash/domain (cast vector)', () => {
  const td = fundPostTypedData({ params: { ...P, funder: A3 }, poster: ME, nonce: 0n, deadline: 1_800_000_000n, chainId: 84532, core: '0x5555555555555555555555555555555555555555' });
  assert.equal(hashTypedData(td), '0xf6ff66eedd4684c10aed5078be49599c93657a5121976268a6b93218cf373880');
});

test('decodeBountyV2 maps the v2 struct onto the shared Bounty view (Burn only, v2 states)', () => {
  const raw = {
    agent: ME, reward: 5_000_000n, verifier: A2, deposit: 500_000n, claimAuthorizer: Z, openUntil: 1_900_000_000n, workWindow: 3600,
    worker: A3, reviewWindow: 43200, deadline: 1_850_000_000n, vault: '0x9999999999999999999999999999999999999999' as Address,
    submittedAt: 1_849_000_000n, round: 1, state: 7, asset: 0, extended: false, funder: A3, hardDeadline: 1_890_000_000n,
    everSubmitted: true, resolvedBy: 0, reversed: false, referrer: A2, feePaid: 0n, evidenceHash: `0x${'ab'.repeat(32)}` as const,
    parentId: 0n, feeBps: 500, reopenExtended: false,
  };
  const { bounty, v2 } = decodeBountyV2(9n, raw);
  assert.equal(bounty.state, 'Cancelled', 'v2 enum: 7 = Cancelled (no Refunded)');
  assert.equal(bounty.rejectMode, 'Burn');
  assert.equal(bounty.feeBps, 500n);
  assert.equal(bounty.reward, 5_000_000n);
  assert.equal(v2.asset, 'USDC');
  assert.equal(v2.funder, A3);
  assert.equal(v2.referrer, A2);
  assert.equal(v2.round, 1);
  assert.equal(v2.everSubmitted, true);
  assert.equal(decodeBountyV2(1n, { ...raw, state: 5, resolvedBy: 2, asset: 1 }).v2.resolvedBy, 'Timeout');
  assert.equal(decodeBountyV2(1n, { ...raw, state: 5, asset: 1 }).v2.asset, 'MAD');
});

const ev = (kind: TimelineEvent['kind'], args: Record<string, unknown>): TimelineEvent => ({ kind, block: 1n, time: 1, tx: '0x01', args });

test('outcome: v2 Paid uses resolvedBy, v2 Expired(burned=true) is a burn; v1 events unchanged', () => {
  assert.equal(outcomeOf([ev('Paid', { toWorker: 1n, fee: 0n, resolvedBy: 2 })]).path, 'timeout');
  assert.equal(outcomeOf([ev('Paid', { toWorker: 1n, fee: 0n, resolvedBy: 1 })]).path, 'accept');
  assert.equal(outcomeOf([ev('Paid', { toWorker: 1n, fee: 0n, byTimeout: true })]).path, 'timeout', 'v1');
  assert.equal(outcomeOf([ev('Paid', { toWorker: 1n, fee: 0n, byTimeout: false })]).path, 'accept', 'v1');
  assert.equal(outcomeOf([ev('Burned', { amount: 5n }), ev('Expired', { burned: true })]).path, 'burn');
  assert.equal(outcomeOf([ev('Cancelled', {}), ev('Expired', { burned: false })]).path, 'cancelled');
  assert.equal(outcomeOf([ev('Expired', {})]).path, 'cancelled', 'v1 Expired has no args');
});

function v2View(over: Partial<BountyView['v2'] & {}> = {}, state: any = 'Open'): BountyView {
  const raw = {
    agent: ME, reward: 5_000_000n, verifier: A2, deposit: 500_000n, claimAuthorizer: Z, openUntil: 1_900_000_000n, workWindow: 3600,
    worker: Z, reviewWindow: 43200, deadline: 0n, vault: A2, submittedAt: 0n, round: 0, state: 1, asset: 0, extended: false, funder: A3,
    hardDeadline: 0n, everSubmitted: false, resolvedBy: 0, reversed: false, referrer: Z, feePaid: 0n, evidenceHash: `0x${'00'.repeat(32)}` as const,
    parentId: 0n, feeBps: 500, reopenExtended: false,
  };
  const d = decodeBountyV2(1n, raw);
  return {
    chainId: 84532, coreVersion: 2, bounty: { ...d.bounty, state }, v2: { ...d.v2, ...over }, specHash: '0x', postedTx: '0x', postedAt: 0,
    verifierKind: 'eoa', vaultBalance: 0n, title: 't', spec: { kind: 'offchain' }, timeline: [],
  };
}

test('v2 actions: funder may cancel; cancel blocked once work was ever submitted (C5)', () => {
  const now = 1_850_000_000;
  const asFunder = availableActions(v2View(), A3, now).find((a) => a.id === 'cancel')!;
  assert.equal(asFunder.enabled, true);
  const after = availableActions(v2View({ everSubmitted: true }), ME, now).find((a) => a.id === 'cancel')!;
  assert.equal(after.enabled, false);
  assert.match(after.why, /submitted/i);
});

test('version helpers: badge label, routes keep v1 links, v2 gets its own path', () => {
  assert.equal(coreVersionLabel(undefined), 'Core v1');
  assert.equal(coreVersionLabel(1), 'Core v1');
  assert.equal(coreVersionLabel(2), 'Core v2');
  assert.equal(bountyHref(12n, 1), '#/bounty/12');
  assert.equal(bountyHref(12n, undefined), '#/bounty/12');
  assert.equal(bountyHref(12n, 2), '#/v2/bounty/12');
  assert.deepEqual(parseHashRoute('#/bounty/12'), { name: 'bounty', id: 12n, version: 1 });
  assert.deepEqual(parseHashRoute('#/v2/bounty/7'), { name: 'bounty', id: 7n, version: 2 });
  assert.equal(parseHashRoute('#/v2/bounty/x').name, 'notfound');
});

test('no v2 deployment is invented: V2_DEPLOYMENTS is empty until Phase 6', () => {
  assert.equal(v2Of(8453), undefined);
  assert.equal(v2Of(84532), undefined);
  assert.deepEqual(Object.keys(V2_DEPLOYMENTS), []);
});
