// Read-only access to a MADBountyCoreV2 deployment (direct viem, ABI in ./abiV2). Same view models as reads.ts so
// the UI renders v1 and v2 bounties with the same components. Inactive until config V2_DEPLOYMENTS has the chain.
import {
  createPublicClient, erc20Abi, http, isAddressEqual, numberToHex, pad, parseEventLogs, toEventSelector,
  type AbiEvent, type Address, type Hex, type Log, type PublicClient,
} from 'viem';
import { CACHE_TTL_MS, CHAINS, LOG_CHUNK, v2Of, type V2Deployment } from '../config';
import { coreV2Abi, decodeBountyV2, type RawBountyV2 } from './abiV2';
import { extractSpec } from './specCalldata';
import type { BountySummary, BountyView, ChainId, SpecStatus, TimelineEvent, TimelineKind, VerifierKind } from '../types';

const KINDS: readonly TimelineKind[] = [
  'Posted', 'Cancelled', 'Expired', 'Claimed', 'Submitted', 'RevisionRequested', 'ReviewExtended', 'Rejected', 'Reversed',
  'Paid', 'Burned', 'Abandoned', 'Owed', 'Withdrawn',
];
const POSTED = (coreV2Abi as readonly { type: string; name?: string }[]).find((x) => x.type === 'event' && x.name === 'Posted') as unknown as AbiEvent;
export const POSTED_V2_TOPIC = toEventSelector(POSTED);
const RESCAN_TAIL = 30n;

interface Rec { id: bigint; agent: Address; verifier: Address; specHash: Hex; tx: Hex; block: bigint }

/** Adapter → verifier kind on v2: the Panel merges v1 Multi + Fallback, shown as the panel kind. */
export function v2AdapterKind(dep: V2Deployment, verifier: Address): VerifierKind | undefined {
  if (isAddressEqual(verifier, dep.adapters.panel)) return 'multi';
  if (isAddressEqual(verifier, dep.adapters.onchainCheck)) return 'onchainCheck';
  if (isAddressEqual(verifier, dep.adapters.hashReveal)) return 'hashReveal';
  return undefined;
}

