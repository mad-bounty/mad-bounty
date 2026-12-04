import {
  encodeFunctionData, getAddress, isAddressEqual, parseEventLogs,
  type Account, type Address, type Chain, type Hex, type PublicClient, type TransactionReceipt,
  type Transport, type WalletClient,
} from 'viem';
import { erc20Abi, madBountyCoreAbi } from './abi.js';
import { buildTxs, toContractParams } from './encode.js';
import {
  appendEvidence, appendSpec, hashSpecExact, readEvidenceStatus, readSpecStatus, specTextOf, type ReadResult,
} from './specCalldata.js';
import {
  REJECT_MODE_NAMES, STATE_NAMES, TERMINAL_STATES, ZERO_ADDRESS,
  type Bounty, type EvidenceReadback, type PostParams, type PostedInfo, type SpecReadback, type StateName, type TimeoutSet,
} from './types.js';
import { checkBountyForWorker, type SafetyOptions, type SafetyReport } from './safety.js';

export interface MADBountyClientConfig {
  publicClient: PublicClient<Transport, Chain | undefined>;
  walletClient?: WalletClient<Transport, Chain | undefined, Account | undefined>;
  core: Address;
  usdc: Address;
}

export interface WriteResult {
  hash: Hex;
  receipt: TransactionReceipt;
}

export const EIP712_TYPES = {
  Verdict: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'accept', type: 'bool' },
  ],
  Reverse: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'evidenceHash', type: 'bytes32' },
  ],
  Claim: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

type CoreWriteFn =
  | 'post' | 'claim' | 'submit' | 'settle' | 'settleWithSig' | 'reverse' | 'reverseWithSig' | 'payOnTimeout'
  | 'finalizeReject' | 'reclaimAbandoned' | 'refundExpired' | 'cancel' | 'extendReview' | 'withdraw';

export function decodeBounty(id: bigint, r: readonly unknown[], feeBps: bigint): Bounty {
  const [agent, verifier, claimAuthorizer, worker, vault, reward, deposit, workWindow, reviewWindow, openUntil,
    deadline, extended, rejectMode, state, evidenceHash] = r as [Address, Address, Address, Address, Address,
    bigint, bigint, number, number, bigint, bigint, boolean, number, number, Hex];
  return {
    id, coreVersion: 'v1', agent, verifier, claimAuthorizer, worker, vault, reward, deposit, workWindow, reviewWindow, openUntil,
    deadline, extended,
    rejectMode: REJECT_MODE_NAMES[rejectMode] ?? 'Burn',
    state: STATE_NAMES[state] ?? 'None',
    stateCode: state,
    evidenceHash,
    feeBps,
  };
}

