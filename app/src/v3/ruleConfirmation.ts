// VerifiedRule exact-byte confirmation: validate candidate body before stake
import { keccak256, stringToHex, type Hex } from 'viem';
import type { ActionV3 } from '@mad-bounty/sdk';

/**
 * Result of validating a VerifiedRule candidate body against its onchain ruleCommitment.
 * Before any claim or approval, the UI must collect the exact UTF-8 candidate body
 * (length 1..2048 bytes) and confirm it matches the onchain ruleCommitment.
 */
export interface RuleCandidateValidation {
  valid: boolean;
  /** Human-readable error when valid is false. */
  error?: string;
  /** The exact byte length of the UTF-8 encoding. */
  byteLength?: number;
  /** The hex-encoded candidate body, only when valid is true. */
  candidateBody?: Hex;
  /** keccak256 of the candidate body. */
  candidateHash?: Hex;
  /** Human-readable risk warning about raw VerifiedRule claims (always present when valid). */
  riskWarning?: string;
}

const RULE_BODY_MIN = 1;
const RULE_BODY_MAX = 2048;

const RISK_WARNING =
  'Raw claim risk: You are staking an amount equal to the reward. ' +
  'If the submitted body does not match the rule exactly (byte-for-byte), ' +
  'your stake will be lost. Verify the exact body carefully before proceeding. ' +
  'No trimming or normalization is applied — whitespace, capitalization, and encoding must match exactly.';

/**
 * Validate a VerifiedRule candidate body before the claim. The body must:
 * - Be exactly 1 to 2048 UTF-8 bytes (no trimming)
 * - Hash to the given ruleCommitment: keccak256(stringToHex(body)) === ruleCommitment
 *
 * This is a pre-stake safety check: a mismatch means the worker's stake will be lost on submit.
 */
export function validateRuleCandidate(
  candidateBody: string,
  ruleCommitment: Hex
): RuleCandidateValidation {
  // Measure exact UTF-8 byte length (multi-byte characters count correctly)
  const bytes = new TextEncoder().encode(candidateBody);
  const byteLength = bytes.length;

  if (!candidateBody.trim()) {
    return { valid: false, error: 'Candidate body must be 1 to 2048 bytes and not whitespace-only (the SDK rejects blank bodies).', byteLength };
  }
  if (byteLength < RULE_BODY_MIN || byteLength > RULE_BODY_MAX) {
    return {
      valid: false,
      error: `Candidate body must be ${RULE_BODY_MIN} to ${RULE_BODY_MAX} bytes. Current: ${byteLength} bytes.`,
      byteLength,
    };
  }

  // Match SDK delivery() restrictions before funding or staking, not just at submit.
  if (byteLength === 32 || /^(?:0x)?[a-f\d]{32,}$/i.test(candidateBody.trim())) {
    return { valid: false, error: 'The SDK cannot submit 32-byte bodies or naked hashes.', byteLength };
  }
  // NO trimming: the exact string is hashed
  const candidateHex = stringToHex(candidateBody);
  const candidateHash = keccak256(candidateHex);

  if (candidateHash.toLowerCase() !== ruleCommitment.toLowerCase()) {
    return {
      valid: false,
      error: `Candidate body hash does not match the onchain ruleCommitment. Expected ${ruleCommitment}, got ${candidateHash}.`,
      byteLength,
      candidateHash,
    };
  }

  return {
    valid: true,
    byteLength,
    candidateBody: candidateHex,
    candidateHash,
    riskWarning: RISK_WARNING,
  };
}

/**
 * Build a VerifiedRule claim action with the validated candidate body.
 * The SDK will pass candidateBody to the contract on claim.
 *
 * Throws if the validation is invalid (the UI must not allow this path).
 */
export function buildClaimWithRule(
  id: bigint,
  termsHash: Hex,
  validation: RuleCandidateValidation
): ActionV3 & { candidateBody?: Hex } {
  if (!validation.valid) {
    throw new Error(`Cannot build claim action: validation is invalid. ${validation.error}`);
  }

  return {
    action: 'claim',
    id,
    termsHash,
    candidateBody: validation.candidateBody!,
  };
}
