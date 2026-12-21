// v2 delivery guard + public revision notes (MADBEVID1 / MADBNOTE1), matching the MCP v2 tools:
//   submit        requires a PUBLIC manifest (exact bytes after MADBEVID1) or explicit externalDeliveryConfirmed
//   requestRevision requires publishNote+note (exact bytes after MADBNOTE1) or explicit externalDeliveryConfirmed
//   getBounty(id, {deliveryTx}) / getDelivery(id, txHash) verify the tx and read the inline text back
// Anvil only; real MADBountyCoreV2 artifact.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { keccak256, stringToBytes, stringToHex, type Hex } from 'viem';
import { startChainV2, KEYS, type ChainV2 } from './anvilV2.js';
import {
  createClientV2, hashEvidence, hashSpec, NOTE_MAGIC, NOTE_MAX_BYTES, EVIDENCE_MAGIC,
  appendNote, readNote, readNoteStatus, magicHex,
  type MADBountyClientV2, type PostParamsV2,
} from '../src/index.js';

let chain: ChainV2;
let agent: MADBountyClientV2, worker: MADBountyClientV2, verifier: MADBountyClientV2;
const addr = (k: `0x${string}`) => privateKeyToAccount(k).address;
const A = addr(KEYS.agent), W = addr(KEYS.worker), V = addr(KEYS.verifier);
const REWARD = 100_000_000n;
const DEPOSIT = 10_000_000n;
const hexOf = (s: string) => stringToHex(s).slice(2);

beforeAll(async () => {
  chain = await startChainV2();
  const mk = (k: `0x${string}`) => createClientV2({
    publicClient: chain.publicClient as never,
    walletClient: chain.wallet(k) as never,
    core: chain.core, usdc: chain.usdc, router: chain.router,
  });
  agent = mk(KEYS.agent);
  worker = mk(KEYS.worker);
  verifier = mk(KEYS.verifier);
  await chain.mint(A, 10_000_000_000n);
  await chain.mint(W, 10_000_000_000n);
});
afterAll(async () => { await chain?.stop(); });

async function params(over: Partial<PostParamsV2> = {}): Promise<PostParamsV2> {
  const now = (await chain.publicClient.getBlock()).timestamp;
  return {
    verifier: V, reward: REWARD, deposit: DEPOSIT, workWindow: 86400, reviewWindow: 86400,
    openUntil: now + 7n * 86400n, specHash: hashSpec({ task: 'v2 delivery test' }), ...over,
  };
}

async function claimed(over: Partial<PostParamsV2> = {}) {
  const { id } = await agent.post(await params(over));
  await worker.claim(id);
  return id;
}

async function txInput(hash: Hex): Promise<Hex> {
  return (await chain.publicClient.getTransaction({ hash })).input;
}

describe('v2 delivery guard — submit (MADBEVID1)', () => {
  it('refuses a submit with neither a public manifest nor externalDeliveryConfirmed', async () => {
    const id = await claimed();
    const h = hashEvidence('private evidence');
    await expect(worker.submit(id, h)).rejects.toThrow(/provide public manifest or confirm prior separate delivery/);
    await expect(worker.submit(id, h, { externalDeliveryConfirmed: false })).rejects.toThrow(/provide public manifest/);
    expect((await worker.getBounty(id)).state).toBe('Claimed');
  });

  it('validates the public manifest: JSON object, non-empty, matching id, <= 16 KB, hash binding', async () => {
    const id = await claimed();
    const good = JSON.stringify({ id: String(id), items: [{ name: 'a.txt', text: 'hi' }] });
    await expect(worker.submit(id, undefined, { manifest: 'not json' })).rejects.toThrow(/invalid manifest object or id/);
    await expect(worker.submit(id, undefined, { manifest: '[]' })).rejects.toThrow(/invalid manifest object or id/);
    await expect(worker.submit(id, undefined, { manifest: '{}' })).rejects.toThrow(/invalid manifest object or id/);
    await expect(worker.submit(id, undefined, { manifest: JSON.stringify({ id: String(id + 1n), items: [] }) }))
      .rejects.toThrow(/invalid manifest object or id/);
    const huge = JSON.stringify({ id: String(id), items: [{ name: 'big', text: 'x'.repeat(17_000) }] });
    await expect(worker.submit(id, undefined, { manifest: huge })).rejects.toThrow(/too long/);
    await expect(worker.submit(id, hashEvidence('other bytes'), { manifest: good })).rejects.toThrow(/does not match manifest/);
    expect((await worker.getBounty(id)).state).toBe('Claimed');
  });

  it('publishes the manifest after MADBEVID1 and reads it back via deliveryTx / getDelivery', async () => {
    const id = await claimed();
    const manifest = JSON.stringify({ id: String(id), chainId: 31337, items: [{ name: 'report.md', text: '# done' }] });
    const res = await worker.submit(id, undefined, { manifest });
    const input = await txInput(res.hash);
    expect(input.endsWith(hexOf(EVIDENCE_MAGIC + manifest))).toBe(true);
    const hash = keccak256(stringToBytes(manifest));

    const b = await worker.getBounty(id, { deliveryTx: res.hash });
    expect(b.state).toBe('Submitted');
    expect(b.evidenceHash).toBe(hash);
    expect(b.delivery).toEqual({ event: 'Submitted', hash: res.hash, digest: hash, text: manifest, untrusted: true });

    const d = await worker.getDelivery(id, res.hash);
    expect(d).toEqual({ id, round: 0, event: 'Submitted', hash: res.hash, digest: hash, text: manifest, untrusted: true });
    expect(await worker.getEvidence(id)).toMatchObject({ status: 'verified', text: manifest, matchesOnchain: true });
  });

  it('accepts a matching explicit evidenceHash with a manifest', async () => {
    const id = await claimed();
    const manifest = JSON.stringify({ items: [{ name: 'a', text: 'b' }] }); // no id field is allowed
    const h = hashEvidence(manifest);
    const res = await worker.submit(id, h, { manifest });
    expect((await worker.getDelivery(id, res.hash)).text).toBe(manifest);
  });

  it('explicit private route: externalDeliveryConfirmed submits hash only; inline read fails clearly', async () => {
    const id = await claimed();
    const h = hashEvidence('delivered out of band');
    const res = await worker.submit(id, h, { externalDeliveryConfirmed: true });
    expect(await txInput(res.hash)).not.toContain(hexOf(EVIDENCE_MAGIC));
    expect((await worker.getBounty(id)).state).toBe('Submitted');
    await expect(worker.getBounty(id, { deliveryTx: res.hash })).rejects.toThrow(/no matching inline bytes/);
    await expect(worker.getDelivery(id, res.hash)).rejects.toThrow(/no matching inline bytes/);
  });

  it('manifest text that quotes MADBEVID1 still verifies against the on-chain hash', async () => {
    const id = await claimed();
    const manifest = JSON.stringify({ id: String(id), note: `the marker ${EVIDENCE_MAGIC} is quoted inside` });
    const res = await worker.submit(id, undefined, { manifest });
    expect((await worker.getDelivery(id, res.hash)).text).toBe(manifest);
  });
});

