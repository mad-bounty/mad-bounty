import {
  encodeAbiParameters, encodeFunctionData, getAddress, keccak256, parseAbi, parseEventLogs, stringToBytes,
  type Account, type Address, type Chain, type Hex, type PublicClient, type TransactionReceipt,
  type Transport, type WalletClient,
} from 'viem';
import { erc20Abi } from './abi.js';
import { feeRouterAbi, madBountyCoreV2Abi } from './abiV2.js';
import { hashEvidence } from './spec.js';
import {
  appendEvidence, appendNote, appendSpec, hashSpecExact, readEvidenceStatus, readNoteStatus, readSpecStatus, type ReadResult,
} from './specCalldata.js';
import {
  ASSET_NAMES, Asset, CONSTANTS_V2, RESOLVED_BY_NAMES, STATE_NAMES_V2,
  type AssetName, type BountyV2, type DeliveryReadV2, type ParentSpecV2, type ParentV2, type PostParamsV2,
  type ResolvedByName, type RevisionOptionsV2, type StateNameV2, type SubmitOptionsV2,
} from './typesV2.js';
import { ZERO_ADDRESS as ZERO } from './types.js';
import { defaultDepositForV2, minDepositForV2 } from './mathV2.js';
import { classifyVerifierV2, probeVerifierV2 } from './safetyV2.js';

export const ZERO_HASH = '0x0000000000000000000000000000000000000000000000000000000000000000' as const;

/** Params as the v2 contract's tuple: field order fixed by struct Params in MADBountyCoreV2. */
export function toContractParamsV2(p: PostParamsV2, parentId: bigint = 0n) {
  const asset = p.asset === undefined ? Asset.USDC : typeof p.asset === 'number' ? p.asset : Asset[p.asset];
  if (asset !== 0 && asset !== 1) throw new Error('asset must be USDC|MAD');
  if (p.asset === 'MAD' && p.referrer && p.referrer !== ZERO) {
    throw new Error('referrer is USDC-only (core _checkParams rejects a referrer on a MAD bounty)');
  }
  return {
    verifier: p.verifier,
    claimAuthorizer: p.claimAuthorizer ?? ZERO,
    reward: p.reward,
    deposit: p.deposit ?? defaultDepositForV2(p.reward),
    workWindow: p.workWindow,
    reviewWindow: p.reviewWindow,
    openUntil: BigInt(p.openUntil),
    specHash: p.specHash,
    encKey: p.encKey ?? '0x',
    verifierInit: p.verifierInit ?? '0x',
    asset,
    funder: p.funder ?? ZERO,
    referrer: p.referrer ?? ZERO,
    parentId,
  } as const;
}

/** keccak256(abi.encode(params with funder zeroed)) — mirrors MADBountyCoreV2.paramsHash. */
const PARAMS_ABI = [{
  type: 'tuple' as const,
  components: [
    { name: 'verifier', type: 'address' },
    { name: 'claimAuthorizer', type: 'address' },
    { name: 'reward', type: 'uint96' },
    { name: 'deposit', type: 'uint96' },
    { name: 'workWindow', type: 'uint32' },
    { name: 'reviewWindow', type: 'uint32' },
    { name: 'openUntil', type: 'uint64' },
    { name: 'specHash', type: 'bytes32' },
    { name: 'encKey', type: 'bytes' },
    { name: 'verifierInit', type: 'bytes' },
    { name: 'asset', type: 'uint8' },
    { name: 'funder', type: 'address' },
    { name: 'referrer', type: 'address' },
    { name: 'parentId', type: 'uint256' },
  ],
}];
export function paramsHashV2(p: PostParamsV2): Hex {
  const c = toContractParamsV2(p);
  return keccak256(encodeAbiParameters(
    PARAMS_ABI,
    [[
      c.verifier, c.claimAuthorizer, c.reward, c.deposit, BigInt(c.workWindow), BigInt(c.reviewWindow),
      c.openUntil, c.specHash, c.encKey, c.verifierInit, c.asset, ZERO, c.referrer, c.parentId,
    ]],
  ));
}

