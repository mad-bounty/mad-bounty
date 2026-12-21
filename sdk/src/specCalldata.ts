// Spec- and evidence-in-calldata: the on-chain conventions the app, the explorer and the seed scripts
// already use.
//
//   post(Params)      calldata || ascii("MADBSPEC1") || exact-UTF-8-spec-bytes
//   submit(id,hash)   calldata || ascii("MADBEVID1") || exact-UTF-8-manifest-bytes
//   requestRevision   calldata || ascii("MADBNOTE1") || exact-UTF-8-note-bytes
//
// Solidity's ABI decoder stops after the declared arguments, so trailing bytes are free storage that
// costs only gas and needs no hosting. The hash that goes on-chain is keccak256 of the EXACT bytes
// appended (not the canonical-JSON hash of an equivalent object — see hashSpecExact vs hashSpec).
//
// Readers must NOT trust "the last marker": a spec or manifest may quote the marker in its own text
// (seed bounty #44 did exactly that). Try every occurrence from the end until the hash matches.
import {
  bytesToHex, concatHex, decodeFunctionData, hexToBytes, keccak256, stringToBytes, stringToHex, type Hex,
} from 'viem';
import { madBountyCoreAbi } from './abi.js';
import { canonicalJson } from './spec.js';
import type { TailStatus } from './types.js';

export const SPEC_MAGIC = 'MADBSPEC1';
export const EVIDENCE_MAGIC = 'MADBEVID1';
export const NOTE_MAGIC = 'MADBNOTE1';
/** Hard cap on a published payload, in bytes (both conventions share it). */
export const TAIL_MAX_BYTES = 16_384;
/** Hard cap on a published revision note, in bytes. */
export const NOTE_MAX_BYTES = 2_048;

const SPEC_MAGIC_BYTES = stringToBytes(SPEC_MAGIC);
const EVIDENCE_MAGIC_BYTES = stringToBytes(EVIDENCE_MAGIC);
const NOTE_MAGIC_BYTES = stringToBytes(NOTE_MAGIC);

export interface ReadResult {
  status: TailStatus;
  /** The published text, only when status === 'verified'. */
  text: string | null;
  /** Byte length of the candidate that matched (or of the only candidate when 'invalid'). */
  bytes: number;
  /** How many marker occurrences the calldata contained. */
  markers: number;
  reason?: string;
}

/** keccak256 of the exact UTF-8 bytes — the hash the core compares against for a published spec. */
export function hashSpecExact(specText: string): Hex {
  return keccak256(stringToBytes(specText));
}

/**
 * The exact text to publish for a spec. A string is published verbatim (byte-for-byte, so a spec the
 * agent already has hashes to what it expects); any other value is published as canonical JSON
 * (sorted keys, no whitespace), which is deterministic and re-derivable.
 */
export function specTextOf(spec: unknown): string {
  if (typeof spec === 'string') {
    if (!spec.length) throw new Error('spec is empty');
    return spec;
  }
  const text = canonicalJson(spec);
  if (!text.length) throw new Error('spec is empty');
  return text;
}

function payloadBytes(text: string, what: 'spec' | 'evidence' | 'note'): Uint8Array {
  const bytes = stringToBytes(text);
  const max = what === 'note' ? NOTE_MAX_BYTES : TAIL_MAX_BYTES;
  if (bytes.length === 0) throw new Error(`${what} is empty; an empty payload cannot be verified (nothing to hash)`);
  if (bytes.length > max) {
    const label = max === TAIL_MAX_BYTES ? '16 KB' : '2 KB';
    throw new Error(
      `${what} is too long (${bytes.length} bytes; max ${max} = ${label}). ` +
      `Everything in calldata is public and permanent — trim it or publish a shorter spec and put long material behind a URI.`,
    );
  }
  return bytes;
}

function append(data: Hex, magic: Uint8Array, text: string, what: 'spec' | 'evidence' | 'note'): Hex {
  const bytes = payloadBytes(text, what);
  return concatHex([data, bytesToHex(magic), bytesToHex(bytes)]);
}

/** Append ascii(MADBSPEC1) || utf8(specText) to post() calldata. Throws if empty or over 16 KB. */
export function appendSpec(data: Hex, specText: string): Hex {
  return append(data, SPEC_MAGIC_BYTES, specText, 'spec');
}

/** Append ascii(MADBEVID1) || utf8(manifest) to submit() calldata. Throws if empty or over 16 KB. */
export function appendEvidence(data: Hex, manifest: string): Hex {
  return append(data, EVIDENCE_MAGIC_BYTES, manifest, 'evidence');
}

