// End-to-end: publish a spec / evidence manifest in calldata on a real local chain and read it back.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeFunctionData, keccak256, stringToBytes, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { startChain, KEYS, type Chain } from './anvil.js';
import {
  createClient, decodePostedParams, hashSpec, hashSpecExact, madBountyCoreAbi, readEvidence, readSpec,
  SPEC_MAGIC, TAIL_MAX_BYTES, type MADBountyClient, type PostParams, type PostedInfo,
} from '../src/index.js';

let chain: Chain;
let agent: MADBountyClient, worker: MADBountyClient;
const addr = (k: Hex) => privateKeyToAccount(k).address;
const A = addr(KEYS.agent), W = addr(KEYS.worker), V = addr(KEYS.verifier);

beforeAll(async () => {
  chain = await startChain();
  const mk = (k: Hex) =>
    createClient({ publicClient: chain.publicClient as never, walletClient: chain.wallet(k) as never, core: chain.core, usdc: chain.usdc });
  agent = mk(KEYS.agent); worker = mk(KEYS.worker);
  await chain.mint(A, 10_000_000_000n);
  await chain.mint(W, 10_000_000_000n);
});
afterAll(async () => { await chain?.stop(); });

async function params(specText: string, over: Partial<PostParams> = {}): Promise<PostParams> {
  const now = (await chain.publicClient.getBlock()).timestamp;
  return {
    verifier: V, reward: 10_000_000n, deposit: 1_000_000n, workWindow: 86400, reviewWindow: 86400,
    openUntil: now + 7n * 86400n, rejectMode: 'Burn', specHash: hashSpecExact(specText), ...over,
  };
}

/** The on-chain Posted record (carries the specHash the core stored). */
async function posted(id: bigint): Promise<PostedInfo> {
  return (await agent.getPostedLogs()).filter((p) => p.id === id).at(-1)!;
}

/** The tx input of the Posted event for `id`, read straight from the chain. */
async function postedInput(id: bigint): Promise<Hex> {
  const p = await posted(id);
  return (await chain.publicClient.getTransaction({ hash: p.transactionHash })).input;
}

