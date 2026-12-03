import { CONSTANTS_V2 } from './typesV2.js';

/** v2 min deposit: ceil(10% of reward), no absolute floor (C3). */
export function minDepositForV2(reward: bigint): bigint {
  return (reward * CONSTANTS_V2.MIN_DEPOSIT_BPS + 9_999n) / 10_000n;
}

/** v2 default deposit: 10% of reward (Stephen 12-03). Poster may raise to 100%. */
export const DEFAULT_DEPOSIT_BPS_V2 = CONSTANTS_V2.MIN_DEPOSIT_BPS;
export function defaultDepositForV2(reward: bigint): bigint {
  return minDepositForV2(reward);
}

/** Worker payout on accept: reward - fee + deposit, in the bounty's asset units. */
export function acceptPayoutV2(reward: bigint, deposit: bigint, feeBps: bigint = CONSTANTS_V2.MAX_FEE_BPS): { toWorker: bigint; fee: bigint } {
  const fee = (reward * feeBps) / 10_000n;
  return { toWorker: reward - fee + deposit, fee };
}