export function createClient(cfg: MADBountyClientConfig) {
  const { publicClient, walletClient } = cfg;
  const core = getAddress(cfg.core);
  const usdc = getAddress(cfg.usdc);
  const txs = buildTxs(core, usdc);

  function requireWallet() {
    if (!walletClient) throw new Error('walletClient required for this action');
    const account = walletClient.account;
    if (!account) throw new Error('walletClient has no account');
    return { wallet: walletClient, account };
  }

  async function write(functionName: CoreWriteFn, args: readonly unknown[], tail?: (data: Hex) => Hex): Promise<WriteResult> {
    const { wallet, account } = requireWallet();
    if (tail) {
      // A trailing calldata payload (spec/evidence bytes) cannot ride on writeContract's typed request, so
      // encode the call ourselves and pre-flight it: the ABI decoder ignores bytes past the declared args.
      const data = tail(encodeFunctionData({ abi: madBountyCoreAbi, functionName: functionName as never, args: args as never }));
      await publicClient.call({ to: core, data, account }); // reverts here with the contract's error, before any gas
      const hash = await wallet.sendTransaction({ to: core, data, account, chain: wallet.chain ?? null } as never);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
      return { hash, receipt };
    }
    const { request } = await publicClient.simulateContract({
      address: core, abi: madBountyCoreAbi, functionName: functionName as never, args: args as never, account,
    });
    const hash = await wallet.writeContract({ ...(request as object), chain: wallet.chain ?? null, account } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
    return { hash, receipt };
  }

  async function domain() {
    const chainId = await publicClient.getChainId();
    return { name: 'MADBounty', version: '1', chainId, verifyingContract: core } as const;
  }

  async function getBounty(id: bigint | number): Promise<Bounty> {
    const bid = BigInt(id);
    const [r, feeBps] = await Promise.all([
      publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'bounties', args: [bid] }),
      publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'feeBpsOf', args: [bid] }),
    ]);
    return decodeBounty(bid, r as readonly unknown[], feeBps as bigint);
  }

  async function nextId(): Promise<bigint> {
    return publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'nextId' });
  }

  async function allIds(): Promise<bigint[]> {
    const n = await nextId();
    const ids: bigint[] = [];
    for (let i = 1n; i < n; i++) ids.push(i);
    return ids;
  }

  async function getBounties(ids: bigint[]): Promise<Bounty[]> {
    const out: Bounty[] = [];
    const B = 25;
    for (let i = 0; i < ids.length; i += B) out.push(...(await Promise.all(ids.slice(i, i + B).map(getBounty))));
    return out;
  }

  async function getPostedLogs(opts: { fromBlock?: bigint; toBlock?: bigint; blockChunk?: bigint } = {}): Promise<PostedInfo[]> {
    const toBlock = opts.toBlock ?? (await publicClient.getBlockNumber({ cacheTime: 0 }));
    const fromBlock = opts.fromBlock ?? 0n;
    // Public RPCs cap eth_getLogs ranges (Base Sepolia public RPC: 200 blocks, others 1k-10k). Start with the
    // requested chunk (or the whole range) and halve on a range-limit error, so any provider works unconfigured.
    let chunk = opts.blockChunk && opts.blockChunk > 0n ? opts.blockChunk : toBlock - fromBlock + 1n;
    const out: PostedInfo[] = [];
    let s = fromBlock;
    while (s <= toBlock) {
      const e = s + chunk - 1n > toBlock ? toBlock : s + chunk - 1n;
      let logs;
      try {
        logs = await publicClient.getContractEvents({
          address: core, abi: madBountyCoreAbi, eventName: 'Posted', fromBlock: s, toBlock: e,
        });
      } catch (err) {
        const m = String((err as Error)?.message ?? err);
        if (chunk > 1n && /range|limit|413|too many|exceed/i.test(m)) {
          const hinted = /limited to a (\d+) range/i.exec(m) ?? /maximum block range:?\s*(\d+)/i.exec(m);
          chunk = hinted ? BigInt(hinted[1]!) : chunk / 2n;
          continue;
        }
        throw err;
      }
      for (const l of logs) {
        const x = l.args as Record<string, unknown>;
        out.push({
          id: x.id as bigint, agent: x.agent as Address, verifier: x.verifier as Address, vault: x.vault as Address,
          reward: x.reward as bigint, deposit: x.deposit as bigint, workWindow: Number(x.workWindow),
          reviewWindow: Number(x.reviewWindow), openUntil: x.openUntil as bigint,
          rejectMode: REJECT_MODE_NAMES[Number(x.rejectMode)] ?? 'Burn', claimAuthorizer: x.claimAuthorizer as Address,
          specHash: x.specHash as Hex, encKey: x.encKey as Hex,
          blockNumber: l.blockNumber as bigint, transactionHash: l.transactionHash as Hex,
        });
      }
      s = e + 1n;
    }
    return out;
  }

  /**
   * Bounties from Posted logs whose current on-chain state is in `states` (default: claimable = Open and not
   * past openUntil). Each result carries the Posted info (specHash, encKey) plus live state.
   */
  async function listOpenBounties(opts: { fromBlock?: bigint; toBlock?: bigint; blockChunk?: bigint;
    states?: StateName[]; includeExpired?: boolean } = {}) {
    const posted = await getPostedLogs(opts);
    const live = await getBounties(posted.map((p) => p.id));
    const now = (await publicClient.getBlock()).timestamp;
    const states = opts.states ?? ['Open'];
    return posted
      .map((p, i) => ({ ...p, bounty: live[i]! }))
      .filter(({ bounty }) => states.includes(bounty.state))
      .filter(({ bounty }) => opts.includeExpired || bounty.state !== 'Open' || bounty.openUntil >= now)
      .map(({ bounty, ...p }) => ({ ...p, ...bounty, specHash: p.specHash, encKey: p.encKey }));
  }

  /** Ids whose permissionless timeout action would succeed now (based on the latest block timestamp). */
  async function findTimeouts(opts: { ids?: bigint[]; now?: bigint } = {}): Promise<TimeoutSet> {
    const ids = opts.ids ?? (await allIds());
    const bs = await getBounties(ids);
    const now = opts.now ?? (await publicClient.getBlock()).timestamp;
    const r: TimeoutSet = { payOnTimeout: [], finalizeReject: [], reclaimAbandoned: [], refundExpired: [] };
    for (const b of bs) {
      if (b.state === 'Submitted' && now > b.deadline) r.payOnTimeout.push(b.id);
      else if (b.state === 'Rejected' && now > b.deadline) r.finalizeReject.push(b.id);
      else if (b.state === 'Claimed' && now > b.deadline) r.reclaimAbandoned.push(b.id);
      else if (b.state === 'Open' && now > b.openUntil) r.refundExpired.push(b.id);
    }
    return r;
  }

  /** Execute every action findTimeouts reports. Failures are collected, not thrown. */
  async function keeperSweep(opts: { ids?: bigint[] } = {}) {
    const t = await findTimeouts(opts);
    const done: { action: keyof TimeoutSet; id: bigint; hash?: Hex; error?: string }[] = [];
    for (const action of Object.keys(t) as (keyof TimeoutSet)[]) {
      for (const id of t[action]) {
        try {
          const { hash } = await write(action, [id]);
          done.push({ action, id, hash });
        } catch (e) {
          done.push({ action, id, error: (e as Error).message.split('\n')[0] });
        }
      }
    }
    return { found: t, results: done };
  }

  async function usdcBalance(who: Address) {
    return publicClient.readContract({ address: usdc, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
  }

  async function allowance(owner: Address) {
    return publicClient.readContract({ address: usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, core] });
  }

  /** Approve the core for `amount` USDC if current allowance is lower. Returns null when no tx was needed. */
  async function approveIfNeeded(amount: bigint): Promise<WriteResult | null> {
    const { wallet, account } = requireWallet();
    if ((await allowance(account.address)) >= amount) return null;
    const hash = await wallet.writeContract({
      address: usdc, abi: erc20Abi, functionName: 'approve', args: [core, amount], account, chain: wallet.chain ?? null,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`approve reverted: ${hash}`);
    return { hash, receipt };
  }

  async function signVerdict(id: bigint, accept: boolean, ctx?: { worker: Address; evidenceHash: Hex }): Promise<Hex> {
    const { wallet, account } = requireWallet();
    const c = ctx ?? (await getBounty(id));
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES, primaryType: 'Verdict',
      message: { id, worker: c.worker, evidenceHash: c.evidenceHash, accept },
    });
  }

  async function signReverse(id: bigint, ctx?: { worker: Address; evidenceHash: Hex }): Promise<Hex> {
    const { wallet, account } = requireWallet();
    const c = ctx ?? (await getBounty(id));
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES, primaryType: 'Reverse',
      message: { id, worker: c.worker, evidenceHash: c.evidenceHash },
    });
  }

  /** Signed by the bounty's claimAuthorizer to let `worker` claim before `deadline` (unix seconds). */
  async function signClaim(id: bigint, worker: Address, deadline: bigint): Promise<Hex> {
    const { wallet, account } = requireWallet();
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES, primaryType: 'Claim', message: { id, worker, deadline },
    });
  }

  /**
   * Submitted transaction hashes for `id`, newest last. Chunked like getPostedLogs: public RPCs cap
   * eth_getLogs ranges and reject an open-ended query (no toBlock) outright.
   */
  async function getSubmittedTxs(id: bigint, opts: { fromBlock?: bigint; toBlock?: bigint } = {}): Promise<Hex[]> {
    const toBlock = opts.toBlock ?? (await publicClient.getBlockNumber({ cacheTime: 0 }));
    const fromBlock = opts.fromBlock ?? 0n;
    let chunk = toBlock - fromBlock + 1n;
    const out: Hex[] = [];
    let s = fromBlock;
    while (s <= toBlock) {
      const e = s + chunk - 1n > toBlock ? toBlock : s + chunk - 1n;
      let logs;
      try {
        logs = await publicClient.getContractEvents({
          address: core, abi: madBountyCoreAbi, eventName: 'Submitted', args: { id }, fromBlock: s, toBlock: e,
        });
      } catch (err) {
        const m = String((err as Error)?.message ?? err);
        if (chunk > 1n && /range|limit|413|too many|exceed/i.test(m)) {
          const hinted = /limited to a (\d+) range/i.exec(m) ?? /maximum block range:?\s*(\d+)/i.exec(m);
          chunk = hinted ? BigInt(hinted[1]!) : chunk / 2n;
          continue;
        }
        throw err;
      }
      for (const l of logs) out.push(l.transactionHash as Hex);
      s = e + 1n;
    }
    return out;
  }

  /** The tx input of the last Posted/Submitted log for bounty `id` (used to read published bytes). */
  async function txInputFor(id: bigint, eventName: 'Posted' | 'Submitted', fromBlock?: bigint): Promise<Hex | null> {
    const hash = eventName === 'Posted'
      ? (await getPostedLogs({ fromBlock })).filter((p) => p.id === id).at(-1)?.transactionHash
      : (await getSubmittedTxs(id, { fromBlock })).at(-1);
    if (!hash) return null;
    return (await publicClient.getTransaction({ hash })).input as Hex;
  }

  /** The specHash the core stored for `id`, from its Posted event (the bounties() struct does not carry it). */
  async function postedInfo(id: bigint, fromBlock?: bigint): Promise<PostedInfo | undefined> {
    return (await getPostedLogs({ fromBlock })).filter((p) => p.id === id).at(-1);
  }

  function withSpecHash(p: PostParams, specText?: string): PostParams {
    if (specText === undefined) return p;
    // The on-chain hash is keccak256 of the EXACT bytes appended, so publish and hash the same string.
    const exact = hashSpecExact(specText);
    if (p.specHash && p.specHash.toLowerCase() !== exact.toLowerCase()) {
      throw new Error(
        `specHash ${p.specHash} is not keccak256(exact spec bytes) (${exact}). A spec published in calldata must be ` +
        'hashed with hashSpecExact (or hashSpec(spec, "exact")), not canonicalised JSON — otherwise every reader rejects it. ' +
        'Omit specHash to let the SDK set it from specText.',
      );
    }
    return { ...p, specHash: exact };
  }

  /** Published spec for a bounty: the bytes after MADBSPEC1 in its post() calldata, checked against specHash. */
  async function getSpec(
    id: bigint, opts: { fromBlock?: bigint; inputOverride?: Hex; transactionHash?: Hex; specHash?: Hex } = {},
  ): Promise<SpecReadback> {
    const posted = opts.specHash && opts.transactionHash
      ? { specHash: opts.specHash, transactionHash: opts.transactionHash }
      : await postedInfo(id, opts.fromBlock);
    const specHash = posted?.specHash;
    if (!specHash) {
      return {
        id, specHash: '0x', status: 'absent', specText: null, bytes: 0, markers: 0, matchesOnchain: false,
        reason: `no Posted event for bounty ${id} in the scanned range (pass fromBlock, or use the core deploy block)`,
      };
    }
    const input = opts.inputOverride ?? (
      opts.transactionHash
        ? (await publicClient.getTransaction({ hash: opts.transactionHash })).input as Hex
        : await txInputFor(id, 'Posted', opts.fromBlock)
    );
    const r: ReadResult = input
      ? readSpecStatus(input, specHash)
      : { status: 'absent', text: null, bytes: 0, markers: 0, reason: 'the Posted transaction body is unavailable from this RPC' };
    return {
      id, specHash, status: r.status, specText: r.text, bytes: r.bytes, markers: r.markers,
      reason: r.reason, matchesOnchain: r.status === 'verified', transactionHash: posted?.transactionHash,
    };
  }

  /** Published evidence manifest for a bounty: bytes after MADBEVID1 in its submit() calldata. */
  async function getEvidence(id: bigint, opts: { fromBlock?: bigint; inputOverride?: Hex } = {}): Promise<EvidenceReadback> {
    const b = await getBounty(id);
    const input = opts.inputOverride ?? (await txInputFor(id, 'Submitted', opts.fromBlock));
    const r: ReadResult = input
      ? readEvidenceStatus(input, b.evidenceHash)
      : { status: 'absent', text: null, bytes: 0, markers: 0, reason: 'no submit transaction found for this bounty' };
    return {
      id, evidenceHash: b.evidenceHash, status: r.status, manifest: r.text, bytes: r.bytes, markers: r.markers,
      reason: r.reason, matchesOnchain: r.status === 'verified',
    };
  }

  return {
    core, usdc, txs, domain,
    publicClient: publicClient as MADBountyClientConfig['publicClient'],
    walletClient: walletClient as MADBountyClientConfig['walletClient'],
    // reads
    getBounty, getBounties, nextId, getPostedLogs, listOpenBounties, findTimeouts, usdcBalance, allowance,
    getSpec, getEvidence,
    minDeposit: (reward: bigint) =>
      publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'minDeposit', args: [reward] }),
    owed: (id: bigint, who: Address) =>
      publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'owed', args: [id, who] }),
    manual: async () => {
      const [uri, hash] = await Promise.all([
        publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'manualURI' }),
        publicClient.readContract({ address: core, abi: madBountyCoreAbi, functionName: 'manualHash' }),
      ]);
      return { uri, hash };
    },
    // signatures
    signVerdict, signReverse, signClaim,
    // writes
    approveIfNeeded,
    /**
     * Approves reward if needed, then posts. Pass specText to publish the spec in calldata (the recommended
     * path: without it the task text is unrecoverable from the chain); specHash is then hashSpecExact(specText)
     * unless you supplied a matching one.
     */
    async post(p: PostParams, opts: { specText?: string } = {}) {
      const text = opts.specText;
      const params = withSpecHash(p, text);
      await approveIfNeeded(params.reward);
      const res = await write('post', [toContractParams(params)], text !== undefined ? (d: Hex) => appendSpec(d, text) : undefined);
      const ev = parseEventLogs({ abi: madBountyCoreAbi, eventName: 'Posted', logs: res.receipt.logs })[0];
      if (!ev) throw new Error('Posted event missing');
      return { ...res, id: ev.args.id } as WriteResult & { id: bigint };
    },
    /** Approves the deposit if needed, then claims. Pass authDeadline/authSig when claimAuthorizer is set. */
    async claim(id: bigint, auth?: { deadline: bigint; sig: Hex }): Promise<WriteResult> {
      const b = await getBounty(id);
      await approveIfNeeded(b.deposit);
      return write('claim', [id, auth?.deadline ?? 0n, auth?.sig ?? '0x']);
    },
    /** Submit evidence. Pass manifest to publish it in calldata (hash must be keccak256(exact manifest bytes)). */
    submit: (id: bigint, evidenceHash: Hex, opts: { manifest?: string } = {}) => {
      const m = opts.manifest;
      return write('submit', [id, evidenceHash], m !== undefined ? (d: Hex) => appendEvidence(d, m) : undefined);
    },
    settle: (id: bigint, accept: boolean) => write('settle', [id, accept]),
    settleWithSig: (id: bigint, accept: boolean, sig: Hex) => write('settleWithSig', [id, accept, sig]),
    reverse: (id: bigint) => write('reverse', [id]),
    reverseWithSig: (id: bigint, sig: Hex) => write('reverseWithSig', [id, sig]),
    payOnTimeout: (id: bigint) => write('payOnTimeout', [id]),
    finalizeReject: (id: bigint) => write('finalizeReject', [id]),
    reclaimAbandoned: (id: bigint) => write('reclaimAbandoned', [id]),
    refundExpired: (id: bigint) => write('refundExpired', [id]),
    cancel: (id: bigint) => write('cancel', [id]),
    extendReview: (id: bigint) => write('extendReview', [id]),
    withdraw: (id: bigint) => write('withdraw', [id]),
    keeperSweep,
    safety: {
      checkBountyForWorker: (id: bigint, opts: SafetyOptions = {}): Promise<SafetyReport> =>
        checkBountyForWorker({ getBounty, publicClient }, id, opts),
    },
  };
}

export type MADBountyClient = ReturnType<typeof createClient>;
export { isAddressEqual, TERMINAL_STATES, ZERO_ADDRESS };
