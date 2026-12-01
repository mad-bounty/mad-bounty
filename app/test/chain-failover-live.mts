// Live failover check (no key): primary RPC forced dead -> calls go to free fallbacks, history to the explorer snapshot. Run: npx tsx test/chain-failover-live.mts
import assert from 'node:assert/strict';
import { createReader } from '../src/chain/reads';
import { CHAINS } from '../src/config';
const of = globalThis.fetch; const hits: Record<string, number> = {};
globalThis.fetch = (async (u: any, i: any) => {
  const url = String(u); const host = url.startsWith('/') ? 'snapshot' : new URL(url).host; hits[host] = (hits[host] ?? 0) + 1;
  if (host === 'base-rpc.publicnode.com') throw new TypeError('fetch failed (simulated outage)');
  return of(url.startsWith('/') ? 'https://madbounty.org' + url : u, i);
}) as any;
const r = createReader(8453);
const t = Date.now();
const list = await r.listBounties();
console.log('list', list.length, 'snapshot?', r.isSnapshot(), (Date.now() - t) + 'ms', hits);
assert.ok(list.length >= 46);
const b21 = list.find((b) => b.id === 21n)!;
console.log('#21', b21.state, b21.title);
const v = await r.getBountyView(11n);
console.log('#11', v.bounty.state, v.title, v.timeline.map((e) => e.kind).join('>'), 'paid', v.timeline.find((e) => e.kind === 'Paid')?.args.toWorker);
assert.equal(typeof v.timeline.find((e) => e.kind === 'Paid')?.args.toWorker, 'bigint');
console.log('fee', await r.feeBps(), 'hits', hits);
