// PURE: core-version helpers shared by routing, cards and the bounty header.
import type { CoreVersion } from '../types';

export function coreVersionLabel(v: CoreVersion | undefined): string {
  return v === 2 ? 'Core v2' : 'Core v1';
}

/** v1 links stay exactly as before (`#/bounty/12`); v2 ids live under `#/v2/` because ids restart per core. */
export function bountyHref(id: bigint, v: CoreVersion | undefined): string {
  return v === 2 ? `#/v2/bounty/${id}` : `#/bounty/${id}`;
}

export type RouteName = 'browse' | 'bounty' | 'post' | 'me' | 'help' | 'v3' | 'v3bounty' | 'notfound';
export interface ParsedRoute { name: RouteName; id?: bigint; version?: CoreVersion }

export function parseHashRoute(h: string): ParsedRoute {
  const raw = h.replace(/^#/, '') || '/';
  const path = raw.split('?')[0] ?? '/';
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'browse' };
  if (parts[0] === 'bounty' && parts[1] && /^\d+$/.test(parts[1])) return { name: 'bounty', id: BigInt(parts[1]), version: 1 };
  if (parts[0] === 'v2' && parts[1] === 'bounty' && parts[2] && /^\d+$/.test(parts[2])) return { name: 'bounty', id: BigInt(parts[2]), version: 2 };
  // Protocol v3 preview (local only, not deployed). Never accepts a deployment from the URL.
  if (parts[0] === 'v3') {
    if (!parts[1]) return { name: 'v3' };
    if (parts[1] === 'bounty' && parts[2] && /^\d+$/.test(parts[2]) && parts.length === 3) return { name: 'v3bounty', id: BigInt(parts[2]) };
    return { name: 'notfound' };
  }
  if (parts[0] === 'post' || parts[0] === 'me' || parts[0] === 'help') return { name: parts[0] };
  return { name: 'notfound' };
}
