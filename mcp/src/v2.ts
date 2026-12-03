// MAD Bounty v2 encoding helpers for the MCP server. Self-contained on purpose: the SDK v2 API is still moving.
import { encodeFunctionData, getAddress, parseAbi, parseUnits, formatUnits, type Address, type Hex } from 'viem';

const PARAMS = '(address verifier, address claimAuthorizer, uint96 reward, uint96 deposit, uint32 workWindow, uint32 reviewWindow, uint64 openUntil, bytes32 specHash, bytes encKey, bytes verifierInit, uint8 asset, address funder, address referrer, uint256 parentId)';

export const V2_CORE_ABI = parseAbi([
  `function post(${PARAMS} p) returns (uint256)`,
  `function postFor(${PARAMS} p, uint256 deadline, bytes sig) returns (uint256)`,
  `function postBatch((bytes32 specHash) ps, ${PARAMS}[] children) returns (uint256)`,
  `function postBatchFor((bytes32 specHash) ps, ${PARAMS}[] children, uint256 deadline, bytes sig) returns (uint256)`,
  'function claim(uint256 id, uint256 authDeadline, bytes authSig)',
  'function submit(uint256 id, bytes32 evidenceHash)',
  'function settle(uint256 id, bool accept, bytes32 noteHash)',
  'function settleWithSig(uint256 id, bool accept, bytes32 noteHash, bytes sig)',
  'function requestRevision(uint256 id, bytes32 noteHash)',
  'function requestRevisionWithSig(uint256 id, bytes32 noteHash, bytes sig)',
  'function reverse(uint256 id, bytes32 noteHash)',
  'function reverseWithSig(uint256 id, bytes32 noteHash, bytes sig)',
  'function getBounty(uint256 id) view returns ((address agent,uint96 reward,address verifier,uint96 deposit,address claimAuthorizer,uint64 openUntil,uint32 workWindow,address worker,uint32 reviewWindow,uint64 deadline,address vault,uint64 submittedAt,uint8 round,uint8 state,uint8 asset,bool extended,address funder,uint64 hardDeadline,bool everSubmitted,uint8 resolvedBy,bool reversed,address referrer,uint96 feePaid,bytes32 evidenceHash,uint64 parentId,uint16 feeBps,bool reopenExtended))',
  'function getParent(uint256 pid) view returns ((address funder,uint8 asset,uint32 count,uint32 paidCount,uint256 totalReward,uint256 paidReward,bytes32 specHash,address referrer,uint256 firstId))',
  'function childrenOf(uint256 pid) view returns (uint256[] ids)',
  'function nextId() view returns (uint256)',
  'function mad() view returns (address)',
  'function fundNonce(address funder) view returns (uint256)',
  `function paramsHash(${PARAMS} p) pure returns (bytes32)`,
  `function batchHash((bytes32 specHash) ps, ${PARAMS}[] children) pure returns (bytes32)`,
  'function feeBpsOf(uint256 id) view returns (uint256)',
  'function owed(uint256 id,address who) view returns (uint256)',
  'function payOnTimeout(uint256 id)',
  'function finalizeReject(uint256 id)',
  'function reclaimAbandoned(uint256 id)',
  'function refundExpired(uint256 id)',
  'function bookFee(uint256 id)',
  'function retryFee(uint256 id)',
  'function retryBurn(uint256 id)',
  'function withdraw(uint256 id)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'event Posted(uint256 indexed id, address indexed agent, address indexed verifier, address vault, address funder, uint8 asset, uint256 reward, uint256 deposit, uint32 workWindow, uint32 reviewWindow, uint64 openUntil, address claimAuthorizer, address referrer, uint256 parentId, bytes32 specHash, bytes encKey)',
  'event ParentPosted(uint256 indexed parentId, address indexed funder, uint8 asset, uint256 count, uint256 totalReward, bytes32 specHash)',
]);

export const V2_ROUTER_ABI = parseAbi(['function claimReferral()']);

