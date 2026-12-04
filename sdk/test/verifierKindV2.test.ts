// AUD-2 (audit/v2-internal/REPORT.md): MADBountyCoreV2.post accepts a CONTRACT verifier that does not answer
// core(), with empty verifierInit. Such a bounty can never be judged: only payOnTimeout / refundExpired move it.
// The core is immutable on Sepolia, so the worker-side gate must flag it. classifyVerifierV2 is pure; the
// probe results (code, core(), ERC-1271 answer) are passed in.
import { describe, expect, it } from 'vitest';
import { classifyVerifierV2, probeVerifierV2 } from '../src/safetyV2.js';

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
  it('probe: a Safe that reverts WITH a reason on an unsigned digest is a wallet (matches the core rule)', async () => {
    const err = Object.assign(new Error('execution reverted: GS020'), { data: '0x08c379a0' });
    const pc = {
      getCode: async () => '0x6080',
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === 'core') throw new Error('execution reverted');
        throw err;
      },
    };
    const p = await probeVerifierV2(pc as never, CORE, OTHER);
    expect(p.erc1271Via).toBe('revertData');
    const c = classifyVerifierV2(p);
    expect(c.kind).toBe('wallet1271');
    expect(c.warnings.map((x) => x.code)).toEqual(['UNPROVEN_1271_VERIFIER']);   // WARN, not DANGER (IMD-5)
    expect(c.warnings[0].severity).toBe('WARN');
  });
  it('probe: an empty revert (no isValidSignature) stays inert', async () => {
    const pc = {
      getCode: async () => '0x6080',
      readContract: async () => { throw Object.assign(new Error('execution reverted'), { data: '0x' }); },
    };
    expect(classifyVerifierV2(await probeVerifierV2(pc as never, CORE, OTHER)).kind).toBe('inert');
  });
  it('EIP-7702 account (23-byte 0xef0100 designator) is an EOA with a key', () => {
    expect(classifyVerifierV2({ core: CORE, hasCode: true, code: `0xef0100${'11'.repeat(20)}` }).kind).toBe('eoa');
    expect(classifyVerifierV2({ core: CORE, hasCode: true, code: `0xef0200${'11'.repeat(20)}` }).kind).toBe('inert');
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
