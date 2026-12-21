// Wallet-signed writes against MADBountyCoreV2 (direct viem). Same method names as writes.ts so the action panel
// can drive either core; v2 verdict calls carry a noteHash (0 from the app: notes are an SDK/MCP feature).
import {
  encodeFunctionData, erc20Abi, parseAbi, parseEventLogs, recoverTypedDataAddress, isAddressEqual,
  type Account, type Address, type Hex, type TransactionReceipt, type WalletClient,
} from 'viem';
import { CHAINS } from '../config';
import { coreV2Abi, toContractParamsV2, type PostParamsV2 } from './abiV2';
import { friendlyError } from './errors';
import { appendSpec } from './specCalldata';
import { deliveryData } from './delivery';
import { type OnProgress } from './writes';
import { fundPostTypedData } from '../model/postFormV2';
import type { ReaderV2 } from './readsV2';
import type { ChainId } from '../types';

const ZERO32 = `0x${'00'.repeat(32)}` as Hex;
const hashRevealV2Abi = parseAbi(['function reveal(uint256 id, bytes answer)', 'function rejectUnrevealed(uint256 id)']);
const onchainCheckV2Abi = parseAbi(['function resolve(uint256 id)', 'function rejectUnmet(uint256 id)']);
const REJECT_UNMET_GAS = 1_400_000n;

export interface WriteOutcome { hash: Hex; receipt: TransactionReceipt }