describe('spec in post() calldata (anvil)', () => {
  it('a) post with specText -> the chain stores the bytes and keccak matches the on-chain specHash', async () => {
    const specText = JSON.stringify({
      specVersion: 'madb-spec/1', title: 'Write a haiku about escrow',
      instructions: 'Three lines, 5-7-7. Return the poem only.',
      acceptanceCriteria: [{ description: 'exactly three lines' }, { description: 'no extra commentary' }],
    });
    const { id } = await agent.post(await params(specText), { specText });

    const p = await posted(id);
    const input = await postedInput(id);
    // the tail is what we appended, and the published bytes hash to the on-chain specHash
    expect(input.endsWith(Buffer.from(specText, 'utf8').toString('hex'))).toBe(true);
    expect(input).toContain(Buffer.from(SPEC_MAGIC, 'utf8').toString('hex'));
    expect(keccak256(stringToBytes(specText))).toBe(p.specHash);
    expect(readSpec(input, p.specHash)).toBe(specText);

    // the SDK read path returns the same text, verified against the on-chain hash
    const got = await agent.getSpec(id);
    expect(got).toMatchObject({
      id, status: 'verified', specText, matchesOnchain: true, specHash: p.specHash,
      bytes: stringToBytes(specText).length, transactionHash: p.transactionHash,
    });
    expect(got.markers).toBe(1);

    // and the calldata still decodes as post(Params) — trailing bytes are ignored
    const decoded = decodeFunctionData({ abi: madBountyCoreAbi, data: input });
    expect(decoded.functionName).toBe('post');
    expect((decoded.args as readonly unknown[])[0]).toBeTruthy();
    expect(decodePostedParams(input).specHash).toBe(p.specHash);
    // the bounty really is Open on-chain, i.e. the tail did not disturb the call
    expect((await agent.getBounty(id)).state).toBe('Open');
  });

  it('b) a spec whose own TEXT contains the literal marker is still recoverable', async () => {
    // seed #44 style: the instructions quote the convention, so two markers appear in the calldata
    const specText = JSON.stringify({
      specVersion: 'madb-spec/1', title: 'Explain the calldata convention',
      instructions: `Describe why appendSpec writes ascii('${SPEC_MAGIC}') || utf8(spec). Quote the marker verbatim, then explain the reader loop.`,
      acceptanceCriteria: [{ description: 'mentions the marker' }],
    });
    expect(specText.split(SPEC_MAGIC).length - 1).toBe(1);
    const { id } = await agent.post(await params(specText), { specText });
    const input = await postedInput(id);
    // two marker occurrences: a naive "bytes after the last marker" reader fails here, ours must not
    expect(input.split(Buffer.from(SPEC_MAGIC, 'utf8').toString('hex')).length - 1).toBe(2);
    const p = await posted(id);
    expect(readSpec(input, p.specHash)).toBe(specText);
    const got = await agent.getSpec(id);
    expect(got).toMatchObject({ status: 'verified', specText, markers: 2 });
  });

  it('c) two spec-bearing posts: each calldata resolves to its own spec, nothing else', async () => {
    const one = JSON.stringify({ specVersion: 'madb-spec/1', title: 'first', instructions: 'a', acceptanceCriteria: [] });
    const two = JSON.stringify({ specVersion: 'madb-spec/1', title: 'second', instructions: 'b', acceptanceCriteria: [] });
    const p1 = await agent.post(await params(one), { specText: one });
    const p2 = await agent.post(await params(two), { specText: two });
    const [i1, i2] = await Promise.all([postedInput(p1.id), postedInput(p2.id)]);
    expect(readSpec(i1, hashSpecExact(one))).toBe(one);
    expect(readSpec(i1, hashSpecExact(two))).toBeNull();
    expect(readSpec(i2, hashSpecExact(two))).toBe(two);
    expect((await agent.getSpec(p1.id)).specText).toBe(one);
    expect((await agent.getSpec(p2.id)).specText).toBe(two);
  });

  it('d) a tampered spec does not verify: the reader returns null, it does not throw', async () => {
    const specText = JSON.stringify({ specVersion: 'madb-spec/1', title: 'tamper', instructions: 'x', acceptanceCriteria: [] });
    const { id } = await agent.post(await params(specText), { specText });
    const p = await posted(id);
    const input = await postedInput(id);
    // flip one payload byte on a copy of the calldata
    const bytes = Buffer.from(input.slice(2), 'hex');
    bytes[bytes.length - 3] ^= 0x01;
    const bad = ('0x' + bytes.toString('hex')) as Hex;
    expect(() => readSpec(bad, p.specHash)).not.toThrow();
    expect(readSpec(bad, p.specHash)).toBeNull();
    // and getSpec reports the mismatch rather than inventing text
    expect(await agent.getSpec(id, { inputOverride: bad })).toMatchObject({ status: 'mismatch', specText: null, matchesOnchain: false });
    // the untampered chain data still verifies (so the negative above is not vacuous)
    expect((await agent.getSpec(id)).specText).toBe(specText);
  });

  it('e) >16 KB is refused with a clear error before anything is sent', async () => {
    const huge = JSON.stringify({ specVersion: 'madb-spec/1', title: 'huge', instructions: 'x'.repeat(TAIL_MAX_BYTES), acceptanceCriteria: [] });
    const before = await agent.nextId();
    await expect(agent.post(await params(huge), { specText: huge })).rejects.toThrow(/16384|16 KB|too long/i);
    expect(await agent.nextId()).toBe(before); // nothing was posted
  });

  it('f) publishing a spec whose hash is not of the exact bytes throws instead of writing an unreadable bounty', async () => {
    const pretty = '{\n  "title": "x",\n  "n": 1\n}';               // what we would publish
    const canonical = JSON.stringify(JSON.parse(pretty));            // '{"n":1,"title":"x"}'
    const wrong = hashSpec(canonical, 'canonical');                  // a canonical-mode hash of the same object
    expect(wrong).not.toBe(hashSpecExact(pretty));
    const before = await agent.nextId();
    await expect(agent.post(await params(pretty, { specHash: wrong }), { specText: pretty })).rejects.toThrow(/specHash/);
    expect(await agent.nextId()).toBe(before);
    // ...whereas omitting specHash lets the SDK set the exact one and the bounty is readable
    const p = await params(pretty, { specHash: undefined as unknown as Hex });
    const { id } = await agent.post(p, { specText: pretty });
    expect((await agent.getSpec(id)).specText).toBe(pretty);
  });

  it('g) evidence manifest in submit() calldata is readable and matches evidenceHash', async () => {
    const specText = JSON.stringify({ specVersion: 'madb-spec/1', title: 'evidence test', instructions: 'inline', acceptanceCriteria: [] });
    const { id } = await agent.post(await params(specText), { specText });
    await worker.claim(id);
    const manifest = JSON.stringify({
      core: chain.core, chainId: 31337, id: String(id), worker: W,
      items: [{ name: 'haiku.txt', text: 'Escrow holds the stake\nworker ships, verifier reads\nsilence pays it out' }],
    });
    const hash = keccak256(stringToBytes(manifest));
    const res = await worker.submit(id, hash, { manifest });
    const tx = await chain.publicClient.getTransaction({ hash: res.hash });
    expect(readEvidence(tx.input, hash)).toBe(manifest);
    const got = await worker.getEvidence(id);
    expect(got).toMatchObject({ id, status: 'verified', manifest, matchesOnchain: true, evidenceHash: hash });
    const b = await worker.getBounty(id);
    expect(b.state).toBe('Submitted');
    expect(b.evidenceHash).toBe(hash);
    // a submit without a manifest reports absent rather than throwing
    expect(await worker.getEvidence(id, { inputOverride: '0x' })).toMatchObject({ status: 'absent', manifest: null });
  });

  it('h) unsigned tx builders carry the tails (host-wallet mode)', async () => {
    const specText = '{"specVersion":"madb-spec/1","title":"unsigned","instructions":"u","acceptanceCriteria":[]}';
    const p = await params(specText);
    const postTx = agent.txs.post(p, { specText });
    expect(readSpec(postTx.data, p.specHash)).toBe(specText);
    const manifest = '{"items":[]}';
    const mh = keccak256(stringToBytes(manifest));
    const subTx = worker.txs.submit(1n, mh, { manifest });
    expect(readEvidence(subTx.data, mh)).toBe(manifest);
    // no options -> unchanged behaviour (no tail at all)
    const plain = agent.txs.post(p).data;
    expect(plain).not.toContain(Buffer.from(SPEC_MAGIC, 'utf8').toString('hex'));
    expect(agent.txs.post(p, {}).data).toBe(plain);
    expect(worker.txs.submit(1n, mh).data).toBe(worker.txs.submit(1n, mh, {}).data);
  });
});
