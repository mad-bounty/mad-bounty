// Pure tests for the spec/evidence-in-calldata convention (no chain).
import { describe, expect, it } from 'vitest';
import { encodeFunctionData, keccak256, stringToBytes, type Hex } from 'viem';
import { madBountyCoreAbi } from '../src/abi.js';
import { toContractParams } from '../src/encode.js';
import {
  appendEvidence, appendSpec, EVIDENCE_MAGIC, hashSpecExact, readEvidence, readEvidenceStatus,
  readSpec, readSpecStatus, specTextOf, SPEC_MAGIC, TAIL_MAX_BYTES,
} from '../src/index.js';

const CALldata = '0xdeadbeef' as Hex;
const h = (s: string) => keccak256(stringToBytes(s));

describe('appendSpec / appendEvidence', () => {
  it('appends ascii(MAGIC) || exact UTF-8 bytes and nothing else', () => {
    const spec = '{"title":"t","instructions":"do it"}';
    const out = appendSpec(CALldata, spec);
    expect(out).toBe((CALldata + Buffer.from(SPEC_MAGIC, 'utf8').toString('hex') + Buffer.from(spec, 'utf8').toString('hex')).toLowerCase());
    expect(out.startsWith(CALldata)).toBe(true);
  });

  it('keeps multi-byte UTF-8 byte-exact', () => {
    const spec = '{"title":"翻译 — ünïcode ✓"}';
    const out = appendSpec(CALldata, spec);
    expect(readSpec(out, h(spec))).toBe(spec);
    // byte length, not code-unit length
    expect(out.length).toBe(CALldata.length + (SPEC_MAGIC.length + Buffer.from(spec, 'utf8').length) * 2);
  });

  it(`accepts exactly ${TAIL_MAX_BYTES} bytes and rejects one more, with a clear error`, () => {
    expect(TAIL_MAX_BYTES).toBe(16_384);
    const exact = 'a'.repeat(TAIL_MAX_BYTES);
    expect(() => appendSpec(CALldata, exact)).not.toThrow();
    expect(readSpec(appendSpec(CALldata, exact), h(exact))).toBe(exact);
    // multi-byte chars count by bytes: 8192 x 2-byte chars is exactly the cap
    expect(() => appendSpec(CALldata, 'é'.repeat(TAIL_MAX_BYTES / 2))).not.toThrow();
    expect(() => appendSpec(CALldata, 'é'.repeat(TAIL_MAX_BYTES / 2 + 1))).toThrow(/16384|16 KB|too long/i);
    expect(() => appendEvidence(CALldata, 'b'.repeat(TAIL_MAX_BYTES + 1))).toThrow(/16384|16 KB|too long/i);
  });

  it('rejects empty payloads (an empty tail is indistinguishable from absent)', () => {
    expect(() => appendSpec(CALldata, '')).toThrow(/empty/i);
    expect(() => appendEvidence(CALldata, '')).toThrow(/empty/i);
  });
});