/** Append ascii(MADBNOTE1) || utf8(note) to requestRevision() calldata. Throws if empty or over 2 KB. */
export function appendNote(data: Hex, note: string): Hex {
  return append(data, NOTE_MAGIC_BYTES, note, 'note');
}

function lastIndexOf(hay: Uint8Array, needle: Uint8Array, from: number): number {
  outer: for (let i = Math.min(from, hay.length - needle.length); i >= 0; i--) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Recover a payload appended with `magic` whose keccak256 must equal `hash`.
 * Every marker occurrence is tried from the end backwards, so text that quotes the marker still resolves.
 * Never throws: unreadable input is reported as 'absent' / 'invalid'.
 */
function read(data: Hex, magic: Uint8Array, hash: Hex, what: string, maxBytes: number = TAIL_MAX_BYTES): ReadResult {
  const empty: ReadResult = { status: 'absent', text: null, bytes: 0, markers: 0 };
  let bytes: Uint8Array;
  try {
    if (typeof data !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(data)) return { ...empty, reason: 'calldata is not 0x-hex' };
    bytes = hexToBytes(data);
  } catch (e) {
    return { ...empty, reason: `calldata is not 0x-hex (${(e as Error).message})` };
  }
  const want = hash.toLowerCase();
  let markers = 0;
  let sawCandidate = false;
  let invalidReason: string | undefined;
  let invalidBytes = 0;
  for (let at = lastIndexOf(bytes, magic, bytes.length); at >= 0; at = lastIndexOf(bytes, magic, at - 1)) {
    markers++;
    const cand = bytes.slice(at + magic.length);
    if (cand.length === 0 || cand.length > maxBytes) continue;
    sawCandidate = true;
    if (keccak256(cand).toLowerCase() !== want) continue;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(cand);
      return { status: 'verified', text, bytes: cand.length, markers };
    } catch (e) {
      invalidReason = `${what} matches the hash but is not valid UTF-8 (${(e as Error).message})`;
      invalidBytes = cand.length;
    }
  }
  if (invalidReason) return { status: 'invalid', text: null, bytes: invalidBytes, markers, reason: invalidReason };
  if (sawCandidate) {
    return {
      status: 'mismatch', text: null, bytes: 0, markers,
      reason: `${what} bytes were published but keccak256(bytes) != ${hash}; the text was altered, or the hash is of different bytes (canonical vs exact JSON)`,
    };
  }
  return { status: 'absent', text: null, bytes: 0, markers, reason: `no ${what} payload in this calldata` };
}

export function readSpecStatus(data: Hex, specHash: Hex): ReadResult {
  return read(data, SPEC_MAGIC_BYTES, specHash, 'spec');
}

export function readEvidenceStatus(data: Hex, evidenceHash: Hex): ReadResult {
  return read(data, EVIDENCE_MAGIC_BYTES, evidenceHash, 'evidence');
}

export function readNoteStatus(data: Hex, noteHash: Hex): ReadResult {
  return read(data, NOTE_MAGIC_BYTES, noteHash, 'note', NOTE_MAX_BYTES);
}

/** Published spec text, or null when absent / tampered / not UTF-8. Never throws. */
export function readSpec(data: Hex, specHash: Hex): string | null {
  return readSpecStatus(data, specHash).text;
}

/** Published evidence manifest, or null when absent / tampered / not UTF-8. Never throws. */
export function readEvidence(data: Hex, evidenceHash: Hex): string | null {
  return readEvidenceStatus(data, evidenceHash).text;
}

/** Published revision note, or null when absent / tampered / not UTF-8. Never throws. */
export function readNote(data: Hex, noteHash: Hex): string | null {
  return readNoteStatus(data, noteHash).text;
}

/** decode the post(Params) arguments out of a calldata that may carry a trailing payload. */
export function decodePostedParams(data: Hex) {
  const d = decodeFunctionData({ abi: madBountyCoreAbi, data });
  if (d.functionName !== 'post') throw new Error(`not a post() calldata (selector decodes as ${d.functionName})`);
  return (d.args as readonly [{ specHash: Hex; [k: string]: unknown }])[0];
}

/** The marker literal, as hex bytes, e.g. '0x4d4144425350454331' for MADBSPEC1. */
export function magicHex(kind: 'spec' | 'evidence' | 'note' = 'spec'): Hex {
  return stringToHex(kind === 'spec' ? SPEC_MAGIC : kind === 'evidence' ? EVIDENCE_MAGIC : NOTE_MAGIC);
}
