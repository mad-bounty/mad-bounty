/**
 * MAD Bounty v2 tools (MADBountyCoreV2). Opt-in: they exist only when the caller passes a v2 core
 * address — this package never ships a v2 address until v2 is on mainnet (V2-SPEC §12.9).
 *
 * Write tools return UNSIGNED calldata with `needsApproval: true`. Nothing here holds, reads or derives
 * a private key. A separate funder (C7) gets EIP-712 typed data to sign in its own wallet.
 */
import { tool } from 'ai';
import { z } from 'zod';
import { classifyVerifierV2, hashSpecExact, probeVerifierV2 } from '@mad-bounty/sdk';
import {
  createPublicClient,
  http,
  keccak256,
  toBytes,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { madBountyCoreV2Abi } from './abi.js';
import {
  ASSET,
  ASSET_NAMES,
  EVIDENCE_MARKER,
  NOTE_MARKER,
  RESOLVED_BY_NAMES,
  SPEC_MARKER,
  STATE_NAMES_V2,
  V2,
  ZERO,
  appendTail,
  batchHashV2,
  buildParamsV2,
  encodeV2,
  formatUnitsPlain,
  fundPostTypedData,
  minDepositV2,
  noteHash,
  paramsHashV2,
  toUnits,
  type AssetName,
  type ParamsV2,
} from './encode.js';

export interface MadBountyV2Options {
  /** MADBountyCoreV2 address. Required — there is no default until v2 is deployed on mainnet. */
  core: Address;
  /** USDC address. Read from core.usdc() when omitted. */
  usdc?: Address;
  /** Chain id of the core. Read from the RPC when omitted. */
  chainId?: number;
  /** viem public client. Built from rpcUrl when omitted. */
  publicClient?: PublicClient;
  rpcUrl?: string;
}

export interface UnsignedTxV2 {
  to: Address;
  data: Hex;
  value: '0';
  chainId: number;
  summary: string;
}

/** Build log D-8: ~60 children fit a 2^24 per-tx gas cap; the real limit is measured on Base Sepolia (Phase 6). */
export const SAFE_BATCH = 60;

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 20-byte hex address');
const idIn = z.union([z.string(), z.number(), z.bigint()]).describe('Bounty id (decimal string, number or bigint)');
const assetIn = z.enum(ASSET_NAMES).describe('Escrow asset: USDC (default) or MAD (only once the core has MAD set)');
const amountIn = (what: string) => z.number().positive().describe(`${what}, in whole units of the bounty asset (USDC or MAD)`);

type BountyV2Raw = {
  agent: Address; reward: bigint; verifier: Address; deposit: bigint; claimAuthorizer: Address; openUntil: bigint;
  workWindow: number; worker: Address; reviewWindow: number; deadline: bigint; vault: Address; submittedAt: bigint;
  round: number; state: number; asset: number; extended: boolean; funder: Address; hardDeadline: bigint;
  everSubmitted: boolean; resolvedBy: number; reversed: boolean; referrer: Address; feePaid: bigint;
  evidenceHash: Hex; parentId: bigint; feeBps: number; reopenExtended: boolean;
};

function fail(msg: string): never {
  throw new Error(`MAD Bounty v2: ${msg}`);
}

function json(v: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));
}

