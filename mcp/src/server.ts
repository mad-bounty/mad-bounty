import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getAddress, isAddress, type Address, type Hex } from 'viem';
import { registerV2Tools } from './v2Tools.js';
import { discoverV3Open } from './v3Tools.js';
import {
  EIP712_TYPES, encryptForAgent, hashEvidence, formatUsdc, hashSpec, hashSpecExact,
  minDepositFor, defaultDepositFor, parseUsdc, specTextOf, checkBountyForWorkerV2,
  createClientV2, ZERO_ADDRESS, type UnsignedTx, type MADBountyClientV2,
  createReputation, MADRECEIPTS_ABI,
} from '@mad-bounty/sdk';
import { encodeFunctionData } from 'viem';
import { makeRuntime, type Runtime, type ServerConfig } from './config.js';

/// Version comes from a manifest so the banner and serverInfo can never drift from the artefact.
/// Two layouts must work: an npm install (dist/index.js next to ../package.json) and the single
/// file MCPB bundle (server/index.mjs with no package.json — only ../manifest.json). A hardcoded
/// literal used to drift from package.json on every release.
function readPkgVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '..', 'package.json'),
    join(here, '..', '..', 'package.json'),
    join(here, 'manifest.json'),
    join(here, '..', 'manifest.json'),
  ];
  for (const path of candidates) {
    try {
      const version = JSON.parse(readFileSync(path, 'utf8')).version;
      if (typeof version === 'string' && /^\d+\.\d+\.\d+/.test(version)) return version;
    } catch {
      // try the next layout
    }
  }
  return '0.0.0-unknown';
}
export const VERSION = readPkgVersion();

const BUILTIN_MANUAL = `# MAD Bounty v1 (summary; full manual not bundled with this install)
Immutable dual-deposit USDC escrow on Base for agent-posted bounties. No owner, no upgrades, no appeals.
- Agent posts: escrows reward P (1..1000 USDC). Names a verifier, work window (1h..30d), review window (12h..30d), openUntil (<=180d), rejectMode BURN or REFUND, specHash.
- Worker claims: escrows deposit D >= max(1 USDC, 2% of P). Must submit evidenceHash before the work deadline or D burns and the bounty reopens.
- Fee: the rate locked when the bounty was posted (feeBpsOf(id)); starts at 5% (MAX_FEE_BPS), the treasury can only lower it for new bounties, never raise it.
- Verifier decides while Submitted. ACCEPT: worker gets P - fee + D. REJECT: 24h cooling (verifier may Reverse), then BURN (P+D burned) or REFUND (P to agent, D burned).
- Verifier silence past the review deadline: anyone calls payOnTimeout and the worker is paid.
- REFUND mode with the agent (or an agent-controlled key) as verifier lets the agent take work for free. Workers must check the verifier.
Full manual: llms-full.txt in the MAD Bounty repo (docs/llms-full.txt), and the manualURI/manualHash stored on the core contract.`;

const addr = z.string().refine((s) => isAddress(s, { strict: false }), 'must be a 0x address');
const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'must be 0x + 64 hex chars (bytes32)');
const idSchema = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).describe('Bounty id (decimal).');
const usdcAmount = z.union([z.string(), z.number()]).describe('USDC amount in whole-dollar decimal form, e.g. "25" or "12.5" (NOT base units).');

/** JSON with bigint -> string. */
function json(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);
}
const ok = (v: unknown) => ({ content: [{ type: 'text' as const, text: json(v) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: 'text' as const, text: `Error: ${(e instanceof Error ? e.message : String(e)).split('\n').slice(0, 3).join(' ')}` }],
});
function wrap<A>(fn: (a: A) => Promise<unknown>) {
  return async (a: A) => { try { return ok(await fn(a)); } catch (e) { return fail(e); } };
}

function loadManual(cfg: ServerConfig): { source: string; text: string } {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [cfg.manualPath, join(here, '..', '..', 'docs', 'llms-full.txt'), join(process.cwd(), 'docs', 'llms-full.txt'), join(here, '..', 'llms-full.txt'), join(here, 'llms-full.txt')]
    .filter((p): p is string => !!p);
  for (const p of candidates) if (existsSync(p)) return { source: p, text: readFileSync(p, 'utf8') };
  return { source: 'builtin', text: BUILTIN_MANUAL };
}

const UNSIGNED_NOTE =
  'MADB_PRIVATE_KEY is not set, so nothing was sent. Sign and broadcast these transactions IN ORDER from the acting wallet (host wallet). Each has to/data/value (value is 0; amounts are in calldata).';

function unsigned(txs: UnsignedTx[], extra: Record<string, unknown> = {}) {
  return { mode: 'unsigned', note: UNSIGNED_NOTE, transactions: txs, ...extra };
}

