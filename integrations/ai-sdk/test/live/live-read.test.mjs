/**
 * Live read-only test against Base mainnet.
 *
 * Skips cleanly when the network is unavailable, so CI never fails on an RPC outage.
 * Proves what a mocked test cannot: that the tools read real bounties, real on-chain specs
 * and real evidence manifests from Base, and that a title appears only when the published
 * bytes hash to the on-chain specHash.
 *
 *   node --test test/live/live-read.test.mjs
 *
 * Two things make this work on a public RPC:
 *  - eth_getLogs is paid by block range, so the test pins known Posted transactions taken
 *    from the live board instead of scanning 3.4M blocks of history.
 *  - the `Posted` topic0 is taken from chain, not recomputed: the event has a different
 *    signature than the obvious field list suggests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const CORE = '0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850';
const RPC = process.env.MADB_RPC ?? 'https://base-rpc.publicnode.com';

/** Real bounties on Base mainnet: id, the post() tx, the post block, and the title the board shows. */
const KNOWN = [
  { id: '19', tx: '0x60403210d155ad1aa1d393c5832f2214f977e2dbf6cd22927d75f59a1fe6c754', block: '64197842', title: /Translate MAD Bounty llms\.txt/i },
  { id: '46', tx: '0xfd1a4b7c2d8c1247ca8e5d70c4e78ed7bf41f3a5c5fd3045991d967f63786675', block: '64199760', title: /stdlib-only Python script/i },
];

async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message ?? JSON.stringify(j.error)}`);
  return j.result;
}

async function reachable() {
  try {
    return typeof (await rpc('eth_blockNumber', [])) === 'string';
  } catch {
    return false;
  }
}

test('live: reads a real bounty spec and verifies it against the on-chain hash', async (t) => {
  if (!(await reachable())) {
    t.skip(`RPC unreachable (${RPC}) — skipping live test`);
    return;
  }

  const { madBountyTools } = await import('../../dist/index.js');
  const tools = madBountyTools({ rpcUrl: RPC, readOnly: true });

  for (const known of KNOWN) {
    const spec = await tools.getSpec.execute(
      { id: known.id, fromBlock: known.block },
      { toolCallId: 'spec', messages: [] },
    );
    assert.equal(spec.status, 'verified', `bounty ${known.id} spec should verify on-chain`);
    assert.equal(spec.matchesOnchain, true);
    assert.equal(typeof spec.specText, 'string');
    assert.ok(spec.specText.length > 0, 'a verified spec must carry text');
    assert.ok(spec.bytes > 0);
    // The title must come from the published bytes, not be invented.
    assert.match(String(spec.title), known.title, `bounty ${known.id} title should match the board`);
    t.diagnostic(`#${known.id} spec verified: ${spec.bytes}B title=${JSON.stringify(spec.title)}`);
  }
});

test('live: reads a real bounty record and evidence readback', async (t) => {
  if (!(await reachable())) {
    t.skip(`RPC unreachable (${RPC}) — skipping live test`);
    return;
  }
  const { madBountyTools } = await import('../../dist/index.js');
  const tools = madBountyTools({ rpcUrl: RPC, readOnly: true });

  const b = await tools.getBounty.execute({ id: '19' }, { toolCallId: 'b', messages: [] });
  assert.equal(b.id, '19');
  assert.match(b.verifier, /^0x[0-9a-fA-F]{40}$/);
  assert.ok(['Burn', 'Refund'].includes(b.rejectMode));
  assert.equal(typeof b.rewardUsdc, 'string');
  t.diagnostic(`#19 state=${b.state} reward=${b.rewardUsdc} verifier=${b.verifier}`);

  const ev = await tools.getEvidence.execute({ id: '19' }, { toolCallId: 'e', messages: [] });
  assert.ok(['verified', 'absent', 'mismatch', 'invalid'].includes(ev.status));
  if (ev.status === 'verified') {
    assert.equal(typeof ev.text, 'string');
    assert.ok(ev.text.length > 0, 'a verified evidence manifest must carry text');
  }
  t.diagnostic(`#19 evidence=${ev.status}${ev.text ? ` (${ev.text.length} chars)` : ''}`);
});

test('live: safety check answers for a real bounty', async (t) => {
  if (!(await reachable())) {
    t.skip(`RPC unreachable (${RPC}) — skipping live test`);
    return;
  }
  const { madBountyTools } = await import('../../dist/index.js');
  const tools = madBountyTools({ rpcUrl: RPC, readOnly: true });
  const report = await tools.checkBountySafety.execute(
    { id: '19' },
    { toolCallId: 'safe', messages: [] },
  );
  assert.equal(typeof report.safe, 'boolean', 'safety report must carry a boolean safe flag');
  assert.ok(Array.isArray(report.warnings), 'safety report must carry warnings');
  t.diagnostic(`#19 safe=${report.safe} warnings=${report.warnings.length}`);
});