export type V2Asset = 'USDC' | 'MAD';
export interface V2Params {
  verifier: Address; claimAuthorizer: Address; reward: bigint; deposit: bigint; workWindow: number; reviewWindow: number;
  openUntil: bigint; specHash: Hex; encKey: Hex; verifierInit: Hex; asset: 0 | 1; funder: Address; referrer: Address; parentId: bigint;
}
export interface V2PostInput {
  verifier: string; reward: string | number; deposit?: string | number; workWindowSeconds: number; reviewWindowSeconds: number;
  openUntilDays?: number; openUntil?: string | number; specHash: Hex; asset?: V2Asset; claimAuthorizer?: string; funder?: string; referrer?: string;
  encKey?: Hex; verifierInit?: Hex;
}
export interface Tx { to: Address; data: Hex; value: bigint }

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const decimals = (asset: number) => (asset === 1 ? 18 : 6);
export const formatAssetAmount = (v: bigint, asset: number) => formatUnits(v, decimals(asset));

function openUntilOf(i: V2PostInput, now: bigint): bigint {
  if (i.openUntil !== undefined) return BigInt(i.openUntil);
  if (i.openUntilDays === undefined) throw new Error('provide openUntilDays or openUntil (unix seconds)');
  return now + BigInt(Math.floor(i.openUntilDays * 86400));
}

export function buildV2Params(i: V2PostInput, now: bigint): V2Params {
  const asset = i.asset === 'MAD' ? 1 : 0;
  if (asset === 1 && i.referrer) throw new Error('referrer is USDC-only: MAD bounties cannot carry a referrer');
  const reward = parseUnits(String(i.reward), decimals(asset));
  const deposit = i.deposit !== undefined ? parseUnits(String(i.deposit), decimals(asset)) : (reward * 1000n + 9999n) / 10000n;
  return {
    verifier: getAddress(i.verifier), claimAuthorizer: i.claimAuthorizer ? getAddress(i.claimAuthorizer) : ZERO,
    reward, deposit, workWindow: i.workWindowSeconds, reviewWindow: i.reviewWindowSeconds,
    openUntil: openUntilOf(i, now), specHash: i.specHash,
    encKey: i.encKey ?? '0x', verifierInit: i.verifierInit ?? '0x', asset,
    funder: i.funder ? getAddress(i.funder) : ZERO, referrer: i.referrer ? getAddress(i.referrer) : ZERO, parentId: 0n,
  };
}

const tokenOf = (usdc: Address, mad: Address, asset: number) => (asset === 1 ? mad : usdc);
const approveTx = (token: Address, spender: Address, amount: bigint): Tx =>
  ({ to: token, data: encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'approve', args: [spender, amount] }), value: 0n });

export function v2PostTransactions(core: Address, usdc: Address, mad: Address, p: V2Params, fs?: { deadline: bigint; signature: Hex }): Tx[] {
  const separate = p.funder !== ZERO;
  if (separate && !fs) throw new Error('a separate funder requires a funder signature (FundPost) and deadline');
  const data = separate
    ? encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'postFor', args: [p, fs!.deadline, fs!.signature] })
    : encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'post', args: [p] });
  return [approveTx(tokenOf(usdc, mad, p.asset), core, p.reward), { to: core, data, value: 0n }];
}

export function v2BatchTransactions(core: Address, usdc: Address, mad: Address, specHash: Hex, children: V2Params[], fs?: { deadline: bigint; signature: Hex }): Tx[] {
  if (children.length === 0) throw new Error('batch needs at least one child');
  if (children.length > 150) throw new Error('batch is limited to 150 children per transaction');
  const asset = children[0]!.asset;
  if (children.some((c) => c.asset !== asset)) throw new Error('all children must use the same asset');
  const total = children.reduce((s, c) => s + c.reward, 0n);
  const separate = children[0]!.funder !== ZERO;
  if (separate && !fs) throw new Error('a separate funder requires a funder signature (FundPost) and deadline');
  const ps = { specHash };
  const data = separate
    ? encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'postBatchFor', args: [ps, children, fs!.deadline, fs!.signature] })
    : encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'postBatch', args: [ps, children] });
  return [approveTx(tokenOf(usdc, mad, asset), core, total), { to: core, data, value: 0n }];
}

export type V2Verdict = 'accept' | 'reject' | 'revise' | 'reverse';
export function v2VerdictTransaction(core: Address, id: bigint, verdict: V2Verdict, noteHash: Hex): Tx {
  const data = verdict === 'revise' ? encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'requestRevision', args: [id, noteHash] })
    : verdict === 'reverse' ? encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'reverse', args: [id, noteHash] })
    : encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'settle', args: [id, verdict === 'accept', noteHash] });
  return { to: core, data, value: 0n };
}