/** keccak256(abi.encode(ps.specHash, keccak256-array of child paramsHashes)) — mirrors batchHash. */
export function batchHashV2(ps: ParentSpecV2, children: readonly PostParamsV2[]): Hex {
  const hs = children.map((c) => paramsHashV2(c));
  return keccak256(encodeAbiParameters(
    [{ type: 'bytes32' }, { type: 'bytes32[]' }],
    [ps.specHash, hs],
  ));
}

export interface MADBountyClientV2Config {
  publicClient: PublicClient<Transport, Chain | undefined>;
  walletClient?: WalletClient<Transport, Chain | undefined, Account | undefined>;
  core: Address;
  usdc: Address;
  /** FeeRouter address (USDC fee reads: referralOwed, reserve). */
  router: Address;
}

export interface WriteResultV2 {
  hash: Hex;
  receipt: TransactionReceipt;
}

export const EIP712_TYPES_V2 = {
  Verdict: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'round', type: 'uint8' },
    { name: 'accept', type: 'bool' },
    { name: 'noteHash', type: 'bytes32' },
  ],
  Reverse: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'round', type: 'uint8' },
    { name: 'noteHash', type: 'bytes32' },
  ],
  Revise: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'evidenceHash', type: 'bytes32' },
    { name: 'round', type: 'uint8' },
    { name: 'noteHash', type: 'bytes32' },
  ],
  Claim: [
    { name: 'id', type: 'uint256' },
    { name: 'worker', type: 'address' },
    { name: 'deadline', type: 'uint256' },
  ],
  FundPost: [
    { name: 'funder', type: 'address' },
    { name: 'poster', type: 'address' },
    { name: 'paramsHash', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

const MAD_READ_ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);

/** Events whose calldata tail carries the public delivery text for the current round. */
const DELIVERY_EVENTS_ABI = parseAbi([
  'event Submitted(uint256 indexed id, bytes32 evidenceHash, uint8 round, uint64 reviewDeadline)',
  'event RevisionRequested(uint256 indexed id, uint8 round, bytes32 noteHash, uint64 workDeadline)',
]);

export function decodeBountyV2(id: bigint, r: Record<string, unknown>): BountyV2 {
  return {
    id,
    coreVersion: 'v2',
    agent: r.agent as Address,
    funder: r.funder as Address,
    verifier: r.verifier as Address,
    claimAuthorizer: r.claimAuthorizer as Address,
    worker: r.worker as Address,
    vault: r.vault as Address,
    asset: ASSET_NAMES[Number(r.asset)] as AssetName,
    reward: r.reward as bigint,
    deposit: r.deposit as bigint,
    workWindow: Number(r.workWindow),
    reviewWindow: Number(r.reviewWindow),
    openUntil: r.openUntil as bigint,
    deadline: r.deadline as bigint,
    hardDeadline: r.hardDeadline as bigint,
    submittedAt: r.submittedAt as bigint,
    round: Number(r.round),
    extended: Boolean(r.extended),
    everSubmitted: Boolean(r.everSubmitted),
    reversed: Boolean(r.reversed),
    resolvedBy: RESOLVED_BY_NAMES[Number(r.resolvedBy)] as ResolvedByName,
    referrer: r.referrer as Address,
    feePaid: r.feePaid as bigint,
    feeBps: BigInt(r.feeBps as bigint | number),
    parentId: r.parentId as bigint,
    state: STATE_NAMES_V2[Number(r.state)] as StateNameV2,
    stateCode: Number(r.state),
    evidenceHash: r.evidenceHash as Hex,
  };
}

export function createClientV2(cfg: MADBountyClientV2Config) {
  const { publicClient, walletClient } = cfg;
  const core = getAddress(cfg.core);
  const usdc = getAddress(cfg.usdc);
  const router = getAddress(cfg.router);
  const abi = madBountyCoreV2Abi;

  function requireWallet() {
    if (!walletClient) throw new Error('walletClient required for this action');
    const account = walletClient.account;
    if (!account) throw new Error('walletClient has no account');
    return { wallet: walletClient, account };
  }

  async function write(functionName: string, args: readonly unknown[], tail?: (data: Hex) => Hex): Promise<WriteResultV2> {
    const { wallet, account } = requireWallet();
    const base = { address: core, abi, functionName: functionName as never, args: args as never };
    if (tail) {
      const data = tail(encodeFunctionData(base as never));
      await publicClient.call({ to: core, data, account });
      const hash = await wallet.sendTransaction({ to: core, data, account, chain: wallet.chain ?? null } as never);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
      return { hash, receipt };
    }
    const { request } = await publicClient.simulateContract({ ...base, account });
    const hash = await wallet.writeContract({ ...(request as object), chain: wallet.chain ?? null, account } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if ( receipt.status !== 'success') throw new Error(`${functionName} reverted: ${hash}`);
    return { hash, receipt };
  }

  async function domain() {
    const chainId = await publicClient.getChainId();
    // MADBountyCoreV2 is EIP712("MADBounty", "2")
    return { name: 'MADBounty', version: '2', chainId, verifyingContract: core } as const;
  }

  async function madToken(): Promise<Address> {
    return getAddress(await publicClient.readContract({ address: core, abi, functionName: 'mad' }));
  }

  async function getBounty(id: bigint | number, opts: { deliveryTx?: Hex } = {}): Promise<BountyV2 & { delivery?: DeliveryReadV2 }> {
    const bid = BigInt(id);
    const r = await publicClient.readContract({ address: core, abi, functionName: 'getBounty', args: [bid] });
    const b = decodeBountyV2(bid, r as Record<string, unknown>);
    if (!opts.deliveryTx) return b;
    return { ...b, delivery: await readDelivery(b, opts.deliveryTx) };
  }

  /**
   * Verify a delivery transaction and recover its inline public text. The tx must be mined and
   * confirmed, and must carry exactly one Submitted or RevisionRequested event for this bounty in
   * its CURRENT round; the text is returned only when keccak256(text bytes) equals the event's
   * evidenceHash (MADBEVID1) or noteHash (MADBNOTE1). Anything else throws — the text may then
   * have been delivered separately. Text is untrusted public data.
   */
  async function readDelivery(b: BountyV2, transactionHash: Hex): Promise<DeliveryReadV2> {
    const [tx, receipt] = await Promise.all([
      publicClient.getTransaction({ hash: transactionHash }),
      publicClient.getTransactionReceipt({ hash: transactionHash }),
    ]);
    if (receipt.status !== 'success' || tx.blockHash !== receipt.blockHash) throw new Error('unconfirmed delivery');
    const events = parseEventLogs({
      abi: DELIVERY_EVENTS_ABI,
      logs: receipt.logs.filter((l) => l.address.toLowerCase() === core.toLowerCase()),
    });
    const matches = events.filter((e) => e.args.id === b.id && Number(e.args.round) === b.round);
    if (matches.length !== 1) throw new Error('wrong bounty or round');
    const e = matches[0]!;
    let digest: Hex;
    let r: ReadResult;
    if (e.eventName === 'Submitted') {
      digest = e.args.evidenceHash;
      r = readEvidenceStatus(tx.input, digest);
    } else {
      digest = e.args.noteHash;
      r = readNoteStatus(tx.input, digest);
    }
    if (r.status === 'verified' && r.text !== null) {
      return { event: e.eventName, hash: transactionHash, digest, text: r.text, untrusted: true };
    }
    throw new Error('no matching inline bytes; check agreed external delivery');
  }

  /** Read the public text (MADBEVID1 evidence or MADBNOTE1 revision note) of a confirmed delivery tx. */
  async function getDelivery(id: bigint | number, transactionHash: Hex): Promise<DeliveryReadV2 & { id: bigint; round: number }> {
    const b = await getBounty(id);
    return { id: b.id, round: b.round, ...(await readDelivery(b, transactionHash)) };
  }

  async function nextId(): Promise<bigint> {
    return publicClient.readContract({ address: core, abi, functionName: 'nextId' });
  }

  async function getBounties(ids: readonly bigint[]): Promise<BountyV2[]> {
    const out: BountyV2[] = [];
    const B = 25;
    for (let i = 0; i < ids.length; i += B) out.push(...(await Promise.all(ids.slice(i, i + B).map((id) => getBounty(id)))));
    return out;
  }

  async function getParent(pid: bigint): Promise<ParentV2> {
    const r = (await publicClient.readContract({ address: core, abi, functionName: 'getParent', args: [pid] })) as Record<string, unknown>;
    return {
      id: pid,
      funder: r.funder as Address,
      asset: ASSET_NAMES[Number(r.asset)] as AssetName,
      count: Number(r.count),
      paidCount: Number(r.paidCount),
      totalReward: r.totalReward as bigint,
      paidReward: r.paidReward as bigint,
      specHash: r.specHash as Hex,
      referrer: r.referrer as Address,
      firstId: r.firstId as bigint,
    };
  }

  async function childrenOf(pid: bigint): Promise<readonly bigint[]> {
    return publicClient.readContract({ address: core, abi, functionName: 'childrenOf', args: [pid] });
  }

  async function roundOf(id: bigint): Promise<number> {
    return Number(await publicClient.readContract({ address: core, abi, functionName: 'roundOf', args: [id] }));
  }

  async function minDeposit(reward: bigint): Promise<bigint> {
    return publicClient.readContract({ address: core, abi, functionName: 'minDeposit', args: [reward] });
  }

  async function referralOwed(who: Address): Promise<bigint> {
    return publicClient.readContract({ address: router, abi: feeRouterAbi, functionName: 'referralOwed', args: [who] });
  }

  async function usdcBalance(who: Address) {
    return publicClient.readContract({ address: usdc, abi: erc20Abi, functionName: 'balanceOf', args: [who] });
  }

  async function allowance(owner: Address, token: Address = usdc) {
    return publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [owner, core] });
  }

  /** Approve the core for `amount` of the bounty asset (USDC default) if allowance is lower. */
  async function approveIfNeeded(amount: bigint, asset: AssetName = 'USDC'): Promise<WriteResultV2 | null> {
    const { wallet, account } = requireWallet();
    const token = asset === 'USDC' ? usdc : await madToken();
    if (asset === 'MAD' && token === ZERO) throw new Error('MAD token not set on this core');
    if ((await allowance(account.address, token)) >= amount) return null;
    const hash = await wallet.writeContract({
      address: token, abi: erc20Abi, functionName: 'approve', args: [core, amount], account, chain: wallet.chain ?? null,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`approve reverted: ${hash}`);
    return { hash, receipt };
  }

  async function madBalance(who: Address) {
    const token = await madToken();
    if (token === ZERO) return 0n;
    return publicClient.readContract({ address: token, abi: MAD_READ_ABI, functionName: 'balanceOf', args: [who] });
  }

  async function madSupply() {
    const token = await madToken();
    return publicClient.readContract({ address: token, abi: MAD_READ_ABI, functionName: 'totalSupply' });
  }

  function withSpecHash(p: PostParamsV2, specText?: string): PostParamsV2 {
    if (specText === undefined) return p;
    const exact = hashSpecExact(specText);
    if (p.specHash && p.specHash.toLowerCase() !== exact.toLowerCase()) {
      throw new Error(
        `specHash ${p.specHash} is not keccak256(exact spec bytes) (${exact}). A spec published in calldata must be ` +
        'hashed with hashSpecExact. Omit specHash to let the SDK set it from specText.',
      );
    }
    return { ...p, specHash: exact };
  }

  /**
   * Revision delivery guard, mirroring the MCP v2 verdict tool: a revision either publishes a
   * PUBLIC note (publishNote + non-empty note <= 2048 bytes) or explicitly confirms separate
   * delivery (externalDeliveryConfirmed). noteHash is bound to the note when both are supplied.
   */
  function revisionPlan(noteHash: Hex | undefined, opts: RevisionOptionsV2): { h: Hex; tail?: (d: Hex) => Hex } {
    const { note, publishNote, externalDeliveryConfirmed } = opts;
    if (publishNote !== true && externalDeliveryConfirmed !== true) {
      throw new Error('confirm public note publication (publishNote: true) or external delivery (externalDeliveryConfirmed: true)');
    }
    if (publishNote === true && (note === undefined || note.trim() === '' || stringToBytes(note).length > 2048)) {
      throw new Error('public revision note required (max 2048 bytes)');
    }
    if (note !== undefined && noteHash !== undefined && hashEvidence(note).toLowerCase() !== noteHash.toLowerCase()) {
      throw new Error('noteHash does not match note');
    }
    const h = noteHash ?? (note !== undefined ? hashEvidence(note) : undefined);
    if (!h) throw new Error('provide note or noteHash for a v2 revision');
    return { h, tail: publishNote === true && note !== undefined ? (d: Hex) => appendNote(d, note) : undefined };
  }

  async function signVerdict(id: bigint, accept: boolean, noteHash: Hex = ZERO_HASH, ctx?: { worker: Address; evidenceHash: Hex; round?: number }) {
    const { wallet, account } = requireWallet();
    const c = ctx ?? (await getBounty(id));
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES_V2, primaryType: 'Verdict',
      message: { id, worker: c.worker, evidenceHash: c.evidenceHash, round: c.round ?? 0, accept, noteHash },
    });
  }

  async function signReverse(id: bigint, noteHash: Hex = ZERO_HASH, ctx?: { worker: Address; evidenceHash: Hex; round?: number }) {
    const { wallet, account } = requireWallet();
    const c = ctx ?? (await getBounty(id));
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES_V2, primaryType: 'Reverse',
      message: { id, worker: c.worker, evidenceHash: c.evidenceHash, round: c.round ?? 0, noteHash },
    });
  }

  async function signRevision(id: bigint, noteHash: Hex, ctx?: { worker: Address; evidenceHash: Hex; round?: number }) {
    const { wallet, account } = requireWallet();
    const c = ctx ?? (await getBounty(id));
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES_V2, primaryType: 'Revise',
      message: { id, worker: c.worker, evidenceHash: c.evidenceHash, round: c.round ?? 0, noteHash },
    });
  }

  async function signClaim(id: bigint, worker: Address, deadline: bigint) {
    const { wallet, account } = requireWallet();
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES_V2, primaryType: 'Claim', message: { id, worker, deadline },
    });
  }

  /** Signed by the FUNDER: authorises `poster` to spend on paramsHash at `deadline` (nonce read from the core). */
  async function signFundPost(p: PostParamsV2, poster: Address, deadline: bigint) {
    const { wallet, account } = requireWallet();
    const funder = p.funder ?? account.address;
    if (p.funder && p.funder !== account.address) throw new Error('signFundPost must be called with the funder wallet (p.funder)');
    const nonce = await publicClient.readContract({ address: core, abi, functionName: 'fundNonce', args: [funder] });
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES_V2, primaryType: 'FundPost',
      message: { funder, poster, paramsHash: paramsHashV2({ ...p, funder }), nonce, deadline },
    });
  }

  /** Signed by the FUNDER for a batch: authorises `poster` to post children totalling the batch hash. */
  async function signFundPostBatch(ps: ParentSpecV2, children: readonly PostParamsV2[], poster: Address, deadline: bigint) {
    const { wallet, account } = requireWallet();
    const funder = children[0]?.funder ?? account.address;
    if (!funder || (children[0]!.funder && children[0]!.funder !== account.address)) {
      throw new Error('signFundPostBatch must be called with the funder wallet (children[0].funder)');
    }
    const nonce = await publicClient.readContract({ address: core, abi, functionName: 'fundNonce', args: [funder] });
    return wallet.signTypedData({
      account, domain: await domain(), types: EIP712_TYPES_V2, primaryType: 'FundPost',
      message: { funder, poster, paramsHash: batchHashV2(ps, children), nonce, deadline },
    });
  }

  async function getPostedLogs(opts: { fromBlock?: bigint; toBlock?: bigint; blockChunk?: bigint } = {}) {
    const toBlock = opts.toBlock ?? (await publicClient.getBlockNumber({ cacheTime: 0 }));
    const fromBlock = opts.fromBlock ?? 0n;
    let chunk = opts.blockChunk && opts.blockChunk > 0n ? opts.blockChunk : toBlock - fromBlock + 1n;
    const out: { id: bigint; parentId: bigint; transactionHash: Hex; blockNumber: bigint; specHash: Hex; encKey: Hex }[] = [];
    let s = fromBlock;
    while (s <= toBlock) {
      const e = s + chunk - 1n > toBlock ? toBlock : s + chunk - 1n;
      let logs;
      try {
        logs = await publicClient.getContractEvents({ address: core, abi, eventName: 'Posted', fromBlock: s, toBlock: e });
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
          id: x.id as bigint, parentId: x.parentId as bigint,
          transactionHash: l.transactionHash as Hex, blockNumber: l.blockNumber as bigint,
          specHash: x.specHash as Hex, encKey: x.encKey as Hex,
        });
      }
      s = e + 1n;
    }
    return out;
  }

  async function txInputFor(id: bigint, eventName: 'Posted' | 'Submitted', fromBlock?: bigint): Promise<Hex | null> {
    if (eventName === 'Posted') {
      const hash = (await getPostedLogs({ fromBlock })).filter((p) => p.id === id).at(-1)?.transactionHash;
      if (!hash) return null;
      return (await publicClient.getTransaction({ hash })).input as Hex;
    }
    // Submitted logs for v2
    const toBlock = await publicClient.getBlockNumber({ cacheTime: 0 });
    let chunk = toBlock - (fromBlock ?? 0n) + 1n;
    let s = fromBlock ?? 0n;
    while (s <= toBlock) {
      const e = s + chunk - 1n > toBlock ? toBlock : s + chunk - 1n;
      let logs;
      try {
        logs = await publicClient.getContractEvents({ address: core, abi, eventName: 'Submitted', args: { id }, fromBlock: s, toBlock: e });
      } catch (err) {
        const m = String((err as Error)?.message ?? err);
        if (chunk > 1n && /range|limit|413|too many|exceed/i.test(m)) {
          const hinted = /limited to a (\d+) range/i.exec(m) ?? /maximum block range:?\s*(\d+)/i.exec(m);
          chunk = hinted ? BigInt(hinted[1]!) : chunk / 2n;
          continue;
        }
        throw err;
      }
      const last = logs.at(-1)?.transactionHash as Hex | undefined;
      if (last) return (await publicClient.getTransaction({ hash: last })).input as Hex;
      s = e + 1n;
    }
    return null;
  }

  return {
    core, usdc, router, domain,
    publicClient: publicClient as MADBountyClientV2Config['publicClient'],
    walletClient: walletClient as MADBountyClientV2Config['walletClient'],
    // reads
    getBounty, getBounties, nextId, getParent, childrenOf, roundOf, minDeposit, referralOwed,
    usdcBalance, madBalance, madSupply, madToken, allowance,
    getPostedLogs, txInputFor, getDelivery,
    /** AUD-2 gate: classify bounty `id`'s verifier (EOA / adapter of this core / ERC-1271 wallet / inert or
     *  foreign contract). A DANGER warning means nobody can ever settle it; do not claim. Reads only. */
    async checkVerifierV2(id: bigint) {
      const b = await getBounty(id);
      return classifyVerifierV2(await probeVerifierV2(publicClient, core, b.verifier));
    },
    // signatures
    signVerdict, signReverse, signRevision, signClaim, signFundPost, signFundPostBatch,
    // writes
    approveIfNeeded,
    async post(p: PostParamsV2, opts: { specText?: string } = {}) {
      const text = opts.specText;
      const params = withSpecHash(p, text);
      if (params.funder && params.funder !== ZERO) {
        throw new Error('post() funds the caller; use postFor() with a funder signature for a separate funder');
      }
      await approveIfNeeded(params.reward, params.asset);
      const res = await write('post', [toContractParamsV2(params)], text !== undefined ? (d: Hex) => appendSpec(d, text) : undefined);
      const ev = parseEventLogs({ abi, eventName: 'Posted', logs: res.receipt.logs })[0];
      if (!ev) throw new Error('Posted event missing');
      return { ...res, id: ev.args.id } as WriteResultV2 & { id: bigint };
    },
    /** C7: post with a separate funder. `sig` = the funder's signFundPost output; the funder must have approved the core. */
    async postFor(p: PostParamsV2, opts: { funder: Address; deadline: bigint; sig: Hex; specText?: string }) {
      const text = opts.specText;
      const params = withSpecHash({ ...p, funder: opts.funder }, text);
      // The FUNDER (not the caller) pays, so the funder must have approved the core; the caller needs no allowance.
      const res = await write('postFor', [toContractParamsV2(params), opts.deadline, opts.sig],
        text !== undefined ? (d: Hex) => appendSpec(d, text) : undefined);
      const ev = parseEventLogs({ abi, eventName: 'Posted', logs: res.receipt.logs })[0];
      if (!ev) throw new Error('Posted event missing');
      return { ...res, id: ev.args.id } as WriteResultV2 & { id: bigint };
    },
    /** C9: one transferFrom for Σ rewards; children must share asset/funder/referrer. */
    async postBatch(ps: ParentSpecV2, children: PostParamsV2[]) {
      if (children.length === 0 || children.length > CONSTANTS_V2.MAX_BATCH) {
        throw new Error(`postBatch needs 1..${CONSTANTS_V2.MAX_BATCH} children`);
      }
      const total = children.reduce((t, c) => t + c.reward, 0n);
      await approveIfNeeded(total, children[0]!.asset);
      const res = await write('postBatch', [ps, children.map((c) => toContractParamsV2(c))]);
      const ev = parseEventLogs({ abi, eventName: 'ParentPosted', logs: res.receipt.logs })[0];
      if (!ev) throw new Error('ParentPosted event missing');
      return { ...res, parentId: ev.args.parentId } as WriteResultV2 & { parentId: bigint };
    },
    /** C9 + C7: batch funded by a separate funder. */
    async postBatchFor(ps: ParentSpecV2, children: PostParamsV2[], opts: { deadline: bigint; sig: Hex }) {
      if (children.length === 0 || children.length > CONSTANTS_V2.MAX_BATCH) {
        throw new Error(`postBatchFor needs 1..${CONSTANTS_V2.MAX_BATCH} children`);
      }
      const total = children.reduce((t, c) => t + c.reward, 0n);
      await approveIfNeeded(total, children[0]!.asset);
      const res = await write('postBatchFor', [ps, children.map((c) => toContractParamsV2(c)), opts.deadline, opts.sig]);
      const ev = parseEventLogs({ abi, eventName: 'ParentPosted', logs: res.receipt.logs })[0];
      if (!ev) throw new Error('ParentPosted event missing');
      return { ...res, parentId: ev.args.parentId } as WriteResultV2 & { parentId: bigint };
    },
    async claim(id: bigint, auth?: { deadline: bigint; sig: Hex }) {
      const b = await getBounty(id);
      await approveIfNeeded(b.deposit, b.asset);
      return write('claim', [id, auth?.deadline ?? 0n, auth?.sig ?? '0x']);
    },
    /**
     * Submit evidence. Delivery guard: either publish the exact PUBLIC manifest bytes in calldata
     * after MADBEVID1 (`{ manifest }` — a non-empty JSON object string, <= 16 KB; evidenceHash
     * defaults to keccak256(manifest bytes) and must match if supplied), or explicitly confirm the
     * private route with `{ externalDeliveryConfirmed: true }` (evidence already delivered
     * separately; only the hash goes on-chain). Nothing else is accepted.
     */
    async submit(id: bigint, evidenceHash?: Hex, opts: SubmitOptionsV2 = {}) {
      const m = opts.manifest;
      if (m === undefined && opts.externalDeliveryConfirmed !== true) {
        throw new Error('provide public manifest or confirm prior separate delivery (externalDeliveryConfirmed: true)');
      }
      if (m !== undefined) {
        if (stringToBytes(m).length > 16384) throw new Error('manifest too long (max 16384 bytes)');
        let obj: unknown;
        try { obj = JSON.parse(m); } catch { throw new Error('invalid manifest object or id'); }
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('invalid manifest object or id');
        const o = obj as Record<string, unknown>;
        if (Object.keys(o).length === 0 || ('id' in o && String(o.id) !== String(id))) {
          throw new Error('invalid manifest object or id');
        }
      }
      const h = evidenceHash ?? (m === undefined ? undefined : hashEvidence(m));
      if (!h) throw new Error('provide evidenceHash or manifest');
      if (m !== undefined && h.toLowerCase() !== hashEvidence(m).toLowerCase()) throw new Error('evidenceHash does not match manifest');
      return write('submit', [id, h], m !== undefined ? (d: Hex) => appendEvidence(d, m) : undefined);
    },
    settle: (id: bigint, accept: boolean, noteHash: Hex = ZERO_HASH) => write('settle', [id, accept, noteHash]),
    settleWithSig: (id: bigint, accept: boolean, noteHash: Hex, sig: Hex) => write('settleWithSig', [id, accept, noteHash, sig]),
    /**
     * Verifier sends work back (max 3 rounds). Revision guard: either publish a PUBLIC permanent
     * note in calldata after MADBNOTE1 (`{ publishNote: true, note }`, <= 2048 bytes; noteHash
     * defaults to keccak256(note bytes) and must match if supplied), or explicitly confirm the
     * private route with `{ externalDeliveryConfirmed: true }` (instructions delivered separately;
     * no note is published). A noteHash or note is always required.
     */
    async requestRevision(id: bigint, noteHash?: Hex, opts: RevisionOptionsV2 = {}) {
      const { h, tail } = revisionPlan(noteHash, opts);
      return { ...(await write('requestRevision', [id, h], tail)), noteHash: h };
    },
    async requestRevisionWithSig(id: bigint, noteHash: Hex | undefined, sig: Hex, opts: RevisionOptionsV2 = {}) {
      const { h, tail } = revisionPlan(noteHash, opts);
      return { ...(await write('requestRevisionWithSig', [id, h, sig], tail)), noteHash: h };
    },
    reverse: (id: bigint, noteHash: Hex = ZERO_HASH) => write('reverse', [id, noteHash]),
    reverseWithSig: (id: bigint, noteHash: Hex, sig: Hex) => write('reverseWithSig', [id, noteHash, sig]),
    payOnTimeout: (id: bigint) => write('payOnTimeout', [id]),
    finalizeReject: (id: bigint) => write('finalizeReject', [id]),
    reclaimAbandoned: (id: bigint) => write('reclaimAbandoned', [id]),
    refundExpired: (id: bigint) => write('refundExpired', [id]),
    cancel: (id: bigint) => write('cancel', [id]),
    extendReview: (id: bigint) => write('extendReview', [id]),
    withdraw: (id: bigint) => write('withdraw', [id]),
    /** Published spec for a v2 bounty (bytes after MADBSPEC1 in its post calldata, hash-checked). */
    async getSpec(id: bigint, opts: { fromBlock?: bigint; inputOverride?: Hex; transactionHash?: Hex; specHash?: Hex } = {}) {
      const posted = opts.specHash && opts.transactionHash
        ? { specHash: opts.specHash, transactionHash: opts.transactionHash }
        : (await getPostedLogs({ fromBlock: opts.fromBlock })).filter((p) => p.id === id).at(-1);
      if (!posted) throw new Error(`no Posted event for bounty ${id} in the scanned range`);
      const input = opts.inputOverride ?? (
        opts.transactionHash
          ? (await publicClient.getTransaction({ hash: opts.transactionHash })).input as Hex
          : await txInputFor(id, 'Posted', opts.fromBlock)
      );
      const r: ReadResult = input
        ? readSpecStatus(input, posted.specHash)
        : { status: 'absent', text: null, bytes: 0, markers: 0, reason: 'Posted tx unavailable' };
      return { id, specHash: posted.specHash, ...r, matchesOnchain: r.status === 'verified', transactionHash: posted.transactionHash };
    },
    async getEvidence(id: bigint, opts: { fromBlock?: bigint; inputOverride?: Hex } = {}) {
      const b = await getBounty(id);
      const input = opts.inputOverride ?? (await txInputFor(id, 'Submitted', opts.fromBlock));
      const r: ReadResult = input
        ? readEvidenceStatus(input, b.evidenceHash)
        : { status: 'absent', text: null, bytes: 0, markers: 0, reason: 'no submit tx found' };
      return { id, evidenceHash: b.evidenceHash, ...r, matchesOnchain: r.status === 'verified' };
    },
    constants: CONSTANTS_V2,
    defaultDepositFor: defaultDepositForV2,
    minDepositFor: minDepositForV2,
  };
}

export type MADBountyClientV2 = ReturnType<typeof createClientV2>;
export { stringToBytes };