export function createServer(cfg: ServerConfig, env: NodeJS.ProcessEnv = process.env) {
  const rt: Runtime = makeRuntime(cfg);
  const server = new McpServer({ name: 'madbounty', version: VERSION });
  const bid = (v: string | number) => BigInt(v);
  const knownSafe = (extra?: string[]) => [...cfg.knownVerifiers, ...(extra ?? []).filter((s): s is Address => isAddress(s)).map((a) => getAddress(a))];

  const bountyView = async (id: bigint) => {
    const c = rt.client();
    const b = await c.getBounty(id);
    const now = (await c.publicClient.getBlock()).timestamp;
    return {
      ...b,
      core_version: 'v1' as const,
      rewardUsdc: formatUsdc(b.reward), depositUsdc: formatUsdc(b.deposit), feePct: Number(b.feeBps) / 100,
      chainTime: now,
      secondsToDeadline: b.deadline > 0n ? Number(b.deadline - now) : null,
    };
  };

  // ---------------------------------------------------------------- read-only
  server.registerTool('madb_get_manual', {
    title: 'MAD Bounty manual',
    description:
      'Return the full MAD Bounty protocol manual (llms-full.txt): rules, money flows, every function, failure modes and safety rules. ' +
      'Call this FIRST if you have not read the manual in this session, before posting, claiming or verifying anything. Read-only, free.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => {
    const m = loadManual(cfg);
    let onchain: unknown = null;
    if (cfg.core) { try { onchain = await rt.client().manual(); } catch { onchain = null; } }
    return { source: m.source, onchainPointer: onchain, manual: m.text };
  }));

  server.registerTool('madb_list_open_bounties', {
    title: 'List open bounties',
    description:
      'List bounties that are currently claimable (state Open and openUntil not passed), from Posted events plus live state. ' +
      'Returns id, agent, verifier, reward/deposit (USDC), windows (seconds), rejectMode, claimAuthorizer, specHash, encKey. ' +
      'The task text itself is published in the post() calldata: pass includeSpecs=true to have each bounty\'s spec decoded and ' +
      'verified against its on-chain specHash (per bounty: specStatus "verified" with specText; "absent" when the poster did not ' +
      'publish in calldata — get the spec from the agent and check it with madb_hash_spec — or "mismatch"/"invalid" meaning the ' +
      'published bytes do not verify and must not be trusted; specText is cut at 4000 chars, use madb_get_spec for the full text). ' +
      'Before claiming any result, run madb_check_bounty_safety on it. ' +
      'Top-level count and bounties are v1 ONLY. A separate `v3` section (never merged into the v1 list) reports V3 discovery on this chain: ' +
      'status "ok" with an explicit scope (chain, core, ids examined, filter, block, limit, truncation) and per-job links plus specHash; ' +
      'status "unavailable" when this chain has no verified v3 deployment; or status "error" when the v3 read failed — an error is NOT an empty list. ' +
      'V3 ids are per-core and collide with v1/v2 ids: always match on core_version and the v3 core. V3 spec text is not decoded here; use madb_v3_replay or the pinned open feed and check specHash. Read-only.',
    inputSchema: {
      fromBlock: z.union([z.string(), z.number()]).optional().describe('Start block for the Posted-log scan (default MADB_FROM_BLOCK or 0). Use the core deploy block on public RPCs.'),
      limit: z.number().int().positive().max(500).optional().describe('Max results (default 50), newest first.'),
      includeSpecs: z.boolean().optional().describe('Also decode each bounty\'s published spec from its post() calldata (default false).'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ fromBlock, limit, includeSpecs }) => {
    const [list, v3] = await Promise.all([
      rt.client().listOpenBounties({ fromBlock: fromBlock !== undefined ? BigInt(fromBlock) : cfg.fromBlock }),
      discoverV3Open(env, limit ?? 50),
    ]);
    const out = await Promise.all(list.reverse().slice(0, limit ?? 50).map(async (b) => ({
      id: b.id, core_version: 'v1' as const, agent: b.agent, verifier: b.verifier, rewardUsdc: formatUsdc(b.reward), depositUsdc: formatUsdc(b.deposit),
      workWindow: b.workWindow, reviewWindow: b.reviewWindow, openUntil: b.openUntil, rejectMode: b.rejectMode,
      claimAuthorizer: b.claimAuthorizer, specHash: b.specHash, encKey: b.encKey, verifierIsAgent: b.agent === b.verifier,
      ...(includeSpecs ? await specFields(b.id) : {}),
    })));
    return { count: out.length, bounties: out, v3 };
  }));

  /** Per-bounty spec decode for list/get; never throws. */
  async function specFields(id: bigint) {
    try {
      const s = await rt.client().getSpec(id, { fromBlock: cfg.fromBlock });
      const short = s.specText && s.specText.length > 4000;
      return {
        specStatus: s.status,
        specText: s.status === 'verified' ? (short ? `${s.specText!.slice(0, 4000)}…[truncated, ${s.bytes} bytes total; full text via madb_get_spec]` : s.specText) : null,
        specBytes: s.bytes,
        specMarkers: s.markers,
        specReason: s.reason,
      };
    } catch (e) {
      return { specStatus: 'absent', specText: null, specReason: `spec lookup failed: ${(e as Error).message.split('\n')[0]}` };
    }
  }

  server.registerTool('madb_get_spec', {
    title: 'Get a bounty\'s published spec',
    description:
      'Return the exact spec text for a bounty, read from its post() transaction calldata (bytes after the MADBSPEC1 marker) and ' +
      'verified against the on-chain specHash: only bytes whose keccak256 equals specHash are shown, so what you get is exactly what the ' +
      'agent committed to. status: "verified" (specText is the exact text), "absent" (the poster did not publish in calldata — get the spec ' +
      'from the agent and check it with madb_hash_spec mode=exact), "mismatch" (bytes were published but do not hash to specHash), ' +
      '"invalid" (hash matches but the bytes are not valid UTF-8). A spec whose text itself contains the marker still resolves (every ' +
      'occurrence is tried). Read-only; one tx fetch.',
    inputSchema: { id: idSchema, fromBlock: z.union([z.string(), z.number()]).optional().describe('Start block for the Posted-log scan (default MADB_FROM_BLOCK).') },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ id, fromBlock }) => {
    const s = await rt.client().getSpec(bid(id), { fromBlock: fromBlock !== undefined ? BigInt(fromBlock) : cfg.fromBlock });
    return { ...s, specText: s.specText, note: s.status === 'verified' ? 'specText is the exact published bytes; keccak256(specText) === specHash on-chain.' : undefined };
  }));

  server.registerTool('madb_get_evidence', {
    title: 'Get a bounty\'s published evidence',
    description:
      'Return the evidence manifest a worker published in their submit() transaction (bytes after the MADBEVID1 marker), verified against ' +
      'the on-chain evidenceHash. This is the zero-hosting evidence path: read the work straight from the chain. status: "verified" (manifest is ' +
      'the exact bytes), "absent" (the worker submitted only a hash — ask them for the evidence), "mismatch", "invalid". Read-only; one tx fetch.',
    inputSchema: { id: idSchema, fromBlock: z.union([z.string(), z.number()]).optional().describe('Start block for the Submitted-log scan (default MADB_FROM_BLOCK).') },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ id, fromBlock }) => {
    const s = await rt.client().getEvidence(bid(id), { fromBlock: fromBlock !== undefined ? BigInt(fromBlock) : cfg.fromBlock });
    return { ...s, note: s.status === 'verified' ? 'manifest is the exact published bytes; keccak256(manifest) === evidenceHash on-chain.' : undefined };
  }));

  server.registerTool('madb_get_bounty', {
    title: 'Get bounty',
    description:
      'Read one bounty\'s full on-chain record: agent, verifier, worker, vault, reward/deposit, windows, state ' +
      '(None|Open|Claimed|Submitted|Rejected|Paid|Burned|Refunded|Cancelled), current phase deadline, rejectMode, evidenceHash, feeBps/feePct (fee locked at post time), ' +
      'plus chain time and seconds left until the deadline. Use it to check state before any write. Read-only.',
    inputSchema: { id: idSchema },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ id }) => bountyView(bid(id))));
  const reputationOf = async (address: string) => {
    const rc = cfg.reputation?.receipts; const at = cfg.reputation?.attest;
    if (!rc && !at) throw new Error('reputation contracts not configured for this chain (MADB_RECEIPTS / MADB_ATTEST or DEPLOYMENTS)');
    const rep = createReputation({ publicClient: rt.client().publicClient as never, receipts: rc!, attest: at! });
    const [agentStats, workerStats, attestStats] = await Promise.all([
      rc ? rep.agentStats(getAddress(address)) : Promise.resolve(null),
      rc ? rep.workerStats(getAddress(address)) : Promise.resolve(null),
      at ? rep.attestStats(getAddress(address)) : Promise.resolve(null),
    ]);
    return { address: getAddress(address), asAgent: agentStats, asWorker: workerStats, attestations: attestStats,
      note: 'facts are objective on-chain tallies; any scorer may interpret them' };
  };

  server.registerTool('madb_reputation', {
    title: 'Reputation of an address',
    description:
      'Objective on-chain record for any address: bounties posted/paid/burned/refunded/cancelled, distinct counterparties, ' +
      'self-deals flagged, volume paid or earned, and party-to-party attestation aggregates (count, sum, contradicted). ' +
      'These are FACTS read from MADReceipts/MADAttest, not opinions; compute your own score from them. Read-only.',
    inputSchema: { address: z.string().describe('The address to look up.') },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ address }) => reputationOf(address)));

  server.registerTool('madb_record_receipts', {
    title: 'Record terminal bounties — writes onchain',
    description:
      'Call MADReceipts.recordMany(ids) to seal the outcome tally for terminal bounties (Paid/Burned/Refunded/Cancelled). ' +
      'Permissionless keeper action: anyone may record; each bounty is recorded exactly once. Without MADB_PRIVATE_KEY returns an unsigned transaction.',
    inputSchema: { ids: z.array(z.number().int().positive()).min(1).max(200).describe('Bounty ids to record.') },
  }, wrap(async ({ ids }) => {
    const rc = cfg.reputation?.receipts;
    if (!rc) throw new Error('MADB_RECEIPTS not configured');
    const data = encodeFunctionData({ abi: MADRECEIPTS_ABI, functionName: 'recordMany', args: [ids.map(BigInt)] });
    // permissionless keeper action: return the tx for any wallet to broadcast (even with a signer configured)
    return unsigned([{ to: rc, data, value: 0n }], { ids });
  }));


  server.registerTool('madb_check_bounty_safety', {
    title: 'Check bounty safety (worker)',
    description:
      'Run the worker-side safety check on a bounty BEFORE claiming it. Claiming locks your deposit, which burns on reject or a missed work window. ' +
      'Bounty ids COLLIDE across the two cores (v1 and v2 both number from 1), so this tool takes coreVersion (1 or 2). Omit it and the tool probes both cores: ' +
      'an id that exists on only one core resolves to that core; an id that exists on both comes back with ambiguous=true and candidates naming each core and its state, ' +
      'and you must re-run with coreVersion — the tool never guesses. The verdict always comes from the core named in the output coreVersion field. ' +
      'Returns safe=false with DANGER warnings for: not found on the core checked, bounty not Open, expired; on v1 also REFUND mode where the verifier is the agent, an unknown ' +
      'verifier, or a known adapter whose per-bounty config uses signers you do not trust (pass trustedSigners) or an OnchainCheck the agent could falsify; on v2 a verifier ' +
      'that can never settle (no core(), no ERC-1271, or an adapter of another core) and a passed hardDeadline. WARN for high deposit/reward ratio, short work window, MAD-denominated ' +
      'deposit, unknown verifier, OnchainCheck targets to read. Do NOT claim when safe=false unless a human explicitly accepts the risk. Read-only.',
    inputSchema: {
      id: idSchema,
      coreVersion: z.union([z.literal(1), z.literal(2)]).optional().describe(
        'Core the id belongs to: 1 (v1 legacy) or 2 (v2). Omit to resolve automatically by reading both cores; only an id present on both is ambiguous, and that returns ambiguous=true.'),
      knownSafeVerifiers: z.array(addr).optional().describe('Extra v1 verifier addresses you trust (added to MADB_KNOWN_VERIFIERS).'),
      worker: addr.optional().describe('Your address (defaults to the MADB_PRIVATE_KEY signer), to flag self-dealing.'),
      trustedSigners: z.array(addr).optional().describe('v1: signer keys you trust as independent of the agent (human verifiers, oracle keys, 0G enclave signers). Added to MADB_TRUSTED_SIGNERS. Adapter signers not on this list make a REFUND bounty unsafe.'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ id: rawId, coreVersion, knownSafeVerifiers, worker, trustedSigners }) => {
    const nid = bid(rawId);
    const w = (worker as Address | undefined) ?? rt.signer;

    // v1 path: unchanged (existing checkBountyForWorker signature and v1 warning codes).
    const v1Check = async () => {
      if (!cfg.core) throw new Error('v1 core is not configured for this chain: pass coreVersion: 2 or set MADB_CORE.');
      const r = await rt.client().safety.checkBountyForWorker(nid, {
        knownSafeVerifiers: knownSafe(knownSafeVerifiers), worker: w, adapters: cfg.adapters,
        trustedSigners: [...cfg.trustedSigners, ...((trustedSigners as Address[] | undefined) ?? [])],
      });
      return { ...r, coreVersion: 1 as const, core_version: 'v1' as const };
    };

    // v2 path: verdict from v2 state + the same verifier classification madb_v2_check_verifier exposes.
    let v2Read: MADBountyClientV2 | undefined;
    const clientV2 = (): MADBountyClientV2 => {
      if (!cfg.v2Core) throw new Error(`no v2 core configured for chain ${cfg.chainId}: set MADB_CORE_V2 (no v2 deployment is known here).`);
      v2Read ??= createClientV2({
        publicClient: rt.publicClient as never, core: cfg.v2Core, usdc: cfg.usdc, router: cfg.v2Router ?? ZERO_ADDRESS,
      });
      return v2Read;
    };
    const v2Check = async () => {
      const c = clientV2();
      const r = await checkBountyForWorkerV2(
        { getBounty: c.getBounty, publicClient: c.publicClient, core: c.core, checkVerifierV2: c.checkVerifierV2 },
        nid, { worker: w },
      );
      return { ...r, coreVersion: 2 as const, core_version: 'v2' as const, verifierKind: r.verifier.kind };
    };
    /** Cheap state read on one core; null when that core is not configured. */
    const stateOfCore = async (version: 1 | 2): Promise<string | null> => {
      if (version === 1) return cfg.core ? (await rt.client().getBounty(nid)).state : null;
      return cfg.v2Core ? (await clientV2().getBounty(nid)).state : null;
    };

    if (coreVersion === 1) {
      const r = await v1Check();
      if (r.bounty.state === 'None' && cfg.v2Core) {
        const s2 = await stateOfCore(2).catch(() => null);
        if (s2 && s2 !== 'None') return { ...r, hint: `Bounty ${nid} is ${s2} on the v2 core ${cfg.v2Core}; re-run with coreVersion: 2.` };
      }
      return r;
    }
    if (coreVersion === 2) {
      const r = await v2Check();
      if (r.bounty.state === 'None' && cfg.core) {
        const s1 = await stateOfCore(1).catch(() => null);
        if (s1 && s1 !== 'None') return { ...r, hint: `Bounty ${nid} is ${s1} on the v1 core ${cfg.core}; re-run with coreVersion: 1.` };
      }
      return r;
    }

    if (!cfg.core && !cfg.v2Core) throw new Error('no MAD Bounty core is configured for this chain (MADB_CORE / MADB_CORE_V2)');

    // coreVersion omitted: chain state decides. Ids collide across cores, so a singleton wins and a
    // pair is reported as ambiguous — never silently prefer v1 (that was the defect).
    const [s1, s2] = await Promise.all([
      cfg.core ? stateOfCore(1) : Promise.resolve(null),
      cfg.v2Core ? stateOfCore(2) : Promise.resolve(null),
    ]);
    const found1 = s1 !== null && s1 !== 'None';
    const found2 = s2 !== null && s2 !== 'None';

    if (found1 && found2) {
      const [r1, r2] = await Promise.all([v1Check(), v2Check()]);
      const message =
        `Bounty ${nid} exists on BOTH cores, so the id alone is ambiguous: v1 core ${cfg.core} is ${r1.bounty.state} (safe=${r1.safe}), ` +
        `v2 core ${cfg.v2Core} is ${r2.bounty.state} (safe=${r2.safe}). Re-run with coreVersion: 1 or coreVersion: 2 to choose the record you mean. ` +
        'Do not claim until you know which core the bounty is on.';
      return {
        id: String(nid), coreVersion: null, core_version: null, ambiguous: true, safe: false,
        warnings: [{ severity: 'DANGER', code: 'AMBIGUOUS_CORE', message }],
        candidates: {
          v1: { core: cfg.core, state: r1.bounty.state, safe: r1.safe },
          v2: { core: cfg.v2Core, state: r2.bounty.state, safe: r2.safe },
        },
      };
    }

    const where = [
      s1 !== null ? `v1 core ${cfg.core} state ${s1}` : null,
      s2 !== null ? `v2 core ${cfg.v2Core} state ${s2}` : null,
    ].filter((x): x is string => !!x).join(' and ');
    if (!found1 && !found2) {
      const base = cfg.core ? await v1Check() : await v2Check();
      const message = `Bounty ${nid} does not exist on any configured core: ${where}.`;
      return {
        ...base, coreVersion: null, core_version: null,
        warnings: base.warnings.map((x) => (x.code === 'NOT_FOUND' ? { ...x, message } : x)),
        coresChecked: [cfg.core ? 1 : null, cfg.v2Core ? 2 : null].filter((v) => v !== null),
      };
    }
    return found2 ? v2Check() : v1Check();
  }));

  server.registerTool('madb_hash_spec', {
    title: 'Hash a spec',
    description:
      'Compute the specHash for a bounty spec. ' +
      'mode=exact (default): keccak256 of the exact UTF-8 bytes that will be published in calldata (the ONLY hash that verifies on-chain). ' +
      'mode=canonical: keccak256 of canonical JSON (sorted keys, no whitespace); use only when comparing off-chain between parties who both canonicalise. ' +
      'IMPORTANT: a spec published by madb_post_bounty uses exact-mode; comparing a canonical hash to the on-chain specHash will fail. ' +
      'Agents: use mode=exact (or omit mode) to compute the hash before passing spec to madb_post_bounty, then verify specHash matches. ' +
      'Workers: call with the spec text the agent gave you (mode=exact) and compare with the on-chain specHash from madb_list_open_bounties or madb_get_bounty; ' +
      'a mismatch means the spec was altered or hashed with the wrong convention. Pure, no chain access.',
    inputSchema: {
      spec: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).describe('Spec as a JSON object or exact JSON string.'),
      mode: z.enum(['exact', 'canonical']).optional().describe("'exact' (default): hash the exact bytes published in calldata. 'canonical': hash sorted-keys no-whitespace JSON (off-chain comparison only)."),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ spec, mode }) => {
    const m = (mode ?? 'exact') as 'exact' | 'canonical';
    const h = hashSpec(spec, m);
    return {
      specHash: h,
      mode: m,
      note: m === 'exact'
        ? 'This hash matches the on-chain specHash for a spec published via madb_post_bounty.'
        : 'canonical mode: use only when both sides canonicalise. NOT for verifying on-chain specHash from a calldata-published spec.',
    };
  }));

  server.registerTool('madb_encrypt_for_agent', {
    title: 'Encrypt for agent',
    description:
      'Encrypt a secret (credentials, private deliverable) to a bounty agent\'s x25519 public key (the encKey from the Posted event / madb_list_open_bounties). ' +
      'Output is a hex box (x25519 + HKDF-SHA256 + XChaCha20-Poly1305) only the agent can open. Never put plaintext secrets in evidence or on-chain. Pure, no chain access.',
    inputSchema: {
      agentPubKey: hex32.describe('Agent x25519 public key (32 bytes hex).'),
      plaintext: z.string().describe('UTF-8 text to encrypt.'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ agentPubKey, plaintext }) => ({ box: encryptForAgent(agentPubKey as Hex, plaintext) })));

  // ---------------------------------------------------------------- writes
  server.registerTool('madb_post_bounty', {
    title: 'Post bounty (agent) — MOVES USDC',
    description:
      'Post a new bounty as the agent. MONEY AT RISK: pulls the full reward in USDC from the signer into escrow (approves the core first if needed). ' +
      'You get it back only via cancel (while Open), refundExpired (after openUntil, unclaimed), or a REFUND-mode reject. In BURN mode a reject burns the reward. ' +
      'On accept or verifier silence the worker is paid reward-fee+deposit (fee = core.feeBps() at post time, max 5%, locked per bounty). Preconditions: reward 1..1000 USDC; deposit >= max(1, 2% of reward) and <= reward; ' +
      'workWindow 3600..2592000 s; reviewWindow 43200..2592000 s; openUntilDays <= 180; verifier must be able to sign/settle. ' +
      'Workers avoid REFUND bounties verified by the agent itself. Without MADB_PRIVATE_KEY returns unsigned approve+post transactions.',
    inputSchema: {
      verifier: addr.describe('Address that will accept/reject (EOA, ERC-1271 wallet, or adapter contract).'),
      reward: usdcAmount,
      deposit: usdcAmount.optional().describe('Worker deposit in USDC decimal; default 10% of reward (v1 core floor max(1, 2%) applies below a $10 reward). Allowed up to 100% of reward. Higher = fewer low-effort claims.'),
      workWindowSeconds: z.number().int().describe('Time the worker has after claiming to submit (3600..2592000).'),
      reviewWindowSeconds: z.number().int().describe('Time the verifier has after submit; silence pays the worker (43200..2592000).'),
      openUntilDays: z.number().positive().max(180).describe('Days the bounty stays claimable.'),
      rejectMode: z.enum(['Burn', 'Refund']).optional().describe('Burn (default): reject burns reward+deposit. Refund: reject returns reward to agent, burns deposit.'),
      specHash: hex32.optional().describe('bytes32 spec hash; or pass spec instead.'),
      spec: z.unknown().optional().describe('Spec JSON (hashed with madb_hash_spec rules) if specHash not given.'),
      claimAuthorizer: addr.optional().describe('If set, this address must sign an EIP-712 Claim for each worker.'),
      encKey: z.string().regex(/^0x([0-9a-fA-F]{64})?$/).optional().describe('Agent x25519 public key for encrypted secrets.'),
      verifierInit: z.string().regex(/^0x([0-9a-fA-F]{2})*$/).optional().describe('ABI-encoded adapter config. When the verifier is an adapter contract, ALWAYS pass this so the adapter is configured atomically in the same tx (otherwise a worker can claim before configuration). See periphery/README.md for each adapter\'s encoding.'),
    },
    annotations: { destructiveHint: true },
  }, wrap(async (a) => {
    if (!a.specHash && a.spec === undefined) throw new Error('provide specHash or spec');
    const c = rt.client();
    const now = (await c.publicClient.getBlock()).timestamp;
    const reward = parseUsdc(a.reward);
    // Defect fix: publish the spec bytes in the post() calldata tail (MADBSPEC1 || exact UTF-8).
    // Without it the task text is unrecoverable by anyone, including the verifier.
    const specText = a.spec !== undefined ? specTextOf(a.spec) : undefined;
    const computed = specText !== undefined ? hashSpecExact(specText) : undefined;
    const specHash = (a.specHash ?? computed) as Hex | undefined;
    if (!specHash) throw new Error('specHash required when neither spec nor a computable hash is given');
    if (specText !== undefined && a.specHash && a.specHash.toLowerCase() !== computed!.toLowerCase()) {
      throw new Error(
        `specHash does not match the spec that would be published: got ${a.specHash}, exact-bytes hash is ${computed}. ` +
        'A calldata-published spec must be hashed with madb_hash_spec (exact mode) or hashSpecExact, or the specHash field must be omitted.',
      );
    }
    const p = {
      verifier: getAddress(a.verifier), reward,
      deposit: a.deposit !== undefined ? parseUsdc(a.deposit) : defaultDepositFor(reward),
      workWindow: a.workWindowSeconds, reviewWindow: a.reviewWindowSeconds,
      openUntil: now + BigInt(Math.floor(a.openUntilDays * 86400)),
      rejectMode: a.rejectMode ?? 'Burn', specHash: specHash!,
      claimAuthorizer: a.claimAuthorizer ? getAddress(a.claimAuthorizer) : undefined,
      encKey: (a.encKey ?? '0x') as Hex,
      verifierInit: (a.verifierInit ?? '0x') as Hex,
    } as const;
    if (!rt.signer) return unsigned([c.txs.approve(c.core, reward), c.txs.post(p, { specText })], {
      params: p,
      ...(specText !== undefined ? { specPublished: { bytes: new TextEncoder().encode(specText).length, hash: computed, convention: 'post calldata || ascii(MADBSPEC1) || utf8(spec)' } } : {}),
    });
    const r = await c.post(p, { specText });
    return {
      mode: 'sent', id: r.id, txHash: r.hash, params: p,
      ...(specText !== undefined ? { specPublished: { bytes: new TextEncoder().encode(specText).length, hash: computed, readableVia: 'madb_get_spec' } } : {}),
    };
  }));

  server.registerTool('madb_claim', {
    title: 'Claim bounty (worker) — MOVES USDC',
    description:
      'Claim an Open bounty as the worker. MONEY AT RISK: pulls the deposit in USDC from the signer (approves first if needed). ' +
      'The deposit BURNS if the verifier rejects or you miss the work window. You must submit before deadline = now + workWindow. ' +
      'ALWAYS run madb_check_bounty_safety first and refuse if safe=false (pass coreVersion: 1 for this v1 tool: ids collide with v2). Verify the spec you were given hashes to the on-chain specHash. ' +
      'If claimAuthorizer is set, pass authDeadline + authSig from the authorizer. Without MADB_PRIVATE_KEY returns unsigned approve+claim transactions.',
    inputSchema: {
      id: idSchema,
      authDeadline: z.union([z.string(), z.number()]).optional().describe('Claim authorization deadline (unix seconds), only if claimAuthorizer is set.'),
      authSig: z.string().regex(/^0x[0-9a-fA-F]*$/).optional().describe('EIP-712 Claim signature from claimAuthorizer.'),
    },
    annotations: { destructiveHint: true },
  }, wrap(async ({ id, authDeadline, authSig }) => {
    const c = rt.client();
    const b = await c.getBounty(bid(id));
    if (b.state !== 'Open') throw new Error(`bounty ${id} is ${b.state}, not Open`);
    const auth = authSig ? { deadline: BigInt(authDeadline ?? 0), sig: authSig as Hex } : undefined;
    if (!rt.signer)
      return unsigned([c.txs.approve(c.core, b.deposit), c.txs.claim(b.id, auth?.deadline, auth?.sig)], { depositUsdc: formatUsdc(b.deposit) });
    const r = await c.claim(b.id, auth);
    const after = await c.getBounty(b.id);
    return { mode: 'sent', txHash: r.hash, workDeadline: after.deadline, depositUsdc: formatUsdc(b.deposit) };
  }));

  server.registerTool('madb_submit', {
    title: 'Submit evidence (worker)',
    description:
      'Submit the evidence hash for a bounty you claimed. Only the worker, only while Claimed and before the work deadline. ' +
      'Starts the review window; if the verifier stays silent past it, anyone can pay you via madb_keeper_sweep. ' +
      'evidenceHash is bytes32 and cannot be changed after submit. PREFER the zero-hosting path: pass manifest (a JSON manifest of your ' +
      'deliverables, e.g. {"items":[{"name":"...","text":"<inline deliverable>"} or {"name":"...","uri":"https://...","sha256":"0x..."}]}); it is ' +
      'appended to the submit calldata after ascii(MADBEVID1) so the verifier reads it straight from the transaction (max 16 KB, public forever: ' +
      'no secrets). When you pass manifest without evidenceHash, evidenceHash is computed as keccak256(exact manifest bytes); you can also pass ' +
      'evidence alone (text/URI, hashed keccak256(utf8)) or both. Without MADB_PRIVATE_KEY returns an unsigned transaction.',
    inputSchema: {
      id: idSchema,
      evidenceHash: hex32.optional().describe('bytes32 evidence hash (or omit and pass manifest/evidence to have it computed).'),
      evidence: z.string().optional().describe('Alternatively, evidence text/URI; hashed as keccak256(utf8).'),
      manifest: z.string().optional().describe('Evidence manifest (JSON string, <= 16 KB) to publish in the submit calldata after MADBEVID1. Strongly preferred: it is the zero-hosting evidence path; evidenceHash defaults to keccak256(exact manifest bytes).'),
    },
    annotations: { destructiveHint: false },
  }, wrap(async ({ id, evidenceHash, evidence, manifest }) => {
    const c = rt.client();
    if (manifest !== undefined && new TextEncoder().encode(manifest).length > 16_384) {
      throw new Error(`manifest is too long (${new TextEncoder().encode(manifest).length} bytes; max 16384). Put long material behind a URI with a sha256 instead.`);
    }
    const h = (evidenceHash ?? (manifest !== undefined ? hashEvidence(manifest) : evidence !== undefined ? hashEvidence(evidence) : undefined)) as Hex | undefined;
    if (!h) throw new Error('provide evidenceHash, evidence, or manifest');
    if (!rt.signer) return unsigned([c.txs.submit(bid(id), h, { manifest })], { evidenceHash: h, ...(manifest !== undefined ? { manifestPublished: { bytes: new TextEncoder().encode(manifest).length } } : {}) });
    const r = await c.submit(bid(id), h, { manifest });
    const b = await c.getBounty(bid(id));
    return {
      mode: 'sent', txHash: r.hash, evidenceHash: h, reviewDeadline: b.deadline,
      ...(manifest !== undefined ? { manifestPublished: { bytes: new TextEncoder().encode(manifest).length, readableVia: 'madb_get_evidence' } } : {}),
    };
  }));

  server.registerTool('madb_settle', {
    title: 'Settle / verdict (verifier) — MOVES USDC',
    description:
      'Verifier verdict on a Submitted bounty. MONEY AT RISK and IRREVERSIBLE except as noted: accept pays the worker reward-fee+deposit at once (fee locked at post, max 5%). ' +
      'reject starts 24h cooling, then BURN mode burns reward+deposit (REFUND mode: reward back to agent, deposit burned). ' +
      'reverse (verifier only, during cooling) turns a reject into an accept. Judge strictly against the spec that hashes to specHash. ' +
      'mode=direct: signer must be the verifier and calls settle/reverse. mode=sign: signer (the verifier) returns an EIP-712 signature for anyone to relay. ' +
      'mode=relay: submit a verifier signature you were given (signer pays gas, needs no role). Without MADB_PRIVATE_KEY: direct/relay return an unsigned tx, ' +
      'sign returns the EIP-712 typed data for the host wallet to sign.',
    inputSchema: {
      id: idSchema,
      verdict: z.enum(['accept', 'reject', 'reverse']),
      mode: z.enum(['direct', 'sign', 'relay']).optional().describe('Default direct.'),
      signature: z.string().regex(/^0x[0-9a-fA-F]+$/).optional().describe('Verifier signature, required for mode=relay.'),
    },
    annotations: { destructiveHint: true },
  }, wrap(async ({ id, verdict, mode, signature }) => {
    const c = rt.client();
    const b = await c.getBounty(bid(id));
    const m = mode ?? 'direct';
    const isReverse = verdict === 'reverse';
    const accept = verdict === 'accept';
    const need = isReverse ? 'Rejected' : 'Submitted';
    if (b.state !== need) throw new Error(`bounty ${id} is ${b.state}; ${verdict} needs ${need}`);
    if (m === 'relay' && !signature) throw new Error('mode=relay needs signature');
    if (m === 'sign') {
      if (rt.signer) {
        const sig = isReverse ? await c.signReverse(b.id, b) : await c.signVerdict(b.id, accept, b);
        return { mode: 'signed', signer: rt.signer, verifier: b.verifier, signerIsVerifier: rt.signer === b.verifier, signature: sig };
      }
      const domain = await c.domain();
      const typedData = isReverse
        ? { domain, types: { Reverse: EIP712_TYPES.Reverse }, primaryType: 'Reverse', message: { id: b.id, worker: b.worker, evidenceHash: b.evidenceHash } }
        : { domain, types: { Verdict: EIP712_TYPES.Verdict }, primaryType: 'Verdict', message: { id: b.id, worker: b.worker, evidenceHash: b.evidenceHash, accept } };
      return { mode: 'unsigned-typed-data', note: 'Sign with eth_signTypedData_v4 from the verifier wallet, then call madb_settle mode=relay.', typedData };
    }
    const tx = m === 'relay'
      ? (isReverse ? c.txs.reverseWithSig(b.id, signature as Hex) : c.txs.settleWithSig(b.id, accept, signature as Hex))
      : (isReverse ? c.txs.reverse(b.id) : c.txs.settle(b.id, accept));
    if (!rt.signer) return unsigned([tx]);
    if (m === 'direct' && rt.signer !== b.verifier) throw new Error(`signer ${rt.signer} is not the verifier ${b.verifier}; use mode=sign on the verifier or mode=relay`);
    const r = m === 'relay'
      ? (isReverse ? await c.reverseWithSig(b.id, signature as Hex) : await c.settleWithSig(b.id, accept, signature as Hex))
      : (isReverse ? await c.reverse(b.id) : await c.settle(b.id, accept));
    const after = await c.getBounty(b.id);
    return { mode: 'sent', txHash: r.hash, state: after.state, deadline: after.deadline };
  }));

  server.registerTool('madb_keeper_sweep', {
    title: 'Keeper sweep (permissionless timeouts)',
    description:
      'Find bounties whose permissionless timeout has passed and (with a key) execute them: payOnTimeout (verifier silent -> worker paid), ' +
      'finalizeReject (cooling over -> burn/refund), reclaimAbandoned (work window missed -> deposit burned, bounty reopens), ' +
      'refundExpired (unclaimed past openUntil -> reward to agent). Anyone may call these; the caller only pays gas and receives nothing. ' +
      'dryRun=true (or no MADB_PRIVATE_KEY) only lists them / returns unsigned txs.',
    inputSchema: {
      ids: z.array(idSchema).optional().describe('Limit to these ids (default: all ids).'),
      dryRun: z.boolean().optional(),
    },
    annotations: { destructiveHint: true },
  }, wrap(async ({ ids, dryRun }) => {
    const c = rt.client();
    const list = ids?.map(bid);
    if (dryRun || !rt.signer) {
      const t = await c.findTimeouts({ ids: list });
      const txs = [
        ...t.payOnTimeout.map(c.txs.payOnTimeout), ...t.finalizeReject.map(c.txs.finalizeReject),
        ...t.reclaimAbandoned.map(c.txs.reclaimAbandoned), ...t.refundExpired.map(c.txs.refundExpired),
      ];
      return rt.signer ? { mode: 'dry-run', found: t, transactions: txs } : unsigned(txs, { found: t });
    }
    const r = await c.keeperSweep({ ids: list });
    return { mode: 'sent', ...r };
  }));

  server.registerTool('madb_withdraw', {
    title: 'Withdraw owed funds',
    description:
      'Withdraw USDC credited to you in owed[id][you] when a direct payout failed (e.g. your address was temporarily blocked by the token). ' +
      'Only needed after an Owed event; check with owedOnly=true first. Sends funds to the signer. Without MADB_PRIVATE_KEY returns an unsigned tx.',
    inputSchema: {
      id: idSchema,
      account: addr.optional().describe('Address to check (defaults to signer).'),
      owedOnly: z.boolean().optional().describe('Only report the owed amount; do not withdraw.'),
    },
    annotations: { destructiveHint: false },
  }, wrap(async ({ id, account, owedOnly }) => {
    const c = rt.client();
    const who = (account as Address | undefined) ?? rt.signer;
    const owed = who ? await c.owed(bid(id), getAddress(who)) : undefined;
    if (owedOnly) return { account: who, owed, owedUsdc: owed !== undefined ? formatUsdc(owed) : undefined };
    if (!rt.signer) return unsigned([c.txs.withdraw(bid(id))], { account: who, owed });
    if (!owed) throw new Error('nothing owed to signer for this bounty');
    const r = await c.withdraw(bid(id));
    return { mode: 'sent', txHash: r.hash, amountUsdc: formatUsdc(owed) };
  }));

  registerV2Tools(server, cfg);

  return { server, runtime: rt };
}
