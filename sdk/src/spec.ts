import { keccak256, stringToBytes, type Hex } from 'viem';

/**
 * Deterministic JSON: object keys sorted (by UTF-16 code unit), no whitespace.
 * Rejects values JSON cannot represent faithfully (undefined, functions, NaN/Infinity, bigint).
 */
export function canonicalJson(value: unknown): string {
  return ser(value, '$');
}

function ser(v: unknown, path: string): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
      return JSON.stringify(v);
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number at ${path}`);
      return JSON.stringify(v);
    case 'object': {
      if (Array.isArray(v)) return '[' + v.map((x, i) => ser(x, `${path}[${i}]`)).join(',') + ']';
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
      return '{' + keys.map((k) => JSON.stringify(k) + ':' + ser(obj[k], `${path}.${k}`)).join(',') + '}';
    }
    default:
      throw new Error(`canonicalJson: unsupported ${typeof v} at ${path}`);
  }
}

/** keccak256 of arbitrary evidence bytes or UTF-8 text. */
export function hashEvidence(evidence: string | Uint8Array): Hex {
  return keccak256(typeof evidence === 'string' ? stringToBytes(evidence) : evidence);
}

export type SpecHashMode = 'exact' | 'canonical';

/**
 * Spec hash in the convention the chain expects.
 *
 * - 'exact' (default): keccak256 of the exact UTF-8 bytes you will publish. On-chain, specHash is compared
 *   against keccak256(bytes after the MADBSPEC1 marker), so this is the only hash a calldata-published spec
 *   can match. Strings are hashed verbatim; objects are hashed as their canonical JSON, which is also the
 *   exact text `specTextOf` publishes — so hash and published bytes agree by construction.
 * - 'canonical': canonical JSON only (sorted keys, no whitespace), for specs compared off-chain where both
 *   sides canonicalise. NOTE: it will NOT match a spec published in calldata unless that spec was already
 *   canonical JSON with no whitespace.
 */
export function hashSpec(spec: unknown, mode: SpecHashMode = 'exact'): Hex {
  if (mode === 'canonical') {
    const value = typeof spec === 'string' ? JSON.parse(spec) : spec;
    return keccak256(stringToBytes(canonicalJson(value)));
  }
  if (mode !== 'exact') throw new Error(`hashSpec: mode must be 'exact' or 'canonical' (got ${String(mode)})`);
  return keccak256(stringToBytes(typeof spec === 'string' ? spec : canonicalJson(spec)));
}

/** keccak256 of the canonical JSON of a spec, ignoring key order and whitespace (mode 'canonical'). */
export function hashSpecCanonical(spec: unknown): Hex {
  return hashSpec(spec, 'canonical');
}