describe('readSpec / readEvidence', () => {
  it('returns the text when keccak256(bytes) matches', () => {
    const spec = '{"a":1}';
    expect(readSpec(appendSpec(CALldata, spec), h(spec))).toBe(spec);
    const man = '{"items":[{"name":"x","text":"y"}]}';
    expect(readEvidence(appendEvidence(CALldata, man), h(man))).toBe(man);
  });

  it('returns null (never throws) for absent, tampered and non-hex input', () => {
    expect(readSpec(CALldata, h('x'))).toBeNull();
    const out = appendSpec(CALldata, '{"a":1}');
    expect(readSpec(out, h('{"a":2}'))).toBeNull();
    // one byte changed inside the payload -> hash no longer matches
    const tampered = (out.slice(0, -2) + (out.endsWith('1') ? '32' : '31')) as Hex;
    expect(readSpec(tampered, h('{"a":1}'))).toBeNull();
    expect(readSpec('0xzz' as Hex, h('x'))).toBeNull();
    expect(readSpec('0x', h('x'))).toBeNull();
    expect(readEvidence(out, h('{"a":1}'))).toBeNull();
  });

  it('resolves a spec whose own text contains the literal marker (seed #44)', () => {
    const spec = '{"title":"why readers break","instructions":"the marker MADBSPEC1 appears in this text"}';
    expect(spec).toContain(SPEC_MAGIC);
    const out = appendSpec(CALldata, spec);
    // two occurrences of the marker: the naive "last one" reader fails, the from-the-end loop must not
    expect(readSpec(out, h(spec))).toBe(spec);
  });

  it('resolves a spec that ends with the marker itself', () => {
    const spec = '{"x":"' + SPEC_MAGIC + '"}';
    expect(readSpec(appendSpec(CALldata, spec), h(spec))).toBe(spec);
  });

  it('two markers in one calldata: the last appended payload wins', () => {
    const a = '{"v":"first"}';
    const b = '{"v":"second"}';
    const out = appendSpec(appendSpec(CALldata, a), b);
    expect(readSpec(out, h(b))).toBe(b);
    expect(readSpec(out, h(a))).toBeNull();
    // A reader only ever trusts the candidate that hashes: when a second tail follows the first payload,
    // the earlier payload's candidate is polluted and is rejected instead of guessed at.
    const mixed = appendEvidence(appendSpec(CALldata, a), b);
    expect(readSpec(mixed, h(a))).toBeNull();
    expect(readEvidence(mixed, h(b))).toBe(b);
  });

  it('reports status so callers can tell absent from tampered', () => {
    const spec = '{"a":1}';
    const out = appendSpec(CALldata, spec);
    expect(readSpecStatus(out, h(spec))).toMatchObject({ status: 'verified', text: spec });
    expect(readSpecStatus(CALldata, h(spec)).status).toBe('absent');
    expect(readSpecStatus(out, h('nope')).status).toBe('mismatch');
    expect(readEvidenceStatus(out, h(spec)).status).toBe('absent');
    // a payload that matches the hash but is not valid UTF-8 is reported, not thrown
    const bad = '0x' + Buffer.from(SPEC_MAGIC, 'utf8').toString('hex') + 'ff';
    expect(readSpecStatus(bad, keccak256('0xff' as Hex)).status).toBe('invalid');
  });
});

describe('hash conventions (defect 3)', () => {
  it('hashSpecExact hashes the exact bytes; canonical hashSpec may differ', () => {
    const pretty = '{\n  "title": "x",\n  "n": 1\n}';
    expect(hashSpecExact(pretty)).toBe(keccak256(stringToBytes(pretty)));
    // the published bytes round-trip against the exact hash, never against the canonical one
    const out = appendSpec(CALldata, pretty);
    expect(readSpec(out, hashSpecExact(pretty))).toBe(pretty);
    expect(readSpec(out, h(JSON.stringify(JSON.parse(pretty))))).toBeNull();
  });

  it('specTextOf publishes a deterministic string for object specs', () => {
    expect(specTextOf({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(specTextOf('{"b":2,"a":1}')).toBe('{"b":2,"a":1}'); // a string is published verbatim
    expect(hashSpecExact(specTextOf({ b: 2, a: 1 }))).toBe(hashSpecExact('{"a":1,"b":2}'));
  });
});

describe('calldata still decodes with the tail attached', () => {
  it('the core ABI decodes the encoded params out of a tailed calldata', () => {
    const params = toContractParams({
      verifier: '0x00000000000000000000000000000000000000a1', reward: 1_000_000n, workWindow: 3600,
      reviewWindow: 43_200, openUntil: 1_900_000_000n, specHash: h('{"a":1}'),
    });
    const plain = encodeFunctionData({ abi: madBountyCoreAbi, functionName: 'post', args: [params] });
    const tailed = appendSpec(plain, '{"a":1}');
    expect(tailed.startsWith(plain)).toBe(true);
    expect(tailed.slice(0, 10)).toBe(plain.slice(0, 10)); // same selector
    expect(readSpec(tailed, h('{"a":1}'))).toBe('{"a":1}');
  });
});