export function createWriterV2({ chainId, walletClient, account, reader }: { chainId: ChainId; walletClient: WalletClient; account: Address | Account; reader: ReaderV2 }) {
  const cfg = CHAINS[chainId];
  const dep = reader.deployment;
  const pc = reader.publicClient;
  const from: Address = typeof account === 'string' ? account : account.address;
  const noop: OnProgress = () => {};

  async function run(label: string, tx: { to: Address; data: Hex; gas?: bigint }, onProgress: OnProgress): Promise<WriteOutcome> {
    let hash: Hex | undefined;
    try {
      const id = await walletClient.getChainId().catch(() => undefined);
      if (id !== undefined && id !== chainId) throw new Error(`Your wallet is on the wrong network. Switch to ${cfg.name} and try again.`);
      await pc.call({ account: from, to: tx.to, data: tx.data, gas: tx.gas });   // surfaces reverts before the wallet
      onProgress({ stage: 'wallet', label: `${label}: confirm in your wallet` });
      hash = await walletClient.sendTransaction({ account, chain: cfg.viemChain, to: tx.to, data: tx.data, gas: tx.gas } as never);
      onProgress({ stage: 'submitted', label: `${label}: submitted`, hash });
      const receipt = await pc.waitForTransactionReceipt({ hash, confirmations: 1, timeout: 180_000 });
      if (receipt.status !== 'success') {
        let msg = 'The transaction was reverted by the contract.';
        try { await pc.call({ account: from, to: tx.to, data: tx.data, blockNumber: receipt.blockNumber }); } catch (e) { msg = friendlyError(e); }
        throw new Error(msg);
      }
      onProgress({ stage: 'confirmed', label: `${label}: confirmed`, hash });
      return { hash, receipt };
    } catch (e) {
      const error = friendlyError(e);
      onProgress({ stage: 'failed', label: `${label}: failed`, hash, error });
      throw Object.assign(new Error(error), { cause: e });
    }
  }

  const core = (fn: string, args: readonly unknown[]) => ({ to: dep.core, data: encodeFunctionData({ abi: coreV2Abi, functionName: fn as never, args: args as never }) });
  const after = <T>(id: bigint | undefined, r: T): T => { reader.invalidate(id); return r; };

  async function approveIfNeeded(amount: bigint, asset: 'USDC' | 'MAD', owner: Address, onProgress: OnProgress = noop) {
    const token = await reader.tokenOf(asset);
    const have = await reader.allowance(owner, asset);
    if (have >= amount) return undefined;
    if (owner.toLowerCase() !== from.toLowerCase()) throw new Error(`The funder must first approve ${asset} for the v2 core (allowance is short).`);
    const bal = await reader.balance(owner, asset);
    if (bal < amount) throw new Error(`Not enough ${asset} in your wallet.`);
    return run(`Approve ${asset}`, { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [dep.core, amount] }) }, onProgress);
  }

  function postedId(r: WriteOutcome): bigint {
    const ev = parseEventLogs({ abi: coreV2Abi, logs: r.receipt.logs, eventName: 'Posted' }).find((l) => isAddressEqual(l.address, dep.core));
    if (!ev) throw new Error('Posted, but the bounty id could not be read from the receipt. Refresh the list.');
    return (ev.args as { id: bigint }).id;
  }

  /** post(): the connected wallet funds (funder = 0 or self). Spec bytes appended after the ABI data. */
  async function post(params: PostParamsV2, specJson: string, onProgress: OnProgress = noop) {
    const base = encodeFunctionData({ abi: coreV2Abi, functionName: 'post', args: [toContractParamsV2(params)] });
    const { data, specHash } = appendSpec(base, specJson);
    if (params.specHash.toLowerCase() !== specHash.toLowerCase()) throw new Error('Internal error: specHash does not match the spec bytes.');
    await approveIfNeeded(params.reward, params.asset === 1 ? 'MAD' : 'USDC', from, onProgress);
    const r = await run('Post bounty (v2)', { to: dep.core, data }, onProgress);
    reader.invalidate();
    return { ...r, id: postedId(r), specHash };
  }

  /** The typed data the funder signs (nonce read live). */
  async function fundPostRequest(params: PostParamsV2, deadline: bigint) {
    const nonce = await reader.fundNonce(params.funder);
    return fundPostTypedData({ params, poster: from, nonce, deadline, chainId, core: dep.core });
  }

  /** postFor(): a separate funder signed FundPost. EOA signatures are checked locally before gas is spent. */
  async function postFor(params: PostParamsV2, specJson: string, deadline: bigint, sig: Hex, onProgress: OnProgress = noop) {
    const td = await fundPostRequest(params, deadline);
    const funderCode = await pc.getCode({ address: params.funder }).catch(() => undefined);
    if (!funderCode || funderCode === '0x') {
      const signer = await recoverTypedDataAddress({ ...td, signature: sig } as never).catch(() => undefined);
      if (!signer || !isAddressEqual(signer, params.funder)) throw new Error('That signature was not made by the funder for these exact bounty terms.');
    }
    await approveIfNeeded(params.reward, params.asset === 1 ? 'MAD' : 'USDC', params.funder, onProgress);
    const base = encodeFunctionData({ abi: coreV2Abi, functionName: 'postFor', args: [toContractParamsV2(params), deadline, sig] });
    const { data, specHash } = appendSpec(base, specJson);
    if (params.specHash.toLowerCase() !== specHash.toLowerCase()) throw new Error('Internal error: specHash does not match the spec bytes.');
    const r = await run('Post bounty for funder (v2)', { to: dep.core, data }, onProgress);
    reader.invalidate();
    return { ...r, id: postedId(r), specHash };
  }

  async function claim(id: bigint, onProgress: OnProgress = noop, auth?: { deadline: bigint; sig: Hex }) {
    const view = await reader.getBountyView(id);
    await approveIfNeeded(view.bounty.deposit, view.v2!.asset, from, onProgress);
    return after(id, await run('Claim bounty', core('claim', [id, auth?.deadline ?? 0n, auth?.sig ?? '0x']), onProgress));
  }
  const simple = (fn: string, label: string) => async (id: bigint, onProgress: OnProgress = noop) => after(id, await run(label, core(fn, [id]), onProgress));
  const adapter = (to: Address, abi: typeof hashRevealV2Abi | typeof onchainCheckV2Abi, fn: string, args: readonly unknown[], label: string, gas?: bigint) =>
    async (id: bigint, onProgress: OnProgress) => after(id, await run(label, { to, data: encodeFunctionData({ abi, functionName: fn as never, args: args as never }), gas }, onProgress));

  return {
    version: 2 as const,
    post, postFor, fundPostRequest,
    claim,
    submit: async (id: bigint, evidence: string, onProgress: OnProgress = noop) => after(id, await run('Submit work', { to: dep.core, data: deliveryData(id, evidence) }, onProgress)),
    settle: async (id: bigint, accept: boolean, onProgress: OnProgress = noop) => after(id, await run(accept ? 'Accept work' : 'Reject work', core('settle', [id, accept, ZERO32]), onProgress)),
    reverse: async (id: bigint, onProgress: OnProgress = noop) => after(id, await run('Reverse rejection', core('reverse', [id, ZERO32]), onProgress)),
    extendReview: simple('extendReview', 'Extend review'),
    cancel: simple('cancel', 'Cancel bounty'),
    payOnTimeout: simple('payOnTimeout', 'Pay worker (review timed out)'),
    finalizeReject: simple('finalizeReject', 'Finalize rejection'),
    reclaimAbandoned: simple('reclaimAbandoned', 'Reclaim abandoned bounty'),
    refundExpired: simple('refundExpired', 'Refund expired bounty'),
    withdraw: simple('withdraw', 'Withdraw owed funds'),
    hashRevealReveal: (id: bigint, answerHex: Hex, onProgress: OnProgress = noop) => adapter(dep.adapters.hashReveal, hashRevealV2Abi, 'reveal', [id, answerHex], 'Reveal answer')(id, onProgress),
    onchainCheckResolve: (id: bigint, onProgress: OnProgress = noop) => adapter(dep.adapters.onchainCheck, onchainCheckV2Abi, 'resolve', [id], 'Resolve on-chain check')(id, onProgress),
    onchainCheckRejectUnmet: (id: bigint, onProgress: OnProgress = noop) => adapter(dep.adapters.onchainCheck, onchainCheckV2Abi, 'rejectUnmet', [id], 'Reject (check unmet)', REJECT_UNMET_GAS)(id, onProgress),
  };
}

export type WriterV2 = ReturnType<typeof createWriterV2>;
