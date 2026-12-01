// Read-only chain access: works with NO wallet. Returns plain view models from ../types.
import {
  createPublicClient, fallback, http, isAddressEqual, numberToHex, pad, parseEventLogs, toEventSelector,
  type AbiEvent, type Address, type Hex, type Log, type PublicClient,
} from 'viem';
import { decodeBounty, erc20Abi, madBountyCoreAbi, minDepositFor, ZERO_ADDRESS, type Bounty } from '@mad-bounty/sdk';
import { CACHE_TTL_MS, CHAINS, LOG_CHUNK, type ChainConfig } from '../config';
import { extractSpec } from './specCalldata';
import type {
  BountySummary, BountyView, ChainId, SpecStatus, TimelineEvent, TimelineKind, VerifierKind,
} from '../types';

const TIMELINE_KINDS: readonly TimelineKind[] = [
  'Posted', 'Cancelled', 'Expired', 'Claimed', 'Submitted', 'ReviewExtended', 'Rejected', 'Reversed',
  'Paid', 'Burned', 'Refunded', 'Abandoned', 'Owed', 'Withdrawn',
];
const coreEvents = (madBountyCoreAbi as readonly { type: string; name?: string }[])
  .filter((x) => x.type === 'event') as unknown as AbiEvent[];
const POSTED_EVENT = coreEvents.find((e) => e.name === 'Posted')!;
export const POSTED_TOPIC = toEventSelector(POSTED_EVENT);

const SPEC_CONCURRENCY = 6;
/** Blocks re-scanned on every incremental Posted scan (~1 min on Base). */
const RESCAN_TAIL = 30n;
/** Blocks re-scanned when a bounty id exists on-chain but wasn't found in our scan. */
const MISS_RESCAN = 2_000n;

export interface PostedRecord {
  id: bigint;
  agent: Address;
  verifier: Address;
  vault: Address;
  reward: bigint;
  deposit: bigint;
  specHash: Hex;
  tx: Hex;
  block: bigint;
}

// ------------------------------------------------------------------ helpers
function isRangeError(e: unknown): boolean {
  const s = `${(e as Error)?.message ?? ''} ${(e as { details?: string })?.details ?? ''}`.toLowerCase();
  return /range|413|too many|limit|exceed|block range|query returned more/.test(s);
}

async function pool<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

const ss = (): Storage | undefined => { try { return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined; } catch { return undefined; } };

function serializeSpec(s: SpecStatus): string { return JSON.stringify(s); }

// ------------------------------------------------------------------ reader
/** Raw snapshot shape (explorer/build.py data.json); only the fields we read. */
interface SnapEvent { event: string; block: number | string; tx: string; logIndex: number; time?: number; [k: string]: unknown }
interface Snapshot { chainId: number; block: number; bounties: { id: number; agent: string; verifier: string; vault: string; reward: string; deposit: string; specHash: string | null; postedTx: string | null; events: SnapEvent[] }[] }

const AMOUNT_KEYS = new Set(['reward', 'deposit', 'toWorker', 'fee', 'amount', 'toAgent', 'depositBurned', 'deadline', 'reviewDeadline', 'coolingEnd', 'openUntil']);

