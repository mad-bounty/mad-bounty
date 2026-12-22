import { it, expect } from 'vitest';
import { v3InputSchema } from '../src/v3Tools.js';

const noSecret = '0x' + '7b'.repeat(4096);
const termsHash = '0x' + '11'.repeat(32);

it('v3 claim accepts optional candidateBody of exactly 1..2048 bytes', () => {
  for (const n of [1, 2, 2048]) {
    const candidateBody = '0x' + '61'.repeat(n);
    const r = v3InputSchema.safeParse({ action: 'claim', id: '7', termsHash, candidateBody });
    expect(r.success, `bytes=${n}`).toBe(true);
    if (r.success && r.data.action === 'claim') expect(r.data.candidateBody).toBe(candidateBody);
  }
  expect(v3InputSchema.safeParse({ action: 'claim', id: '7', termsHash }).success).toBe(true);
});

it('v3 claim rejects empty, oversized, odd, non-hex and non-public candidateBody shapes', () => {
  for (const candidateBody of ['0x', noSecret, '0x616', '0xzz', 'secret words', 2048, null, '0X6162']) {
    const r = v3InputSchema.safeParse({ action: 'claim', id: '7', termsHash, candidateBody });
    expect(r.success, String(candidateBody).slice(0, 16)).toBe(false);
  }
});

it('candidateBody is only allowed on claim', () => {
  expect(v3InputSchema.safeParse({ action: 'acceptJudge', id: '7', termsHash, candidateBody: '0x6162' }).success).toBe(false);
  expect(v3InputSchema.safeParse({ action: 'cancel', id: '7', candidateBody: '0x6162' }).success).toBe(false);
});

it('tool description explains candidateBody boundaries and the mandatory SDK gate', async () => {
  const src = await import('node:fs').then(fs => fs.readFileSync(new URL('../src/v3Tools.ts', import.meta.url), 'utf8'));
  expect(src).toMatch(/candidateBody/);
  expect(src).toMatch(/1\.\.2048 bytes/);
  expect(src).toMatch(/SDK/);
  expect(src).toMatch(/NOT included in the claim calldata/);
  expect(src).toMatch(/become public only if a later submit publishes/);
  expect(src).not.toMatch(/Public forever in calldata/);
  expect(src).not.toMatch(/Preview:/);
});
