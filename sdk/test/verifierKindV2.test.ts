// AUD-2 (audit/v2-internal/REPORT.md): MADBountyCoreV2.post accepts a CONTRACT verifier that does not answer
// core(), with empty verifierInit. Such a bounty can never be judged: only payOnTimeout / refundExpired move it.
// The core is immutable on Sepolia, so the worker-side gate must flag it. classifyVerifierV2 is pure; the
// probe results (code, core(), ERC-1271 answer) are passed in.
import { describe, expect, it } from 'vitest';
import { classifyVerifierV2 } from '../src/safetyV2.js';

const CORE = '0xaC380f82D8adB26271C50E37e5271da4602eE099' as const;
const OTHER = '0x0000000000000000000000000000000000000c02' as const;

describe('classifyVerifierV2 (AUD-2)', () => {
  it('EOA verifier', () => {
    const r = classifyVerifierV2({ core: CORE, hasCode: false });
    expect(r.kind).toBe('eoa');
    expect(r.warnings).toEqual([]);
  });
  it('adapter of this core', () => {
    expect(classifyVerifierV2({ core: CORE, hasCode: true, reportedCore: CORE }).kind).toBe('adapter');
  });
  it('adapter of another core is DANGER (the core would have refused it; treat as tampered data)', () => {
    const r = classifyVerifierV2({ core: CORE, hasCode: true, reportedCore: OTHER });
    expect(r.kind).toBe('foreignAdapter');
    expect(r.warnings.map((w) => [w.severity, w.code])).toContainEqual(['DANGER', 'FOREIGN_CORE_ADAPTER']);
  });
  it('ERC-1271 wallet (no core(), answers isValidSignature)', () => {
    const r = classifyVerifierV2({ core: CORE, hasCode: true, erc1271: true });
    expect(r.kind).toBe('wallet1271');
    expect(r.warnings.map((w) => w.code)).not.toContain('INERT_CONTRACT_VERIFIER');
  });
  it('contract with neither core() nor ERC-1271 is DANGER: nobody can ever settle it', () => {
    const r = classifyVerifierV2({ core: CORE, hasCode: true });
    expect(r.kind).toBe('inert');
    expect(r.warnings.map((w) => [w.severity, w.code])).toContainEqual(['DANGER', 'INERT_CONTRACT_VERIFIER']);
  });
  it('address comparison is case-insensitive', () => {
    expect(classifyVerifierV2({ core: CORE, hasCode: true, reportedCore: CORE.toLowerCase() as `0x${string}` }).kind)
      .toBe('adapter');
  });
});
