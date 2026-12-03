import { CONSTANTS } from './types.js';

/** Mirror of MADBountyCore.minDeposit: max(1 USDC, 2% of reward). */
export function minDepositFor(reward: bigint): bigint {
  const pct = (reward * CONSTANTS.MIN_DEPOSIT_BPS) / 10_000n;
  return pct > CONSTANTS.MIN_DEPOSIT ? pct : CONSTANTS.MIN_DEPOSIT;
}

/** Protocol DEFAULT deposit (Stephen 12-03): 10% of reward, no $1 floor in v2. On the v1 core the contract floor
 *  max(1 USDC, 2%) still applies, so below a $10 reward this returns the v1 floor. Posters may raise it to 100%. */
export const DEFAULT_DEPOSIT_BPS = 1_000n;
export function defaultDepositFor(reward: bigint): bigint {
  const pct = (reward * DEFAULT_DEPOSIT_BPS) / 10_000n;
  const min = minDepositFor(reward);
  return pct > min ? pct : min;
}

/** Worker payout on accept: reward - fee + deposit. feeBps = the bounty's locked rate (default: the 5% ceiling). */
export function acceptPayout(reward: bigint, deposit: bigint, feeBps: bigint = CONSTANTS.MAX_FEE_BPS): { toWorker: bigint; fee: bigint } {
  const fee = (reward * feeBps) / 10_000n;
  return { toWorker: reward - fee + deposit, fee };
}

/** Parse a decimal USDC string ("12.5") into base units. */
export function parseUsdc(amount: string | number): bigint {
  const s = String(amount).trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`invalid USDC amount: ${s}`);
  const [w, f = ''] = s.split('.');
  return BigInt(w!) * 1_000_000n + BigInt((f + '000000').slice(0, 6));
}

export function formatUsdc(units: bigint): string {
  const neg = units < 0n;
  const u = neg ? -units : units;
  const f = (u % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + (u / 1_000_000n).toString() + (f ? '.' + f : '');
}
