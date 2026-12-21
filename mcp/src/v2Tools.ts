import { parseAbi, decodeFunctionData, encodeFunctionData, erc20Abi, keccak256, parseEventLogs, stringToHex, type Address, type Hex } from 'viem';
import { appendEvidence, appendSpec, classifyVerifierV2, hashEvidence, hashSpecExact, probeVerifierV2, specTextOf } from '@mad-bounty/sdk';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ServerConfig } from './config.js';
import {
  V2_CORE_ABI, V2_ROUTER_ABI, buildV2Params, formatAssetAmount, v2BatchTransactions,
  v2PostTransactions, v2VerdictTransaction, type Tx, type V2PostInput,
} from './v2.js';
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hex = z.string().regex(/^0x([0-9a-fA-F]{2})*$/);
const h32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const id = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]);
const amount = z.union([z.string(), z.number()]);
const postSchema = {
  verifier: addr, reward: amount, deposit: amount.optional(), asset: z.enum(['USDC', 'MAD']).optional(),
  workWindowSeconds: z.number().int(), reviewWindowSeconds: z.number().int(), openUntilDays: z.number().positive().max(180).optional(), openUntil: id.optional(),
  spec: z.unknown().optional(), specHash: h32.optional(), claimAuthorizer: addr.optional(),
  funder: addr.optional(), referrer: addr.optional(), encKey: hex.optional(), verifierInit: hex.optional(),
  funderDeadline: id.optional(), funderSignature: hex.optional(),
};
const note = z.object({ noteHash: h32.optional(), note: z.string().optional() });
const stringify = (v: unknown) => JSON.stringify(v, (_k, x) => typeof x === 'bigint' ? x.toString() : x, 2);
const result = (v: unknown) => ({ content: [{ type: 'text' as const, text: stringify(v) }] });
const guard = <A>(fn: (a: A) => Promise<unknown>) => async (a: A) => {
  try { return result(await fn(a)); }
  catch (e) { return { isError: true, content: [{ type: 'text' as const, text: `Error: ${(e as Error).message.split('\n')[0]}` }] }; }
};
const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const states = ['None', 'Open', 'Claimed', 'Submitted', 'Rejected', 'Paid', 'Burned', 'Cancelled'];
const resolutions = ['None', 'Verdict', 'Timeout', 'Reverse'];

