// VerifiedRule exact-byte confirmation UI: pre-stake validation of candidate body
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, stringToHex, type Hex } from 'viem';
import {
  validateRuleCandidate, buildClaimWithRule, type RuleCandidateValidation,
} from '../src/v3/ruleConfirmation';

test('validateRuleCandidate: empty body is rejected', () => {
  const commitment = keccak256(stringToHex('exact body'));
  const result = validateRuleCandidate('', commitment);
  assert.equal(result.valid, false);
  assert.match(result.error!, /1 to 2048 bytes/i);
});

test('validateRuleCandidate: body over 2048 bytes is rejected', () => {
  const long = 'x'.repeat(2049);
  const commitment = keccak256(stringToHex(long));
  const result = validateRuleCandidate(long, commitment);
  assert.equal(result.valid, false);
  assert.match(result.error!, /2048 bytes/i);
  assert.ok(result.byteLength! > 2048);
});

test('validateRuleCandidate: body exactly 2048 bytes is accepted when hash matches', () => {
  const exact = 'x'.repeat(2048);
  const commitment = keccak256(stringToHex(exact));
  const result = validateRuleCandidate(exact, commitment);
  assert.equal(result.valid, true);
  assert.equal(result.byteLength, 2048);
  assert.equal(result.candidateBody, stringToHex(exact));
});

test('validateRuleCandidate: mismatched hash is rejected', () => {
  const commitment = keccak256(stringToHex('exact body'));
  const result = validateRuleCandidate('wrong body', commitment);
  assert.equal(result.valid, false);
  assert.match(result.error!, /does not match/i);
  assert.ok(result.candidateHash);
  assert.notEqual(result.candidateHash, commitment);
});

test('validateRuleCandidate: exact match is accepted', () => {
  const body = 'exact delivery body';
  const commitment = keccak256(stringToHex(body));
  const result = validateRuleCandidate(body, commitment);
  assert.equal(result.valid, true);
  assert.equal(result.error, undefined);
  assert.equal(result.byteLength, new TextEncoder().encode(body).length);
  assert.equal(result.candidateBody, stringToHex(body));
  assert.equal(result.candidateHash, commitment);
});

test('validateRuleCandidate: trimming is NOT applied — whitespace matters', () => {
  const bodyWithSpace = ' exact body ';
  const bodyTrimmed = 'exact body';
  const commitment = keccak256(stringToHex(bodyTrimmed));

  // The commitment is for the trimmed version
  const withSpace = validateRuleCandidate(bodyWithSpace, commitment);
  assert.equal(withSpace.valid, false);
  assert.match(withSpace.error!, /does not match/i);

  // Only the exact trimmed version matches
  const exact = validateRuleCandidate(bodyTrimmed, commitment);
  assert.equal(exact.valid, true);
});

test('validateRuleCandidate: multi-byte UTF-8 characters count as multiple bytes', () => {
  const emoji = '🎯'; // 4 bytes in UTF-8
  const body = emoji.repeat(512); // 2048 bytes exactly
  const bytes = new TextEncoder().encode(body);
  assert.equal(bytes.length, 2048);

  const commitment = keccak256(stringToHex(body));
  const result = validateRuleCandidate(body, commitment);
  assert.equal(result.valid, true);
  assert.equal(result.byteLength, 2048);

  // One more emoji pushes it over
  const tooLong = body + emoji;
  const tooLongResult = validateRuleCandidate(tooLong, keccak256(stringToHex(tooLong)));
  assert.equal(tooLongResult.valid, false);
  assert.match(tooLongResult.error!, /2048 bytes/i);
});

test('validateRuleCandidate: provides human-readable risk explanation', () => {
  const body = 'exact body';
  const commitment = keccak256(stringToHex(body));
  const result = validateRuleCandidate(body, commitment);
  assert.equal(result.valid, true);
  assert.ok(result.riskWarning);
  assert.match(result.riskWarning, /raw claim/i);
  assert.match(result.riskWarning, /stake/i);
});

test('buildClaimWithRule: includes candidateBody in claim action', () => {
  const id = 7n;
  const termsHash = `0x${'ab'.repeat(32)}` as Hex;
  const body = 'exact delivery';
  const commitment = keccak256(stringToHex(body));

  const validation = validateRuleCandidate(body, commitment);
  assert.equal(validation.valid, true);

  const action = buildClaimWithRule(id, termsHash, validation);
  assert.equal(action.action, 'claim');
  assert.equal(action.id, id);
  assert.equal(action.termsHash, termsHash);
  assert.equal(action.candidateBody, stringToHex(body));
});

test('buildClaimWithRule: throws when validation is invalid', () => {
  const id = 7n;
  const termsHash = `0x${'ab'.repeat(32)}` as Hex;
  const invalid: RuleCandidateValidation = {
    valid: false,
    error: 'Hash mismatch',
    byteLength: 10,
    candidateHash: `0x${'cc'.repeat(32)}` as Hex,
  };

  assert.throws(
    () => buildClaimWithRule(id, termsHash, invalid),
    /cannot build claim.*invalid/i
  );
});

test('buildClaimWithRule: candidateBody is never trimmed', () => {
  const id = 7n;
  const termsHash = `0x${'ab'.repeat(32)}` as Hex;
  const bodyWithWhitespace = '  exact  ';
  const commitment = keccak256(stringToHex(bodyWithWhitespace));

  const validation = validateRuleCandidate(bodyWithWhitespace, commitment);
  assert.equal(validation.valid, true);

  const action = buildClaimWithRule(id, termsHash, validation);
  // The hex must encode the EXACT string including whitespace
  assert.equal(action.candidateBody, stringToHex(bodyWithWhitespace));
  assert.notEqual(action.candidateBody, stringToHex(bodyWithWhitespace.trim()));
});

test('validateRuleCandidate: zero-byte inputs', () => {
  // Zero bytes is invalid (must be 1..2048)
  const empty = '';
  const commitment = keccak256(stringToHex(empty));
  const result = validateRuleCandidate(empty, commitment);
  assert.equal(result.valid, false);
  assert.equal(result.byteLength, 0);
  assert.match(result.error!, /1 to 2048/);
});

test('validateRuleCandidate: single-byte input', () => {
  const single = 'x';
  const commitment = keccak256(stringToHex(single));
  const result = validateRuleCandidate(single, commitment);
  assert.equal(result.valid, true);
  assert.equal(result.byteLength, 1);
});