export function createReader(chainId: ChainId, opts: { rpc?: string; publicClient?: PublicClient; logsClient?: PublicClient; fetchSnapshot?: () => Promise<Snapshot> } = {}) {
  const cfg: ChainConfig = CHAINS[chainId];
  const primary = http(opts.rpc ?? cfg.rpc, { batch: { batchSize: 40, wait: 16 }, retryCount: 2, retryDelay: 400, timeout: 20_000 });
  // Calls (eth_call, blocks, txs, code, balances) fail over to free public RPCs.
  const publicClient: PublicClient = opts.publicClient ?? (createPublicClient({
    chain: cfg.viemChain,
    batch: { multicall: { wait: 16 } },  // contract reads → one Multicall3 eth_call (fewer requests on rate-limited fallbacks)
    transport: opts.rpc ? primary : fallback([
      primary,
      ...cfg.fallbackRpcs.map((f) => http(f.url, { ...(f.batch > 1 ? { batch: { batchSize: f.batch, wait: 16 } } : {}), retryCount: 1, retryDelay: 600, timeout: 20_000 })),
    ]),
  }) as PublicClient);
  // Log scans stay on the primary: the free fallbacks cap eth_getLogs at 50-1000 blocks, which would mean
  // thousands of requests. If the primary's logs fail we use the explorer snapshot instead (see below).
  const logsClient: PublicClient = opts.logsClient ?? opts.publicClient ?? (createPublicClient({ chain: cfg.viemChain, transport: primary }) as PublicClient);
  // Snapshot mode lasts 2 minutes, then the next read tries the live log RPC again.
  let snapshotUntil = 0;
  const inSnapshot = () => { if (snapshotUntil && Date.now() > snapshotUntil) { snapshotUntil = 0; snapshot = undefined; } return snapshotUntil > 0; };
  const enterSnapshot = () => { snapshotUntil = Date.now() + 120_000; };
  let snapshot: Promise<Snapshot> | undefined;
  const loadSnapshot = (): Promise<Snapshot> => {
    if (!snapshot) {
      const url = cfg.snapshotUrl;
      snapshot = (opts.fetchSnapshot ? opts.fetchSnapshot() : url
        ? fetch(url, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(`snapshot HTTP ${r.status}`); return r.json() as Promise<Snapshot>; })
        : Promise.reject(new Error('no snapshot for this network')))
        .then((d) => { if (d.chainId !== chainId) throw new Error('snapshot is for another network'); return d; });
      snapshot.catch(() => { snapshot = undefined; });
    }
    return snapshot;
  };
  const snapArgs = (e: SnapEvent): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(e)) {
      if (k === 'event' || k === 'block' || k === 'tx' || k === 'logIndex' || k === 'time') continue;
      out[k] = AMOUNT_KEYS.has(k) && (typeof v === 'number' || typeof v === 'string') ? BigInt(v) : v;
    }
    return out;
  };

  // caches
  const ttl = new Map<string, { at: number; v: unknown }>();
  const cached = async <T>(key: string, fn: () => Promise<T>, ms = CACHE_TTL_MS): Promise<T> => {
    const hit = ttl.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.v as T;
    const p = fn();
    ttl.set(key, { at: Date.now(), v: p });
    try { const v = await p; return v; } catch (e) { ttl.delete(key); throw e; }
  };
  const blockTimes = new Map<bigint, Promise<number>>();
  const codeKind = new Map<string, Promise<'eoa' | 'contract'>>();
  const specCache = new Map<string, SpecStatus>();
  let posted: PostedRecord[] = [];
  let scannedTo: bigint = cfg.deployBlock - 1n;
  let scanning: Promise<PostedRecord[]> | undefined;
  let chunk = LOG_CHUNK;

  async function getLogsChunked(topics: (Hex | null)[], from: bigint, to: bigint): Promise<Log[]> {
    const out: Log[] = [];
    let f = from;
    while (f <= to) {
      const t = f + chunk - 1n < to ? f + chunk - 1n : to;
      try {
        const logs = (await logsClient.request({
          method: 'eth_getLogs',
          params: [{ address: cfg.core, fromBlock: numberToHex(f), toBlock: numberToHex(t), topics }],
        } as never)) as unknown as Log[];
        out.push(...logs);
        f = t + 1n;
      } catch (e) {
        if (isRangeError(e) && chunk > 1n) { chunk = chunk / 2n || 1n; continue; }
        throw e;
      }
    }
    return out;
  }

  const decode = (logs: Log[]) =>
    parseEventLogs({ abi: madBountyCoreAbi, logs: logs.map((l) => ({ ...l, blockNumber: BigInt(l.blockNumber as unknown as string), logIndex: Number(l.logIndex as unknown as string) })) as Log[], strict: false });

  /** Incrementally scan Posted logs from deployBlock (or the last scanned block). */
  async function scanPosted(): Promise<PostedRecord[]> {
    if (scanning) return scanning;
    scanning = (async () => {
      if (inSnapshot()) return scanFromSnapshot();
      const head = await publicClient.getBlockNumber({ cacheTime: 2_000 });
      if (head > scannedTo) {
        let logs: Log[];
        try {
          logs = await getLogsChunked([POSTED_TOPIC], scannedTo + 1n, head);
        } catch (e) {
          if (!cfg.snapshotUrl && !opts.fetchSnapshot) throw e;
          enterSnapshot();
          return scanFromSnapshot();
        }
        for (const ev of decode(logs)) {
          if (ev.eventName !== 'Posted') continue;
          const a = ev.args as Record<string, unknown>;
          const id = a.id as bigint;
          if (posted.some((p) => p.id === id)) continue;
          posted.push({
            id, agent: a.agent as Address, verifier: a.verifier as Address, vault: a.vault as Address,
            reward: a.reward as bigint, deposit: a.deposit as bigint, specHash: a.specHash as Hex,
            tx: ev.transactionHash as Hex, block: ev.blockNumber as bigint,
          });
        }
        posted.sort((x, y) => (x.id < y.id ? -1 : 1));
        // Load-balanced public RPCs can answer getLogs from a node a few blocks behind the one that gave
        // `head` (empty result, no error). Re-scan a short tail every time so a fresh post is never skipped.
        const tail = head - RESCAN_TAIL;
        scannedTo = tail > scannedTo ? tail : scannedTo;
      }
      return posted;
    })();
    try { return await scanning; } finally { scanning = undefined; }
  }

  /** Posted records from the explorer snapshot, plus any newer ids read live from the contract. */
  async function scanFromSnapshot(): Promise<PostedRecord[]> {
    const snap = await loadSnapshot();
    const recs: PostedRecord[] = snap.bounties.map((b) => {
      const p = b.events.find((e) => e.event === 'Posted');
      return {
        id: BigInt(b.id), agent: b.agent as Address, verifier: b.verifier as Address, vault: b.vault as Address,
        reward: BigInt(b.reward), deposit: BigInt(b.deposit), specHash: (b.specHash ?? '0x') as Hex,
        tx: (b.postedTx ?? '0x') as Hex, block: BigInt(p?.block ?? snap.block),
      };
    });
    // Block times of snapshot events are final: seed the cache so we don't refetch ~50 blocks one by one.
    for (const b of snap.bounties) for (const e of b.events) {
      if (e.time) { const n = BigInt(e.block); if (!blockTimes.has(n)) blockTimes.set(n, Promise.resolve(e.time)); }
    }
    const known = new Set(recs.map((r) => r.id));
    const n = await nextId();
    for (let id = 1n; id < n; id++) {
      if (known.has(id)) continue;
      const b = await readBounty(id);  // posted after the snapshot: live struct, no spec/tx until the log RPC is back
      recs.push({ id, agent: b.agent, verifier: b.verifier, vault: b.vault, reward: b.reward, deposit: b.deposit, specHash: '0x' as Hex, tx: '0x' as Hex, block: BigInt(snap.block) });
    }
    posted = recs.sort((x, y) => (x.id < y.id ? -1 : 1));
    return posted;
  }

  async function snapshotTimeline(id: bigint): Promise<TimelineEvent[]> {
    const snap = await loadSnapshot();
    const b = snap.bounties.find((x) => BigInt(x.id) === id);
    return (b?.events ?? [])
      .filter((e) => (TIMELINE_KINDS as readonly string[]).includes(e.event))
      .map((e) => ({ kind: e.event as TimelineKind, block: BigInt(e.block), time: e.time ?? 0, tx: e.tx as Hex, args: snapArgs(e) }));
  }

  function blockTime(n?: bigint): Promise<number> {
    if (n === undefined) {
      return cached('latestBlockTime', async () => Number((await publicClient.getBlock({ blockTag: 'latest' })).timestamp), 4_000);
    }
    let p = blockTimes.get(n);
    if (!p) {
      p = publicClient.getBlock({ blockNumber: n }).then((b) => Number(b.timestamp));
      p.catch(() => blockTimes.delete(n));
      blockTimes.set(n, p);
    }
    return p;
  }

  function adapterKind(verifier: Address): VerifierKind | undefined {
    for (const [k, a] of Object.entries(cfg.adapters)) if (isAddressEqual(a as Address, verifier)) return k as VerifierKind;
    return undefined;
  }

  async function verifierKindOf(verifier: Address, agent: Address): Promise<VerifierKind> {
    const ad = adapterKind(verifier);
    if (ad) return ad;
    if (isAddressEqual(verifier, agent)) return 'self';
    const key = verifier.toLowerCase();
    let p = codeKind.get(key);
    if (!p) {
      p = publicClient.getCode({ address: verifier }).then((c) => (!c || c === '0x' ? 'eoa' : 'contract'));
      p.catch(() => codeKind.delete(key));
      codeKind.set(key, p);
    }
    return p;
  }

  async function readBounty(id: bigint): Promise<Bounty> {
    return cached(`bounty:${id}`, async () => {
      const [raw, fee] = await Promise.all([
        publicClient.readContract({ address: cfg.core, abi: madBountyCoreAbi, functionName: 'bounties', args: [id] }),
        publicClient.readContract({ address: cfg.core, abi: madBountyCoreAbi, functionName: 'feeBpsOf', args: [id] }),
      ]);
      return decodeBounty(id, raw as readonly unknown[], fee as bigint);
    });
  }

  /** Spec from the Posted tx input (memory + sessionStorage cache keyed chain:txhash). */
  async function getSpec(postedTx: Hex, specHash: Hex): Promise<SpecStatus> {
    if (postedTx === '0x') return { kind: 'offchain' };
    const key = `madb:spec:${chainId}:${postedTx.toLowerCase()}`;
    const mem = specCache.get(key);
    if (mem) return mem;
    const stored = ss()?.getItem(key);
    if (stored) {
      try { const s = JSON.parse(stored) as SpecStatus; specCache.set(key, s); return s; } catch { /* refetch */ }
    }
    const tx = await publicClient.getTransaction({ hash: postedTx });
    const s = extractSpec(tx.input, specHash);
    specCache.set(key, s);
    try { ss()?.setItem(key, serializeSpec(s)); } catch { /* quota */ }
    return s;
  }

  const titleOf = (id: bigint, s: SpecStatus) => (s.kind === 'verified' && s.spec.title.trim() ? s.spec.title.trim() : `Bounty #${id}`);

  async function listBounties(): Promise<BountySummary[]> {
    return cached('list', async () => {
      const recs = await scanPosted();
      const [bounties, specs, times, kinds] = await Promise.all([
        Promise.all(recs.map((r) => readBounty(r.id))),
        pool(recs, SPEC_CONCURRENCY, (r) => getSpec(r.tx, r.specHash).catch((): SpecStatus => ({ kind: 'offchain' }))),
        Promise.all(recs.map((r) => blockTime(r.block).catch(() => 0))),
        Promise.all(recs.map((r) => verifierKindOf(r.verifier, r.agent).catch((): VerifierKind => 'contract'))),
      ]);
      return recs.map((r, i): BountySummary => {
        const b = bounties[i]!;
        return {
          id: r.id, title: titleOf(r.id, specs[i]!), state: b.state, reward: b.reward, deposit: b.deposit,
          agent: b.agent, worker: b.worker, verifier: b.verifier, verifierKind: kinds[i]!, rejectMode: b.rejectMode,
          openUntil: b.openUntil, deadline: b.deadline, postedAt: times[i]!,
        };
      });
    });
  }

  async function getTimeline(id: bigint): Promise<TimelineEvent[]> {
    return cached(`timeline:${id}`, async () => {
      const rec = (await scanPosted()).find((p) => p.id === id);
      if (inSnapshot()) return snapshotTimeline(id);
      const from = rec?.block ?? cfg.deployBlock;
      const head = await publicClient.getBlockNumber({ cacheTime: 2_000 });
      let logs: Log[];
      try {
        logs = await getLogsChunked([null, pad(numberToHex(id), { size: 32 })], from, head);
      } catch (e) {
        if (!cfg.snapshotUrl && !opts.fetchSnapshot) throw e;
        enterSnapshot();
        return snapshotTimeline(id);
      }
      const evs = decode(logs)
        .filter((e) => (TIMELINE_KINDS as readonly string[]).includes(e.eventName))
        .sort((a, b) => (a.blockNumber === b.blockNumber ? (a.logIndex ?? 0) - (b.logIndex ?? 0) : a.blockNumber! < b.blockNumber! ? -1 : 1));
      const times = await Promise.all(evs.map((e) => blockTime(e.blockNumber as bigint).catch(() => 0)));
      return evs.map((e, i) => ({
        kind: e.eventName as TimelineKind, block: e.blockNumber as bigint, time: times[i]!,
        tx: e.transactionHash as Hex, args: { ...(e.args as Record<string, unknown>) },
      }));
    });
  }

  const nextId = () => publicClient.readContract({ address: cfg.core, abi: madBountyCoreAbi, functionName: 'nextId' }).catch(() => 0n) as Promise<bigint>;

  async function getBountyView(id: bigint): Promise<BountyView> {
    let rec = (await scanPosted()).find((p) => p.id === id);
    if (!rec && id < (await nextId())) {
      // Exists on-chain but our log scan missed it (lagging RPC node): re-scan the recent window once.
      const back = scannedTo - MISS_RESCAN;
      scannedTo = back > cfg.deployBlock - 1n ? back : cfg.deployBlock - 1n;
      rec = (await scanPosted()).find((p) => p.id === id);
    }
    if (!rec) throw new Error(`Bounty #${id} does not exist on ${cfg.name}.`);
    const [bounty, timeline, spec, kind, postedAt] = await Promise.all([
      readBounty(id),
      getTimeline(id),
      getSpec(rec.tx, rec.specHash).catch((): SpecStatus => ({ kind: 'offchain' })),
      verifierKindOf(rec.verifier, rec.agent),
      blockTime(rec.block).catch(() => 0),
    ]);
    const vaultBalance = await usdcBalance(bounty.vault);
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
      chainId, bounty, specHash: rec.specHash, postedTx: rec.tx, postedAt, verifierKind: kind, vaultBalance,
      title: titleOf(id, spec), spec, timeline, owed: owed.length ? owed : undefined,
    };
  }

  async function usdcBalance(addr: Address): Promise<bigint> {
    return cached(`bal:${addr.toLowerCase()}`, () =>
      publicClient.readContract({ address: cfg.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [addr] }) as Promise<bigint>, 5_000);
  }
  async function allowance(owner: Address): Promise<bigint> {
    return cached(`allow:${owner.toLowerCase()}`, () =>
      publicClient.readContract({ address: cfg.usdc, abi: erc20Abi, functionName: 'allowance', args: [owner, cfg.core] }) as Promise<bigint>, 5_000);
  }
  async function feeBps(): Promise<bigint> {
    return cached('feeBps', () => publicClient.readContract({ address: cfg.core, abi: madBountyCoreAbi, functionName: 'feeBps' }) as Promise<bigint>, 60_000);
  }
  async function minDeposit(reward: bigint): Promise<bigint> {
    try {
      return await (publicClient.readContract({ address: cfg.core, abi: madBountyCoreAbi, functionName: 'minDeposit', args: [reward] }) as Promise<bigint>);
    } catch { return minDepositFor(reward); }
  }
  async function ethBalance(addr: Address): Promise<bigint> {
    return cached(`eth:${addr.toLowerCase()}`, () => publicClient.getBalance({ address: addr }), 5_000);
  }

  /** Drop cached data for one bounty (after a write) or everything. */
  function invalidate(id?: bigint): void {
    ttl.delete('list');
    for (const k of [...ttl.keys()]) {
      if (id === undefined || k === `bounty:${id}` || k === `timeline:${id}` || k.startsWith('bal:') || k.startsWith('allow:') || k.startsWith('eth:')) ttl.delete(k);
    }
  }

  return {
    chainId, config: cfg, publicClient,
    /** true when history comes from the explorer snapshot because the log RPC failed. */
    isSnapshot: inSnapshot,
    listBounties, getBountyView, getBounty: readBounty, getTimeline, getSpec, scanPosted,
    usdcBalance, allowance, feeBps, minDeposit, ethBalance, blockTime: () => blockTime(), verifierKindOf, invalidate,
    ZERO_ADDRESS,
  };
}

export type Reader = ReturnType<typeof createReader>;