/** Explicit v2 tools never silently route a v1 transaction into a v2 core, or vice versa. */
export function registerV2Tools(server: McpServer, cfg: ServerConfig) {
  const chain = defineChain({ id: cfg.chainId, name: `chain-${cfg.chainId}`, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [cfg.rpcUrl] } } });
  const publicClient = createPublicClient({ chain, transport: http(cfg.rpcUrl) });
  const account = cfg.privateKey ? privateKeyToAccount(cfg.privateKey) : undefined;
  const wallet = account ? createWalletClient({ chain, transport: http(cfg.rpcUrl), account }) : undefined;
  const core = () => {
    if (!cfg.v2Core) throw new Error('v2 core is not configured for this chain: set MADB_CORE_V2 (no v2 deployment is known here).');
    return cfg.v2Core;
  };
  async function read(functionName: string, args: readonly unknown[] = []) {
    return publicClient.readContract({ address: core(), abi: V2_CORE_ABI, functionName: functionName as never, args: args as never });
  }
  /** AUD-2: can this verifier ever settle a bounty on this core? Reads only. */
  async function verifierCheck(verifier: Address) {
    const c = classifyVerifierV2(await probeVerifierV2(publicClient, core(), verifier));
    return { kind: c.kind, safe: !c.warnings.some((w) => w.severity === 'DANGER'), warnings: c.warnings };
  }
  async function send(tx: Tx) {
    if (!wallet || !account) throw new Error('wallet unavailable');
    // pre-flight: surfaces the contract's revert reason before any gas is spent
    await publicClient.call({ to: tx.to, data: tx.data, account: account.address });
    const hash = await wallet.sendTransaction({ ...tx, account, chain });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`v2 transaction reverted: ${hash}`);
    return receipt;
  }
  /** Ids from the core's Posted / ParentPosted logs in a receipt. */
  function postedIds(receipt: Awaited<ReturnType<typeof send>>) {
    const logs = parseEventLogs({ abi: V2_CORE_ABI, logs: receipt.logs.filter((l) => l.address.toLowerCase() === core().toLowerCase()) });
    const ids = logs.filter((l) => l.eventName === 'Posted').map((l) => (l.args as { id: bigint }).id);
    const parent = logs.find((l) => l.eventName === 'ParentPosted');
    return { ids, parentId: parent ? (parent.args as { parentId: bigint }).parentId : undefined };
  }
  async function sendOrUnsigned(txs: Tx[], funder?: Address) {
    if (!wallet) return { mode: 'unsigned', transactions: txs,
      note: funder ? `The funder ${funder} must sign/broadcast the approve transaction (transactions[0]) from its own wallet; the poster broadcasts postFor (transactions[1]). Never approve from the poster in place of the funder.` : 'Sign and broadcast these transactions in order from the acting wallet. value is 0; amounts are in calldata.' };
    if (funder) {
      const allowance = await publicClient.readContract({ address: txs[0]!.to, abi: erc20Abi, functionName: 'allowance', args: [funder, core()] });
      const required = decodeFunctionData({ abi: erc20Abi, data: txs[0]!.data }).args?.[1] as bigint;
      if (allowance < required) throw new Error(`funder ${funder} must approve ${required} token units to ${core()} from its OWN wallet first; the poster cannot approve on the funder's behalf`);
      const r = await send(txs[1]!);
      return { mode: 'sent', txHash: r.transactionHash, ...postedIds(r) };
    }
    const receipts = [];
    for (const tx of txs) receipts.push(await send(tx));
    const last = receipts.at(-1)!;
    return { mode: 'sent', txHashes: receipts.map((r) => r.transactionHash), txHash: last.transactionHash, ...postedIds(last) };
  }
  async function madToken(): Promise<Address> {
    return (await read('mad')) as Address;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function bounty(bid: bigint): Promise<Record<string, any>> {
    const b = await read('getBounty', [bid]) as Record<string, unknown>;
    const asset = Number(b.asset);
    return { id: bid, ...b, core_version: 'v2' as const, state: states[Number(b.state)] ?? 'None', stateCode: Number(b.state),
      asset: asset === 1 ? 'MAD' : 'USDC', assetCode: asset, rewardFormatted: formatAssetAmount(b.reward as bigint, asset),
      depositFormatted: formatAssetAmount(b.deposit as bigint, asset), resolvedBy: resolutions[Number(b.resolvedBy)] ?? 'None' };
  }
  type PostArgs = Omit<V2PostInput, 'specHash' | 'encKey' | 'verifierInit'> & { specHash?: string; encKey?: string; verifierInit?: string; spec?: unknown; funderDeadline?: string | number; funderSignature?: string };
  function makePost(a: PostArgs) {
    if (!a.specHash && a.spec === undefined) throw new Error('provide spec or specHash');
    const specText = a.spec === undefined ? undefined : specTextOf(a.spec);
    const hash = specText === undefined ? a.specHash : hashSpecExact(specText);
    if (a.specHash && specText !== undefined && a.specHash.toLowerCase() !== hash!.toLowerCase()) throw new Error('specHash does not match the exact published spec bytes');
    return { specText, hash: hash as Hex };
  }
  async function postInput(a: PostArgs) {
    const { specText, hash } = makePost(a);
    const now = (await publicClient.getBlock()).timestamp;
    const p = buildV2Params({ ...a, specHash: hash, encKey: a.encKey as Hex | undefined, verifierInit: a.verifierInit as Hex | undefined }, now);
    const fs = a.funderSignature && a.funderDeadline !== undefined ? { signature: a.funderSignature as Hex, deadline: BigInt(a.funderDeadline) } : undefined;
    return { p, specText, fs };
  }
  function withSpec(tx: Tx, specText?: string): Tx {
    return specText === undefined ? tx : { ...tx, data: appendSpec(tx.data, specText) };
  }

  server.registerTool('madb_v2_post', {
    description: 'Post a v2 bounty. Escrows reward in USDC or MAD with a 10% deposit default. Separate funder requires FundPost signature, and must approve from its own wallet. Publishes exact spec bytes when supplied. Explicit v2 core only.',
    inputSchema: postSchema, annotations: { destructiveHint: true },
  }, guard(async (a) => {
    const { p, specText, fs } = await postInput(a);
    const txs = v2PostTransactions(core(), cfg.usdc, await madToken(), p, fs);
    txs[1] = withSpec(txs[1]!, specText);
    return { ...(await sendOrUnsigned(txs, p.funder === ZERO ? undefined : p.funder)), core_version: 'v2' as const, params: p, specPublished: specText !== undefined };
  }));

  server.registerTool('madb_v2_post_batch', {
    description: 'Post a v2 grouped parent with 1–150 child bounties and one token approval. All children must share asset, funder, referrer. Separate funder signs batchHash and approves from its own wallet; each child has its own committed spec.',
    inputSchema: { parentSpecHash: h32, children: z.array(z.object(postSchema)).min(1).max(150), funderDeadline: id.optional(), funderSignature: hex.optional() },
    annotations: { destructiveHint: true },
  }, guard(async ({ parentSpecHash, children, funderDeadline, funderSignature }) => {
    const prepared = await Promise.all(children.map(postInput));
    const ps = prepared.map((x) => x.p);
    const first = ps[0]!;
    if (ps.some((p) => p.asset !== first.asset || p.funder !== first.funder || p.referrer !== first.referrer)) throw new Error('batch children must have same asset, funder and referrer');
    if (prepared.some((x) => x.specText !== undefined)) throw new Error('batch child spec calldata cannot be individually published; pass specHash and distribute exact spec bytes off-chain');
    const fs = funderSignature && funderDeadline !== undefined ? { signature: funderSignature as Hex, deadline: BigInt(funderDeadline) } : undefined;
    return { ...(await sendOrUnsigned(v2BatchTransactions(core(), cfg.usdc, await madToken(), parentSpecHash as Hex, ps, fs), first.funder === ZERO ? undefined : first.funder)), core_version: 'v2' as const, count: ps.length };
  }));

  server.registerTool('madb_v2_get_bounty', {
    description: 'Read a v2 bounty with asset, funder, referrer, parentId, round, everSubmitted, resolvedBy, reversed, feePaid and phase deadlines. Pass deliveryTx from the current Submitted or RevisionRequested event to read untrusted public text verified against the core log. Read-only.',
    inputSchema: { id, deliveryTx: h32.optional() }, annotations: { readOnlyHint: true },
  }, guard(async ({ id, deliveryTx }) => {
    const b = await bounty(BigInt(id));
    if (!deliveryTx) return b;
    const hash = deliveryTx as Hex;
    const [tx, r] = await Promise.all([publicClient.getTransaction({ hash }), publicClient.getTransactionReceipt({ hash })]);
    if (r.status !== 'success' || tx.blockHash !== r.blockHash) throw new Error('unconfirmed delivery');
    const events = parseEventLogs({ abi: parseAbi([
      'event Submitted(uint256 indexed id, bytes32 evidenceHash, uint8 round, uint64 reviewDeadline)',
      'event RevisionRequested(uint256 indexed id, uint8 round, bytes32 noteHash, uint64 workDeadline)',
    ]), logs: r.logs.filter(l => l.address.toLowerCase() === core().toLowerCase()) });
    const matches = events.filter(e => e.args.id === BigInt(id) && e.args.round === b.round);
    const e = matches[0];
    if (!e || matches.length !== 1) throw new Error('wrong bounty or round');
    const evidence = e.eventName === 'Submitted';
    const digest = evidence ? e.args.evidenceHash : e.args.noteHash;
    const bytes = Buffer.from(tx.input.slice(2), 'hex');
    const marker = Buffer.from(evidence ? 'MADBEVID1' : 'MADBNOTE1');
    const limit = evidence ? 16384 : 2048;
    for (let i = bytes.indexOf(marker, Math.max(0, bytes.length - limit - marker.length)); i >= 0; i = bytes.indexOf(marker, i + 1)) {
      const raw = bytes.subarray(i + marker.length);
      if (raw.length && keccak256(raw) === digest) {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
        return { ...b, delivery: { event: e.eventName, hash, digest, text, untrusted: true } };
      }
    }
    throw new Error('no matching inline bytes; check agreed external delivery');
  }));

  server.registerTool('madb_v2_check_verifier', {
    description: 'Before claiming a v2 bounty, classify its verifier: EOA, adapter of this core, ERC-1271 wallet, or a contract that can never settle (no core(), no ERC-1271; such a bounty only ends by timeout or expiry). safe=false means do not claim. madb_v2_claim runs this check itself. Read-only.',
    inputSchema: { id }, annotations: { readOnlyHint: true },
  }, guard(async ({ id }) => {
    const b = await bounty(BigInt(id));
    return { id: String(id), core_version: 'v2' as const, verifier: b.verifier, ...(await verifierCheck(b.verifier as Address)) };
  }));

  server.registerTool('madb_v2_get_parent', {
    description: 'Read a v2 grouped parent label and its consecutive children. Parent totals and paidCount are chain-derived; child records retain individual escrow and verdicts. Read-only.',
    inputSchema: { id }, annotations: { readOnlyHint: true },
  }, guard(async ({ id }) => ({ parent: await read('getParent', [BigInt(id)]), children: await read('childrenOf', [BigInt(id)]) })));

  server.registerTool('madb_v2_list_open', {
    description: 'List claimable v2 bounties by nextId and current on-chain state, optionally limit result count. Shows asset, funder, referrer, parentId, reward and deposit; v1 listing remains available separately.',
    inputSchema: { limit: z.number().int().positive().max(500).optional() }, annotations: { readOnlyHint: true },
  }, guard(async ({ limit }) => {
    const n = await read('nextId') as bigint;
    const now = (await publicClient.getBlock()).timestamp;
    const out = [];
    for (let i = n - 1n; i > 0n && out.length < (limit ?? 50); i--) {
      const b = await bounty(i);
      if (b.state === 'Open' && (b.openUntil as bigint) >= now) out.push(b);
    }
    return { count: out.length, bounties: out };
  }));

  server.registerTool('madb_v2_claim', {
    description: 'Claim an Open v2 bounty, locking the asset-matched worker deposit; a reject or missed work window burns it. Check the verifier and task spec first. Before claiming, run madb_check_bounty_safety with coreVersion: 2 (v1 and v2 bounty ids collide, so the core must be named) and refuse if safe=false. Unsigned mode provides approval and claim for the worker wallet.',
    inputSchema: { id, authDeadline: id.optional(), authSig: hex.optional() }, annotations: { destructiveHint: true },
  }, guard(async ({ id, authDeadline, authSig }) => {
    const b = await bounty(BigInt(id));
    if (b.state !== 'Open') throw new Error(`bounty is ${b.state}, not Open`);
    const vc = await verifierCheck(b.verifier as Address);
    if (!vc.safe) throw new Error(`refusing to claim: ${vc.warnings.map((w) => `${w.code}: ${w.message}`).join(' ')}`);
    const token = b.assetCode === 1 ? await madToken() : cfg.usdc;
    if (token === ZERO) throw new Error('MAD token is not set on this core');
    return sendOrUnsigned([
      { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [core(), b.deposit as bigint] }), value: 0n },
      { to: core(), data: encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'claim', args: [BigInt(id), BigInt(authDeadline ?? 0), (authSig ?? '0x') as Hex] }), value: 0n },
    ]);
  }));

  server.registerTool('madb_v2_submit', {
    description: 'Submit evidence on a Claimed v2 bounty, including a revision round after a verifier request. Provide a public JSON object manifest. Only confirm external delivery if already separately delivered as agreed. Manifest publishes exact evidence in calldata, hash-checked against evidenceHash; never include private material.',
    inputSchema: { id, evidenceHash: h32.optional(), manifest: z.string().optional(), externalDeliveryConfirmed: z.boolean().optional() }, annotations: { destructiveHint: false },
  }, guard(async ({ id, evidenceHash, manifest, externalDeliveryConfirmed }) => {
    if (manifest === undefined && !externalDeliveryConfirmed) throw new Error('provide public manifest or confirm prior separate delivery');
    if (manifest !== undefined && Buffer.byteLength(manifest) > 16384) throw new Error('manifest too long (max 16384 bytes)');
    if (manifest !== undefined) {
      const obj = JSON.parse(manifest);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Object.keys(obj).length ||
          ('id' in obj && String(obj.id) !== String(id))) throw new Error('invalid manifest object or id');
    }
    const h = evidenceHash ?? (manifest === undefined ? undefined : hashEvidence(manifest));
    if (!h) throw new Error('provide evidenceHash or manifest');
    if (manifest !== undefined && h.toLowerCase() !== hashEvidence(manifest).toLowerCase()) throw new Error('evidenceHash does not match manifest');
    const data = encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'submit', args: [BigInt(id), h as Hex] });
    return sendOrUnsigned([{ to: core(), data: manifest === undefined ? data : appendEvidence(data, manifest), value: 0n }]);
  }));

  server.registerTool('madb_v2_verdict', {
    description: 'Verifier accepts, rejects, requests a revision (up to three rounds), or reverses during cooling. Revisions require publishNote=true with PUBLIC permanent note text, or externalDeliveryConfirmed=true for separately delivered instructions. Each action binds a noteHash; relay mode uses round-bound verifier signature. Without a signer returns unsigned calldata.',
    inputSchema: { id, verdict: z.enum(['accept', 'reject', 'revise', 'reverse']), ...note.shape, publishNote: z.boolean().optional(), externalDeliveryConfirmed: z.boolean().optional(), signature: hex.optional() },
    annotations: { destructiveHint: true },
  }, guard(async ({ id, verdict, noteHash, note: reason, signature, publishNote, externalDeliveryConfirmed }) => {
    if (verdict === 'revise' && !publishNote && !externalDeliveryConfirmed) throw new Error('confirm public note publication or external delivery');
    if (publishNote && (verdict !== 'revise' || !reason?.trim() || Buffer.byteLength(reason) > 2048)) throw new Error('public revision note required (max 2048 bytes)');
    if (reason !== undefined && noteHash !== undefined && keccak256(stringToHex(reason)).toLowerCase() !== noteHash.toLowerCase()) throw new Error('noteHash does not match note');
    const h = (noteHash ?? (reason !== undefined ? keccak256(stringToHex(reason)) : undefined)) as Hex;
    if (!h) throw new Error('provide note or noteHash for a v2 verdict');
    const b = await bounty(BigInt(id));
    if (b.state !== (verdict === 'reverse' ? 'Rejected' : 'Submitted')) throw new Error(`bounty is ${b.state}, not eligible for ${verdict}`);
    if (wallet && !signature && account?.address.toLowerCase() !== (b.verifier as string).toLowerCase()) throw new Error('signer is not the verifier; provide verifier signature for relay');
    let tx = v2VerdictTransaction(core(), BigInt(id), verdict, h);
    if (signature) {
      const data = verdict === 'revise'
        ? encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'requestRevisionWithSig', args: [BigInt(id), h, signature as Hex] })
        : verdict === 'reverse'
          ? encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'reverseWithSig', args: [BigInt(id), h, signature as Hex] })
          : encodeFunctionData({ abi: V2_CORE_ABI, functionName: 'settleWithSig', args: [BigInt(id), verdict === 'accept', h, signature as Hex] });
      tx = { to: core(), data, value: 0n };
    }
    if (publishNote && reason) tx = { ...tx, data: `${tx.data}${stringToHex('MADBNOTE1' + reason).slice(2)}` };
    return { ...(await sendOrUnsigned([tx])), core_version: 'v2' as const, noteHash: h, round: b.round };
  }));

  server.registerTool('madb_v2_claim_referral', {
    description: 'Pull accrued USDC referral fees from the v2 FeeRouter for the calling referrer. Requires MADB_ROUTER_V2; unsigned mode returns a zero-value transaction for the referrer wallet to broadcast.',
    inputSchema: {}, annotations: { destructiveHint: false },
  }, guard(async () => {
    if (!cfg.v2Router) throw new Error('MADB_ROUTER_V2 is not configured');
    return sendOrUnsigned([{ to: cfg.v2Router, data: encodeFunctionData({ abi: V2_ROUTER_ABI, functionName: 'claimReferral' }), value: 0n }]);
  }));
}