export function createV2ToolGroups(options: { v2: MadBountyV2Options }) {
  const o = options?.v2;
  if (!o?.core || !/^0x[0-9a-fA-F]{40}$/.test(o.core)) fail('a v2 core address is required (options.v2.core); no default exists before mainnet');
  const core = o.core;
  const pc: PublicClient =
    o.publicClient ??
    (createPublicClient({
      chain: o.chainId === 8453 ? base : o.chainId === 84532 ? baseSepolia : undefined,
      transport: http(o.rpcUrl ?? fail('options.v2.publicClient or options.v2.rpcUrl is required')),
    }) as PublicClient);

  const read = <T>(functionName: string, args: readonly unknown[] = []) =>
    pc.readContract({ address: core, abi: madBountyCoreV2Abi, functionName: functionName as never, args: args as never }) as Promise<T>;
  let chainIdP: Promise<number> | undefined;
  const chainId = () => (o.chainId !== undefined ? Promise.resolve(o.chainId) : (chainIdP ??= pc.getChainId()));
  const now = async () => (await pc.getBlock()).timestamp;
  const assetToken = async (asset: AssetName): Promise<Address> => {
    if (asset === 'USDC') return o.usdc ?? (await read<Address>('usdc'));
    const mad = await read<Address>('mad');
    if (!mad || mad === ZERO) fail('MAD asset is not available: the core has no MAD token set yet (set once after token launch)');
    return mad;
  };
  const getB = (id: bigint) => read<BountyV2Raw>('getBounty', [id]);
  const tx = async (data: Hex, summary: string): Promise<UnsignedTxV2> => ({ to: core, data, value: '0', chainId: await chainId(), summary });

  /** Validate + build one Params (shared by single and batch post). */
  function childParams(
    a: { reward: number; deposit?: number; verifier: string; workWindowHours?: number; reviewWindowHours?: number; openUntilDays?: number; claimAuthorizer?: string; verifierInit?: string; encKey?: string },
    asset: AssetName, specHash: Hex, t: bigint, shared: { funder: Address; referrer: Address },
  ): ParamsV2 {
    const reward = toUnits(a.reward, asset);
    if (reward < V2.MIN_REWARD[asset] || reward > V2.MAX_REWARD[asset])
      fail(`reward out of range for ${asset}: ${formatUnitsPlain(V2.MIN_REWARD[asset], asset)}..${formatUnitsPlain(V2.MAX_REWARD[asset], asset)}`);
    const deposit = a.deposit !== undefined ? toUnits(a.deposit, asset) : minDepositV2(reward);
    if (deposit < minDepositV2(reward)) fail(`deposit must be at least 10% of the reward (${formatUnitsPlain(minDepositV2(reward), asset)} ${asset})`);
    if (deposit > reward) fail('deposit may not exceed the reward');
    const work = Math.round((a.workWindowHours ?? 24) * 3600);
    const review = Math.round((a.reviewWindowHours ?? 24) * 3600);
    const open = Math.round((a.openUntilDays ?? 30) * 86400);
    if (work < V2.MIN_WORK || work > V2.MAX_WORK) fail('work window must be 1h..30d');
    if (review < V2.MIN_REVIEW || review > V2.MAX_REVIEW) fail('review window must be 12h..30d');
    if (open <= 0 || open > V2.MAX_OPEN) fail('openUntil must be within 180 days');
    return buildParamsV2({
      verifier: a.verifier as Address,
      claimAuthorizer: (a.claimAuthorizer ?? ZERO) as Address,
      reward, deposit, workWindow: work, reviewWindow: review,
      openUntil: t + BigInt(open),
      specHash,
      encKey: (a.encKey ?? '0x') as Hex,
      verifierInit: (a.verifierInit ?? '0x') as Hex,
      asset: ASSET[asset],
      funder: shared.funder,
      referrer: shared.referrer,
      parentId: 0n,
    });
  }

  function sharedChecks(asset: AssetName, referrer: Address, funderOrPoster: Address | undefined, warnings: string[]) {
    if (asset === 'MAD' && referrer !== ZERO) fail('referrer is USDC-only; MAD bounties cannot name a referrer');
    if (referrer !== ZERO && funderOrPoster && referrer.toLowerCase() === funderOrPoster.toLowerCase())
      warnings.push('referrer equals the funder: the router pays no referral share in that case');
  }

  const childIn = {
    reward: amountIn('Reward paid to the worker on acceptance'),
    deposit: z.number().positive().optional().describe('Worker claim deposit; default and minimum is 10% of the reward, maximum the reward'),
    verifier: addr.describe('Verifier: poster EOA, rule-check adapter v2 or Panel v2 (must report this core)'),
    workWindowHours: z.number().positive().max(720).optional().describe('Work window in hours (1..720, default 24)'),
    reviewWindowHours: z.number().positive().max(720).optional().describe('Review window in hours (12..720, default 24)'),
    openUntilDays: z.number().positive().max(180).optional().describe('Days the bounty stays claimable (default 30)'),
    claimAuthorizer: addr.optional(),
    verifierInit: z.string().optional().describe('Adapter config bytes (required for v2 adapters)'),
    encKey: z.string().optional(),
  };
  const funderIn = {
    funder: addr.optional().describe('Address whose money is escrowed, if not the sender (C7). It signs FundPost typed data.'),
    poster: addr.optional().describe('Address that will send the tx (msg.sender). Required when funder is set.'),
    funderDeadline: z.number().int().optional().describe('Unix time the funder signature expires (default now + 1h)'),
    funderSignature: z.string().optional().describe('Funder EIP-712 FundPost signature; omit to receive the typed data to sign'),
  };

  // ------------------------------------------------------------------ reads

  const getBountyV2 = tool({
    description:
      'Read one bounty from the MAD Bounty v2 core: state, asset (USDC or MAD), reward, deposit, funder, referrer, ' +
      'revision round and revisions left, hard deadline, how it resolved (verdict/timeout/reverse), fee paid and batch parent.',
    inputSchema: z.object({ id: idIn }),
    execute: async ({ id }) => {
      const bid = BigInt(id as never);
      const [b, unbooked] = await Promise.all([getB(bid), read<bigint>('unbookedFee', [bid])]);
      const asset = (ASSET_NAMES[b.asset] ?? 'USDC') as AssetName;
      return json({
        coreVersion: '2', core, id: String(id), ...b,
        unbookedFee: unbooked,
        state: STATE_NAMES_V2[b.state] ?? String(b.state),
        asset,
        resolvedBy: RESOLVED_BY_NAMES[b.resolvedBy] ?? String(b.resolvedBy),
        rewardFormatted: formatUnitsPlain(b.reward, asset),
        depositFormatted: formatUnitsPlain(b.deposit, asset),
        feePaidFormatted: formatUnitsPlain(b.feePaid, asset),
        revisionsLeft: V2.MAX_REVISIONS - Number(b.round),
      });
    },
  });

  const getParentV2 = tool({
    description:
      'Read a v2 batch parent (postBatch label): funder, asset, child count, paid count, total and paid reward, ' +
      'shared referrer and spec hash, plus the child bounty ids. Each child settles independently.',
    inputSchema: z.object({ parentId: idIn }),
    execute: async ({ parentId }) => {
      const pid = BigInt(parentId as never);
      const [p, kids] = await Promise.all([
        read<{ funder: Address; asset: number; count: number; paidCount: number; totalReward: bigint; paidReward: bigint; specHash: Hex; referrer: Address; firstId: bigint }>('getParent', [pid]),
        read<readonly bigint[]>('childrenOf', [pid]),
      ]);
      const asset = (ASSET_NAMES[p.asset] ?? 'USDC') as AssetName;
      return json({
        coreVersion: '2', parentId: pid, ...p, asset,
        totalRewardFormatted: formatUnitsPlain(p.totalReward, asset),
        paidRewardFormatted: formatUnitsPlain(p.paidReward, asset),
        childIds: kids.map(String),
      });
    },
  });

  const getSpecV2 = tool({
    description:
      'Read the spec text a v2 bounty committed to, from its post transaction (pass the post tx hash; no log scan). ' +
      'Returns verified only when the published bytes hash to the on-chain spec hash.',
    inputSchema: z.object({ transactionHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/), specHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }),
    execute: async ({ transactionHash, specHash }) => {
      const { readSpecStatus } = await import('@mad-bounty/sdk');
      const t = await pc.getTransaction({ hash: transactionHash as Hex });
      const r = readSpecStatus(t.input, specHash as Hex);
      return json({ coreVersion: '2', ...r });
    },
  });

  // ------------------------------------------------------------------ writes

  const preparePostBountyV2 = tool({
    description:
      'Prepare an UNSIGNED v2 post: escrow a reward in USDC or MAD, name a verifier, optional referrer (USDC only, ' +
      '10% of the fee) and optional separate funder (returns FundPost typed data to sign first). Deposit defaults to ' +
      '10% of the reward. Every v2 reject burns reward + deposit. Calldata only; approve the asset to the core first.',
    inputSchema: z.object({
      ...childIn,
      asset: assetIn.optional(),
      specText: z.string().min(1).max(16000).describe('Exact task spec text, hashed and published in calldata'),
      referrer: addr.optional().describe('Integrator that earns 10% of the USDC fee on Paid (ignored if equal to the funder)'),
      ...funderIn,
    }),
    needsApproval: true,
    execute: async (a) => {
      const asset = (a.asset ?? 'USDC') as AssetName;
      const warnings: string[] = [];
      const referrer = (a.referrer ?? ZERO) as Address;
      const separate = a.funder !== undefined && (!a.poster || a.funder.toLowerCase() !== a.poster.toLowerCase());
      if (separate && !a.poster) fail('poster (the sending address) is required when funder is set');
      sharedChecks(asset, referrer, (a.funder ?? a.poster) as Address | undefined, warnings);
      const token = await assetToken(asset);
      const t = await now();
      const specHash = hashSpecExact(a.specText);
      const p = childParams(a, asset, specHash, t, { funder: (separate ? a.funder : ZERO) as Address, referrer });
      const approval = {
        token, spender: core, owner: (separate ? a.funder : a.poster) ?? null,
        amountRaw: p.reward.toString(), amount: formatUnitsPlain(p.reward, asset), asset,
        note: 'The funder escrows the reward only; the worker escrows the deposit when claiming.',
      };
      const base = { coreVersion: '2', specHash, paramsHash: paramsHashV2(p), params: p, requiresApproval: approval, warnings };
      const what = `${formatUnitsPlain(p.reward, asset)} ${asset} reward (worker deposit ${formatUnitsPlain(p.deposit, asset)})`;
      if (separate) {
        const deadline = BigInt(a.funderDeadline ?? Number(t) + 3600);
        if (!a.funderSignature) {
          const nonce = await read<bigint>('fundNonce', [a.funder]);
          const typedData = fundPostTypedData({ core, chainId: await chainId(), funder: a.funder as Address, poster: a.poster as Address, paramsHash: paramsHashV2(p), nonce, deadline });
          return json({ ...base, tx: null, needsFunderSignature: true, typedData,
            next: 'Have the funder sign typedData (eth_signTypedData_v4), then call this tool again with funderSignature and the same inputs.' });
        }
        const data = appendTail(encodeV2('postFor', [p, deadline, a.funderSignature as Hex]), SPEC_MARKER, a.specText);
        return json({ ...base, tx: await tx(data, `Post a v2 bounty funded by ${a.funder}: ${what}. Reject burns reward + deposit.`) });
      }
      const data = appendTail(encodeV2('post', [p]), SPEC_MARKER, a.specText);
      return json({ ...base, tx: await tx(data, `Post a v2 bounty: ${what}, verifier ${p.verifier}. Reject burns reward + deposit.`) });
    },
  });

  const preparePostBatchV2 = tool({
    description:
      'Prepare an UNSIGNED v2 postBatch: up to 150 child bounties in one tx under one parent label, one asset, one ' +
      'funder and one referrer. Children share the parent spec published in calldata; each settles on its own. ' +
      'The only route above the $1,000 per-bounty cap. Calldata only.',
    inputSchema: z.object({
      parentSpecText: z.string().min(1).max(16000).describe('Spec text shared by every child, hashed and published in calldata'),
      asset: assetIn.optional(),
      referrer: addr.optional(),
      children: z.array(z.object(childIn)).min(1).describe(`1..${V2.MAX_BATCH} children`),
      ...funderIn,
    }),
    needsApproval: true,
    execute: async (a) => {
      const asset = (a.asset ?? 'USDC') as AssetName;
      if (!a.children?.length || a.children.length > V2.MAX_BATCH) fail(`a batch holds 1..${V2.MAX_BATCH} children`);
      const warnings: string[] = [];
      const referrer = (a.referrer ?? ZERO) as Address;
      const separate = a.funder !== undefined && (!a.poster || a.funder.toLowerCase() !== a.poster.toLowerCase());
      if (separate && !a.poster) fail('poster (the sending address) is required when funder is set');
      sharedChecks(asset, referrer, (a.funder ?? a.poster) as Address | undefined, warnings);
      const token = await assetToken(asset);
      const t = await now();
      const specHash = hashSpecExact(a.parentSpecText);
      const kids = a.children.map((c) => childParams(c, asset, specHash, t, { funder: (separate ? a.funder : ZERO) as Address, referrer }));
      const total = kids.reduce((s, k) => s + k.reward, 0n);
      if (kids.length > SAFE_BATCH)
        warnings.push(`${kids.length} children: a 150-child batch measures ~36M gas; on a chain with a 2^24 per-tx gas cap (EIP-7825) split into batches of <= ${SAFE_BATCH}`);
      const ps = { specHash };
      const approval = { token, spender: core, owner: (separate ? a.funder : a.poster) ?? null, amountRaw: total.toString(), amount: formatUnitsPlain(total, asset), asset };
      const base = { coreVersion: '2', specHash, batchHash: batchHashV2(specHash, kids), childCount: kids.length, requiresApproval: approval, warnings };
      const what = `${kids.length} child bounties, ${formatUnitsPlain(total, asset)} ${asset} total reward`;
      if (separate) {
        const deadline = BigInt(a.funderDeadline ?? Number(t) + 3600);
        if (!a.funderSignature) {
          const nonce = await read<bigint>('fundNonce', [a.funder]);
          const typedData = fundPostTypedData({ core, chainId: await chainId(), funder: a.funder as Address, poster: a.poster as Address, paramsHash: batchHashV2(specHash, kids), nonce, deadline });
          return json({ ...base, tx: null, needsFunderSignature: true, typedData });
        }
        const data = appendTail(encodeV2('postBatchFor', [ps, kids, deadline, a.funderSignature as Hex]), SPEC_MARKER, a.parentSpecText);
        return json({ ...base, tx: await tx(data, `Post a v2 batch funded by ${a.funder}: ${what}.`) });
      }
      const data = appendTail(encodeV2('postBatch', [ps, kids]), SPEC_MARKER, a.parentSpecText);
      return json({ ...base, tx: await tx(data, `Post a v2 batch: ${what}.`) });
    },
  });

  const prepareApproveV2 = tool({
    description:
      'Prepare an UNSIGNED ERC-20 approval of the bounty asset (USDC or MAD) to the MAD Bounty v2 core. Posting pulls ' +
      'the reward and claiming pulls the deposit, so this must land first. Approve only what you need. Calldata only.',
    inputSchema: z.object({ amount: amountIn('Allowance to grant'), asset: assetIn.optional() }),
    needsApproval: true,
    execute: async ({ amount, asset: an }) => {
      const asset = (an ?? 'USDC') as AssetName;
      const token = await assetToken(asset);
      const raw = toUnits(amount, asset);
      const { encodeFunctionData, erc20Abi } = await import('viem');
      const data = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [core, raw] });
      return json({ coreVersion: '2', tx: { to: token, data, value: '0', chainId: await chainId(), summary: `Approve ${formatUnitsPlain(raw, asset)} ${asset} to the v2 core ${core}.` } });
    },
  });

  const prepareClaimV2 = tool({
    description:
      'Prepare an UNSIGNED v2 claim. Escrows the deposit (in the bounty asset) from your wallet and starts the work ' +
      'window; missing it burns the deposit and reopens the bounty. The verifier may request up to 3 revisions. Calldata only.',
    inputSchema: z.object({ id: idIn, deadline: z.number().optional(), signature: z.string().optional() }),
    needsApproval: true,
    execute: async ({ id, deadline, signature }) => {
      const bid = BigInt(id as never);
      const b = await getB(bid);
      if (STATE_NAMES_V2[b.state] !== 'Open') fail(`bounty #${bid} is ${STATE_NAMES_V2[b.state]}, not Open`);
      // AUD-2: a contract verifier that can never settle leaves only timeout/expiry; refuse before the deposit locks.
      const vc = classifyVerifierV2(await probeVerifierV2(pc, core, b.verifier));
      const danger = vc.warnings.filter((w) => w.severity === 'DANGER');
      if (danger.length) fail(`refusing to claim #${bid}: ${danger.map((w) => `${w.code}: ${w.message}`).join(' ')}`);
      const asset = (ASSET_NAMES[b.asset] ?? 'USDC') as AssetName;
      const token = await assetToken(asset);
      const data = encodeV2('claim', [bid, BigInt(deadline ?? 0), (signature ?? '0x') as Hex]);
      return json({
        coreVersion: '2',
        tx: await tx(data, `Claim v2 bounty #${bid}: escrow ${formatUnitsPlain(b.deposit, asset)} ${asset} deposit; reward ${formatUnitsPlain(b.reward, asset)} ${asset}.`),
        requiresApproval: { token, spender: core, amountRaw: b.deposit.toString(), amount: formatUnitsPlain(b.deposit, asset), asset },
      });
    },
  });

  const prepareSubmitV2 = tool({
    description:
      'Prepare an UNSIGNED v2 submit (first submission or a revision). The evidence hash is keccak256 of the manifest, ' +
      'which is appended to calldata so the verifier can read it. Starts the review clock; silence pays you. Calldata only.',
    inputSchema: z.object({ id: idIn, manifest: z.string().min(1).max(16384).describe('Public JSON object, permanently visible. No secrets.') }),
    needsApproval: true,
    execute: async ({ id, manifest }) => {
      const bid = BigInt(id as never);
      const obj = JSON.parse(manifest);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !Object.keys(obj).length ||
          ('id' in obj && String(obj.id) !== String(bid)) || toBytes(manifest).length > 16384) fail('Provide a public JSON object for this bounty (max 16384 bytes)');
      const evidenceHash = keccak256(toBytes(manifest));
      const data = appendTail(encodeV2('submit', [bid, evidenceHash]), EVIDENCE_MARKER, manifest);
      return json({ coreVersion: '2', evidenceHash, tx: await tx(data, `Submit work for v2 bounty #${bid} (evidence ${evidenceHash}).`) });
    },
  });

  const prepareRequestRevisionV2 = tool({
    description:
      'Verifier only: prepare an UNSIGNED v2 requestRevision. Sends submitted work back for a fix instead of burning it: ' +
      'the worker gets a fresh work window. Max 3 rounds per bounty, before the review deadline and within hardDeadline. ' +
      'The note is hashed on-chain and its text appended to calldata. Calldata only.',
    inputSchema: z.object({ id: idIn, note: z.string().min(1).max(4000).describe('What to fix (published in calldata)') }),
    needsApproval: true,
    execute: async ({ id, note }) => {
      const bid = BigInt(id as never);
      const [b, t] = await Promise.all([getB(bid), now()]);
      if (STATE_NAMES_V2[b.state] !== 'Submitted') fail(`revision needs a Submitted bounty; #${bid} is ${STATE_NAMES_V2[b.state]}`);
      if (Number(b.round) >= V2.MAX_REVISIONS) fail(`bounty #${bid} already used all 3 revision rounds`);
      if (t > b.deadline) fail('review deadline passed; a revision is no longer possible');
      if (t + BigInt(b.workWindow) > b.hardDeadline) fail('a fresh work window would end after the hardDeadline');
      const nh = noteHash(note);
      if (!note.trim() || toBytes(note).length > 2048) fail('Public note required (max 2048 bytes)');
      const data = appendTail(encodeV2('requestRevision', [bid, nh]), NOTE_MARKER, note);
      const round = Number(b.round) + 1;
      return json({
        coreVersion: '2', noteHash: nh, round, revisionsLeftAfter: V2.MAX_REVISIONS - round,
        tx: await tx(data, `Request revision ${round}/3 on v2 bounty #${bid}; worker gets a new ${b.workWindow}s work window.`),
      });
    },
  });

  const prepareSettleV2 = tool({
    description:
      'Verifier only: prepare an UNSIGNED v2 settle. Accept pays the worker reward - fee + deposit. Reject starts a 24h ' +
      'cooling window, then reward AND deposit BURN (v2 has no refund mode). Consider prepareRequestRevisionV2 first. Calldata only.',
    inputSchema: z.object({ id: idIn, accept: z.boolean(), note: z.string().max(4000).optional() }),
    needsApproval: true,
    execute: async ({ id, accept, note }) => {
      const bid = BigInt(id as never);
      const [b, t] = await Promise.all([getB(bid), now()]);
      if (STATE_NAMES_V2[b.state] !== 'Submitted') fail(`settle needs a Submitted bounty; #${bid} is ${STATE_NAMES_V2[b.state]}`);
      if (t > b.deadline) fail('review deadline passed; anyone can now call payOnTimeout');
      const asset = (ASSET_NAMES[b.asset] ?? 'USDC') as AssetName;
      const nh = noteHash(note);
      let data = encodeV2('settle', [bid, accept, nh]);
      if (note) data = appendTail(data, NOTE_MARKER, note);
      const fee = (b.reward * BigInt(b.feeBps)) / V2.BPS;
      const summary = accept
        ? `Accept v2 bounty #${bid}: worker receives ${formatUnitsPlain(b.reward - fee + b.deposit, asset)} ${asset}.`
        : `Reject v2 bounty #${bid}: after 24h cooling ${formatUnitsPlain(b.reward + b.deposit, asset)} ${asset} (reward + deposit) will burn. Only reverse() undoes it during cooling.`;
      return json({ coreVersion: '2', noteHash: nh, tx: await tx(data, summary) });
    },
  });

  const prepareReverseV2 = tool({
    description:
      'Verifier only: prepare an UNSIGNED v2 reverse of a reject during the 24h cooling window; pays the worker as an ' +
      'accept. The recovery path for an honest wrong reject. Calldata only.',
    inputSchema: z.object({ id: idIn, note: z.string().max(4000).optional() }),
    needsApproval: true,
    execute: async ({ id, note }) => {
      const bid = BigInt(id as never);
      let data = encodeV2('reverse', [bid, noteHash(note)]);
      if (note) data = appendTail(data, NOTE_MARKER, note);
      return json({ coreVersion: '2', tx: await tx(data, `Reverse the reject on v2 bounty #${bid}; the worker is paid.`) });
    },
  });

  const prepareBookFeeV2 = tool({
    description:
      'Anyone: prepare an UNSIGNED v2 bookFee(id). When the gas-capped fee hook fails at payout (e.g. a cold router ' +
      'with a referrer), the fee sits in unbookedFee[id] and referral/reserve are not credited until someone books it. ' +
      'Moves no funds from the caller. Calldata only.',
    inputSchema: z.object({ id: idIn }),
    needsApproval: true,
    execute: async ({ id }) => {
      const bid = BigInt(id as never);
      const unbooked = await read<bigint>('unbookedFee', [bid]);
      if (unbooked === 0n) fail(`bounty #${bid} has no unbooked fee`);
      return json({ coreVersion: '2', unbookedFee: unbooked,
        tx: await tx(encodeV2('bookFee', [bid]), `Book the ${formatUnitsPlain(unbooked, 'USDC')} USDC fee of v2 bounty #${bid} in the FeeRouter.`) });
    },
  });

  return {
    reads: { getBountyV2, getParentV2, getSpecV2 },
    writes: {
      preparePostBountyV2, preparePostBatchV2, prepareApproveV2, prepareClaimV2, prepareSubmitV2,
      prepareRequestRevisionV2, prepareSettleV2, prepareReverseV2, prepareBookFeeV2,
    },
  };
}

export type V2ToolGroups = ReturnType<typeof createV2ToolGroups>;

/** Every v2 tool (reads + unsigned-tx writes), flat. */
export function createV2Tools(options: { v2: MadBountyV2Options }) {
  const g = createV2ToolGroups(options);
  return { ...g.reads, ...g.writes };
}

/** v2 read tools only (no write tools at all). */
export function createV2ReadTools(options: { v2: MadBountyV2Options }) {
  return createV2ToolGroups(options).reads;
}

export type V2Tools = ReturnType<typeof createV2Tools>;