describe('v2 revision guard — public note (MADBNOTE1)', () => {
  it('refuses a revision without publishNote or externalDeliveryConfirmed and validates the note', async () => {
    const id = await claimed();
    await worker.submit(id, hashEvidence('draft'), { externalDeliveryConfirmed: true });

    await expect(verifier.requestRevision(id)).rejects.toThrow(/confirm public note publication/);
    await expect(verifier.requestRevision(id, hashEvidence('x'))).rejects.toThrow(/confirm public note publication/);
    await expect(verifier.requestRevision(id, undefined, { publishNote: true })).rejects.toThrow(/public revision note required/);
    await expect(verifier.requestRevision(id, undefined, { publishNote: true, note: '   ' })).rejects.toThrow(/public revision note required/);
    await expect(verifier.requestRevision(id, undefined, { publishNote: true, note: 'x'.repeat(NOTE_MAX_BYTES + 1) }))
      .rejects.toThrow(/public revision note required/);
    await expect(verifier.requestRevision(id, hashEvidence('a'), { publishNote: true, note: 'b' }))
      .rejects.toThrow(/noteHash does not match note/);
    await expect(verifier.requestRevision(id, undefined, { externalDeliveryConfirmed: true }))
      .rejects.toThrow(/provide note or noteHash/);

    const b = await verifier.getBounty(id);
    expect(b.state).toBe('Submitted');
    expect(b.round).toBe(0);
  });

  it('publishes the note after MADBNOTE1 and reads it back; the old submit tx no longer matches the round', async () => {
    const id = await claimed();
    const sub = await worker.submit(id, hashEvidence('draft'), { externalDeliveryConfirmed: true });
    const note = 'please return the full report (round 1)';
    const rev = await verifier.requestRevision(id, undefined, { publishNote: true, note });
    expect(rev.noteHash).toBe(keccak256(stringToBytes(note)));
    expect((await txInput(rev.hash)).endsWith(hexOf(NOTE_MAGIC + note))).toBe(true);

    const b = await verifier.getBounty(id);
    expect(b.state).toBe('Claimed');
    expect(b.round).toBe(1);
    const d = await worker.getDelivery(id, rev.hash);
    expect(d).toEqual({ id, round: 1, event: 'RevisionRequested', hash: rev.hash, digest: rev.noteHash, text: note, untrusted: true });
    expect((await worker.getBounty(id, { deliveryTx: rev.hash })).delivery?.text).toBe(note);

    // round binding: the previous round's submit tx is not the current delivery
    await expect(worker.getBounty(id, { deliveryTx: sub.hash })).rejects.toThrow(/wrong bounty or round/);
    await expect(worker.getDelivery(id, sub.hash)).rejects.toThrow(/wrong bounty or round/);

    // the worker can submit a new public manifest in the new round and read it
    const manifest = JSON.stringify({ id: String(id), items: [{ name: 'final.md', text: 'complete' }] });
    const res = await worker.submit(id, undefined, { manifest });
    expect((await worker.getDelivery(id, res.hash)).text).toBe(manifest);
    expect((await worker.getDelivery(id, res.hash)).round).toBe(1);
  });

  it('relay revision with a public note publishes MADBNOTE1 via requestRevisionWithSig', async () => {
    const id = await claimed();
    await worker.submit(id, hashEvidence('draft'), { externalDeliveryConfirmed: true });
    const note = 'relayed revision note';
    const noteHash = hashEvidence(note);
    const sig = await verifier.signRevision(id, noteHash);
    const res = await agent.requestRevisionWithSig(id, noteHash, sig, { publishNote: true, note });
    expect(res.noteHash).toBe(noteHash);
    expect((await txInput(res.hash)).endsWith(hexOf(NOTE_MAGIC + note))).toBe(true);
    const d = await worker.getDelivery(id, res.hash);
    expect(d).toMatchObject({ id, round: 1, event: 'RevisionRequested', digest: noteHash, text: note, untrusted: true });
  });

  it('explicit private revision route confirms separate delivery and publishes no note', async () => {
    const id = await claimed();
    await worker.submit(id, hashEvidence('draft'), { externalDeliveryConfirmed: true });
    const h = hashEvidence('private revision instructions');
    const res = await verifier.requestRevision(id, h, { externalDeliveryConfirmed: true });
    expect(res.noteHash).toBe(h);
    expect(await txInput(res.hash)).not.toContain(hexOf(NOTE_MAGIC));
    expect((await worker.getBounty(id)).round).toBe(1);
    await expect(worker.getDelivery(id, res.hash)).rejects.toThrow(/no matching inline bytes/);
  });

  it('note text that quotes MADBNOTE1 still verifies against the on-chain noteHash', async () => {
    const id = await claimed();
    await worker.submit(id, hashEvidence('draft'), { externalDeliveryConfirmed: true });
    const note = `quote ${NOTE_MAGIC} verbatim in this revision note`;
    const rev = await verifier.requestRevision(id, undefined, { publishNote: true, note });
    expect((await worker.getDelivery(id, rev.hash)).text).toBe(note);
  });
});