export function createReaderV2(chainId: ChainId, opts: { publicClient?: PublicClient; deployment?: V2Deployment } = {}) {
  const dep = opts.deployment ?? v2Of(chainId);
  if (!dep) throw new Error(`No v2 core is deployed on ${CHAINS[chainId].name} yet.`);
  const cfg = CHAINS[chainId];
  const pc: PublicClient = opts.publicClient ?? (createPublicClient({
    chain: cfg.viemChain, batch: { multicall: { wait: 16 } },
    transport: http(cfg.rpc, { batch: { batchSize: 40, wait: 16 }, retryCount: 2, retryDelay: 400, timeout: 20_000 }),
  }) as PublicClient);

  const ttl = new Map<string, { at: number; v: Promise<unknown> }>();
  const cached = <T>(k: string, fn: () => Promise<T>, ms = CACHE_TTL_MS): Promise<T> => {
    const h = ttl.get(k);
    if (h && Date.now() - h.at < ms) return h.v as Promise<T>;
    const p = fn();
    ttl.set(k, { at: Date.now(), v: p });
    p.catch(() => ttl.delete(k));
    return p;
  };
  let posted: Rec[] = [];
  let scannedTo = dep.deployBlock - 1n;
  let chunk = LOG_CHUNK;

  async function logs(topics: (Hex | null)[], from: bigint, to: bigint): Promise<Log[]> {
    const out: Log[] = [];
    for (let f = from; f <= to;) {
      const t = f + chunk - 1n < to ? f + chunk - 1n : to;
      try {
        out.push(...((await pc.request({ method: 'eth_getLogs', params: [{ address: dep!.core, fromBlock: numberToHex(f), toBlock: numberToHex(t), topics }] } as never)) as unknown as Log[]));
        f = t + 1n;
      } catch (e) {
        if (/range|413|limit|exceed|too many/i.test(String((e as Error)?.message)) && chunk > 1n) { chunk /= 2n; continue; }
        throw e;
      }
    }
    return out;
  }
  const decode = (ls: Log[]) => parseEventLogs({
    abi: coreV2Abi, strict: false,
    logs: ls.map((l) => ({ ...l, blockNumber: BigInt(l.blockNumber as unknown as string), logIndex: Number(l.logIndex as unknown as string) })) as Log[],
  });

  async function scan(fresh = false): Promise<Rec[]> {
    const head = await pc.getBlockNumber({ cacheTime: fresh ? 0 : 2_000 });
    if (head > scannedTo) {
      for (const e of decode(await logs([POSTED_V2_TOPIC], scannedTo + 1n, head))) {
        if (e.eventName !== 'Posted') continue;
        const a = e.args as Record<string, unknown>;
        if (posted.some((p) => p.id === a.id)) continue;
        posted.push({ id: a.id as bigint, agent: a.agent as Address, verifier: a.verifier as Address, specHash: a.specHash as Hex, tx: e.transactionHash as Hex, block: e.blockNumber as bigint });
      }
      posted.sort((x, y) => (x.id < y.id ? -1 : 1));
      const tail = head - RESCAN_TAIL;
      if (tail > scannedTo) scannedTo = tail;
    }
    return posted;
  }

  const readBounty = (id: bigint) => cached(`b:${id}`, async () =>
    decodeBountyV2(id, (await pc.readContract({ address: dep!.core, abi: coreV2Abi, functionName: 'getBounty', args: [id] })) as unknown as RawBountyV2));
  const blockTime = (n: bigint) => cached(`t:${n}`, async () => Number((await pc.getBlock({ blockNumber: n })).timestamp), 3_600_000);
  async function kindOf(verifier: Address, agent: Address): Promise<VerifierKind> {
    const k = v2AdapterKind(dep!, verifier);
    if (k) return k;
    if (isAddressEqual(verifier, agent)) return 'self';
    const code = await cached(`c:${verifier}`, () => pc.getCode({ address: verifier }), 3_600_000);
    return !code || code === '0x' ? 'eoa' : 'contract';
  }
  const getSpec = (tx: Hex, h: Hex) => cached<SpecStatus>(`s:${tx}`, async () => extractSpec((await pc.getTransaction({ hash: tx })).input, h), 3_600_000);
  const titleOf = (id: bigint, s: SpecStatus) => (s.kind === 'verified' && s.spec.title.trim() ? s.spec.title.trim() : `Bounty #${id}`);

  async function listBounties(): Promise<BountySummary[]> {
    return cached('list', async () => {
      const recs = await scan();
      return Promise.all(recs.map(async (r): Promise<BountySummary> => {
        const [{ bounty: b, v2 }, spec, kind, postedAt] = await Promise.all([
          readBounty(r.id), getSpec(r.tx, r.specHash).catch((): SpecStatus => ({ kind: 'offchain' })),
          kindOf(r.verifier, r.agent).catch((): VerifierKind => 'contract'), blockTime(r.block).catch(() => 0),
        ]);
        return {
          id: r.id, coreVersion: 2, asset: v2.asset, title: titleOf(r.id, spec), state: b.state, reward: b.reward, deposit: b.deposit,
          agent: b.agent, worker: b.worker, verifier: b.verifier, verifierKind: kind, rejectMode: 'Burn',
          openUntil: b.openUntil, deadline: b.deadline, postedAt,
        };
      }));
    });
  }

  async function getTimeline(id: bigint, from: bigint): Promise<TimelineEvent[]> {
    const head = await pc.getBlockNumber({ cacheTime: 0 });
    const evs = decode(await logs([null, pad(numberToHex(id), { size: 32 })], from, head))
      .filter((e) => (KINDS as readonly string[]).includes(e.eventName))
      .sort((a, b) => (a.blockNumber === b.blockNumber ? (a.logIndex ?? 0) - (b.logIndex ?? 0) : a.blockNumber! < b.blockNumber! ? -1 : 1));
    const times = await Promise.all(evs.map((e) => blockTime(e.blockNumber as bigint).catch(() => 0)));
    return evs.map((e, i) => ({ kind: e.eventName as TimelineKind, block: e.blockNumber as bigint, time: times[i]!, tx: e.transactionHash as Hex, args: { ...(e.args as Record<string, unknown>) } }));
  }

  async function assetToken(asset: 'USDC' | 'MAD'): Promise<Address | undefined> {
    if (asset === 'USDC') return dep!.usdc;
    const m = await mad();
    return m;
  }

  async function getBountyView(id: bigint): Promise<BountyView> {
    let rec = (await scan()).find((p) => p.id === id);
    if (!rec && id < ((await pc.readContract({ address: dep!.core, abi: coreV2Abi, functionName: 'nextId' })) as bigint)) {
      // Exists on-chain but the scan missed it (stale cached head / lagging RPC node): re-scan a recent window fresh.
      const back = scannedTo - 2_000n;
      scannedTo = back > dep!.deployBlock - 1n ? back : dep!.deployBlock - 1n;
      rec = (await scan(true)).find((p) => p.id === id);
    }
    if (!rec) throw new Error(`Bounty #${id} does not exist on the v2 core on ${cfg.name}.`);
    const [{ bounty, v2 }, timeline, spec, kind, postedAt] = await Promise.all([
      readBounty(id), cached(`tl:${id}`, () => getTimeline(id, rec.block)),
      getSpec(rec.tx, rec.specHash).catch((): SpecStatus => ({ kind: 'offchain' })),
      kindOf(rec.verifier, rec.agent), blockTime(rec.block).catch(() => 0),
    ]);
    const token = await assetToken(v2.asset);
    const vaultBalance = token ? ((await pc.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [bounty.vault] })) as bigint) : 0n;
    const owedMap = new Map<string, { who: Address; amount: bigint }>();
    for (const ev of timeline) {
      if (ev.kind !== 'Owed' && ev.kind !== 'Withdrawn') continue;
      const who = ev.args.to as Address;
      const cur = owedMap.get(who.toLowerCase()) ?? { who, amount: 0n };
      cur.amount += ev.kind === 'Owed' ? (ev.args.amount as bigint) : -(ev.args.amount as bigint);
      owedMap.set(who.toLowerCase(), cur);
    }
    const owed = [...owedMap.values()].filter((o) => o.amount > 0n);
    return {
      chainId, coreVersion: 2, v2, bounty, specHash: rec.specHash, postedTx: rec.tx, postedAt, verifierKind: kind, vaultBalance,
      title: titleOf(id, spec), spec, timeline, owed: owed.length ? owed : undefined,
    };
  }

  const feeBps = () => cached('fee', () => pc.readContract({ address: dep!.core, abi: coreV2Abi, functionName: 'feeBps' }) as Promise<bigint>, 60_000);
  const mad = () => cached('mad', async () => {
    const m = (await pc.readContract({ address: dep!.core, abi: coreV2Abi, functionName: 'mad' })) as Address;
    return /^0x0{40}$/i.test(m) ? undefined : m;
  }, 60_000);
  const fundNonce = (funder: Address) => pc.readContract({ address: dep!.core, abi: coreV2Abi, functionName: 'fundNonce', args: [funder] }) as Promise<bigint>;
  const tokenOf = async (asset: 'USDC' | 'MAD') => { const t = await assetToken(asset); if (!t) throw new Error('MAD is not set on the v2 core yet.'); return t; };
  const balance = async (owner: Address, asset: 'USDC' | 'MAD' = 'USDC') =>
    pc.readContract({ address: await tokenOf(asset), abi: erc20Abi, functionName: 'balanceOf', args: [owner] }) as Promise<bigint>;
  const allowance = async (owner: Address, asset: 'USDC' | 'MAD' = 'USDC') =>
    pc.readContract({ address: await tokenOf(asset), abi: erc20Abi, functionName: 'allowance', args: [owner, dep!.core] }) as Promise<bigint>;

  function invalidate(id?: bigint) {
    for (const k of [...ttl.keys()]) if (k === 'list' || id === undefined || k === `b:${id}` || k === `tl:${id}`) ttl.delete(k);
  }

  return {
    chainId, version: 2 as const, deployment: dep, publicClient: pc,
    listBounties, getBountyView, getBounty: async (id: bigint) => (await readBounty(id)).bounty,
    feeBps, mad, fundNonce, balance, allowance, tokenOf, invalidate,
  };
}

export type ReaderV2 = ReturnType<typeof createReaderV2>;