describe('v2 delivery read negatives', () => {
  it('rejects a delivery tx that belongs to another bounty', async () => {
    const id1 = await claimed();
    const id2 = await claimed();
    const manifest = JSON.stringify({ id: String(id1), items: [{ name: 'a', text: 'b' }] });
    const res = await worker.submit(id1, undefined, { manifest });
    await expect(worker.getDelivery(id2, res.hash)).rejects.toThrow(/wrong bounty or round/);
    await expect(worker.getBounty(id2, { deliveryTx: res.hash })).rejects.toThrow(/wrong bounty or round/);
  });

  it('rejects a confirmed tx that is not a core delivery (no Submitted/RevisionRequested event)', async () => {
    const id = await claimed();
    // a real state-changing tx that is not a core delivery: USDC approve
    const approveHash = await chain.wallet(KEYS.worker).writeContract({
      address: chain.usdc,
      abi: [{ name: 'approve', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 's', type: 'address' }, { name: 'a', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }] }] as never,
      functionName: 'approve', args: [chain.core, 1n],
    } as never);
    await chain.publicClient.waitForTransactionReceipt({ hash: approveHash });
    await expect(worker.getDelivery(id, approveHash)).rejects.toThrow(/wrong bounty or round/);
  });
});

describe('MADBNOTE1 calldata helpers', () => {
  const base = '0x12345678' as Hex;

  it('appends and reads a note only when keccak256(exact bytes) matches', () => {
    const note = 'fix the intro';
    const h = hashEvidence(note);
    const data = appendNote(base, note);
    expect(data.startsWith(base)).toBe(true);
    expect(data.endsWith(hexOf(NOTE_MAGIC + note))).toBe(true);
    expect(readNote(data, h)).toBe(note);
    expect(readNoteStatus(data, h)).toMatchObject({ status: 'verified', text: note, bytes: note.length, markers: 1 });
    expect(readNote(data, hashEvidence('other'))).toBeNull();
    expect(readNoteStatus(data, hashEvidence('other')).status).toBe('mismatch');
    expect(readNote(base, h)).toBeNull();
    expect(magicHex('note')).toBe(stringToHex(NOTE_MAGIC));
    expect(NOTE_MAGIC).toBe('MADBNOTE1');
    expect(NOTE_MAX_BYTES).toBe(2048);
  });

  it('enforces the 2 KB cap and non-empty note', () => {
    expect(() => appendNote(base, '')).toThrow(/empty/);
    expect(() => appendNote(base, 'x'.repeat(NOTE_MAX_BYTES + 1))).toThrow(/too long.*2048/);
    const max = 'x'.repeat(NOTE_MAX_BYTES);
    const data = appendNote(base, max);
    expect(readNote(data, hashEvidence(max))).toBe(max);
  });

  it('a note that quotes MADBNOTE1 is still recovered', () => {
    const note = `mention ${NOTE_MAGIC} inside`;
    const data = appendNote(base, note);
    expect(readNote(data, hashEvidence(note))).toBe(note);
  });
});
