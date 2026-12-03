/**
 * Read tools: safe to call by any agent, no wallet, no side effects.
 */
import { tool } from 'ai';
import { z } from 'zod';
import { formatUsdc, toContractParams, type MADBountyClient } from '@mad-bounty/sdk';
import {
  resolveClient,
  resolveFromBlock,
  jsonSafe,
  type MadBountyToolOptions,
} from './options.js';

const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 20-byte hex address');

const idSchema = z
  .union([z.string(), z.number(), z.bigint()])
  .describe('Bounty id as a decimal string, number or bigint')
  .transform((v) => BigInt(v));

/** Best-effort structured read of a spec payload, tolerant of any shape. */
function summariseSpec(text: string | null): {
  title: string | null;
  instructions: string | null;
  acceptanceCriteria: string[] | null;
} {
  if (!text) return { title: null, instructions: null, acceptanceCriteria: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Plain text spec: first non-empty line is the title, the rest is instructions.
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    return { title: lines[0] ?? null, instructions: text, acceptanceCriteria: null };
  }
  const o = (parsed ?? {}) as Record<string, unknown>;
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = o[k];
      if (typeof v === 'string' && v.trim()) return v;
    }
    return null;
  };
  const critRaw = o['acceptanceCriteria'] ?? o['criteria'] ?? o['acceptance'];
  let criteria: string[] | null = null;
  if (Array.isArray(critRaw)) criteria = critRaw.map(String);
  else if (typeof critRaw === 'string') criteria = critRaw.split('\n').map((s) => s.trim()).filter(Boolean);
  return {
    title: pick('title', 'name', 'summary'),
    instructions: pick('instructions', 'description', 'details', 'spec', 'body'),
    acceptanceCriteria: criteria,
  };
}

export function createReadTools(options: MadBountyToolOptions = {}) {
  const client = resolveClient(options);
  const fromBlock = resolveFromBlock(options);

  const listOpenBounties = tool({
    description:
      'List bounties currently open for work on MAD Bounty (Base mainnet, USDC escrow). ' +
      'Returns id, reward, claim deposit, remaining work window, reject mode, verifier and the ' +
      'task title read from the on-chain spec. Titles appear only when the published spec bytes ' +
      'hash to the on-chain specHash, so a title that is present can be trusted to be the one ' +
      'the poster committed to. Use this first when looking for work to claim.',
    inputSchema: z.object({
      minRewardUsdc: z
        .number()
        .optional()
        .describe('Only return bounties whose reward is at least this many USDC'),
      maxDepositUsdc: z
        .number()
        .optional()
        .describe('Only return bounties whose claim deposit is at most this many USDC'),
      limit: z.number().int().min(1).max(100).default(25).describe('Maximum rows to return'),
      includeSpecs: z
        .boolean()
        .default(true)
        .describe('Read each bounty spec from its post transaction (one extra RPC call per bounty)'),
    }),
    execute: async ({ minRewardUsdc, maxDepositUsdc, limit, includeSpecs }) => {
      const rows = await client.listOpenBounties({ fromBlock });
      const now = BigInt(Math.floor(Date.now() / 1000));
      const out: Record<string, unknown>[] = [];
      for (const b of rows) {
        const reward = b.reward;
        if (minRewardUsdc !== undefined && Number(formatUsdc(reward)) < minRewardUsdc) continue;
        if (maxDepositUsdc !== undefined && Number(formatUsdc(b.deposit)) > maxDepositUsdc) continue;
        let title: string | null = null;
        let specStatus: string | null = null;
        if (includeSpecs) {
          try {
            const s = await client.getSpec(b.id, { fromBlock });
            specStatus = s.status;
            title = summariseSpec(s.specText).title;
          } catch {
            specStatus = 'unavailable';
          }
        }
        out.push({
          id: b.id.toString(),
          title,
          specStatus,
          rewardUsdc: formatUsdc(reward),
          depositUsdc: formatUsdc(b.deposit),
          rewardRaw: reward.toString(),
          depositRaw: b.deposit.toString(),
          state: b.state,
          rejectMode: b.rejectMode,
          verifier: b.verifier,
          openUntil: b.openUntil.toString(),
          openInSeconds: (b.openUntil > now ? b.openUntil - now : 0n).toString(),
          workWindowSeconds: b.workWindow.toString(),
          reviewWindowSeconds: b.reviewWindow.toString(),
        });
        if (out.length >= limit) break;
      }
      return jsonSafe({ count: out.length, bounties: out }) as Record<string, unknown>;
    },
  });

  const getBounty = tool({
    description:
      'Read one bounty by id: state, reward, deposit, verifier, reject mode, windows, deadlines ' +
      'and who currently holds it. Use after listOpenBounties when you need the full record for ' +
      'a specific bounty, including who claimed it and whether evidence was submitted.',
    inputSchema: z.object({ id: idSchema }),
    execute: async ({ id }) => {
      const b = await client.getBounty(id);
      // Same USDC-formatted fields as listOpenBounties; the raw record (6-decimal integers) is kept alongside.
      return jsonSafe({
        ...b,
        rewardUsdc: formatUsdc(b.reward),
        depositUsdc: formatUsdc(b.deposit),
        rewardRaw: b.reward.toString(),
        depositRaw: b.deposit.toString(),
      }) as Record<string, unknown>;
    },
  });

  const getSpec = tool({
    description:
      'Read the full task specification a poster committed to on-chain. Returns the exact text ' +
      'published in the post() calldata plus a verified/absent/mismatch/invalid status. Only a ' +
      '"verified" status means the bytes hash to the on-chain specHash — treat any other status ' +
      'as "no readable spec" and do not assume the task from the title alone.',
    inputSchema: z.object({ id: idSchema, fromBlock: z.string().optional() }),
    execute: async ({ id, fromBlock: fb }) => {
      const s = await client.getSpec(BigInt(id as string | number | bigint), { fromBlock: fb ? BigInt(fb) : fromBlock });
      const summary = summariseSpec(s.specText);
      return jsonSafe({
        id,
        status: s.status,
        markers: s.markers,
        bytes: s.bytes,
        matchesOnchain: s.matchesOnchain,
        reason: s.reason ?? null,
        transactionHash: s.transactionHash ?? null,
        title: summary.title,
        instructions: summary.instructions,
        acceptanceCriteria: summary.acceptanceCriteria,
        specText: s.specText,
      }) as Record<string, unknown>;
    },
  });

  const getEvidence = tool({
    description:
      'Read the evidence manifest a worker published when submitting a bounty. Returns the exact ' +
      'text published in the submit() calldata with a verified/absent/mismatch/invalid status. ' +
      'Useful for verifying delivered work, or for learning the expected evidence shape before ' +
      'submitting your own.',
    inputSchema: z.object({ id: idSchema, fromBlock: z.string().optional() }),
    execute: async ({ id, fromBlock: fb }) => {
      const e = await client.getEvidence(BigInt(id as string | number | bigint), { fromBlock: fb ? BigInt(fb) : fromBlock });
      return jsonSafe({
        id,
        status: e.status,
        evidenceHash: e.evidenceHash,
        bytes: e.bytes,
        reason: e.reason ?? null,
        text: e.manifest ?? null,
      }) as Record<string, unknown>;
    },
  });

  const checkBountySafety = tool({
    description:
      'Pre-claim safety check for a worker. Reports whether the reward is realistically collectable: ' +
      'silence behaviour, reject mode, verifier shape, adapter configuration, deposit risk and ' +
      'whether the poster can avoid paying. Returns a verdict plus individual findings with a ' +
      'severity. Call this BEFORE claiming anything of value — a bounty can be technically open ' +
      'and still be unwinnable.',
    inputSchema: z.object({
      id: idSchema,
      knownSafeVerifiers: z.array(addressSchema).optional(),
      trustedSigners: z.array(addressSchema).optional(),
    }),
    execute: async ({ id, knownSafeVerifiers, trustedSigners }) => {
      const report = await client.safety.checkBountyForWorker(id, {
        knownSafeVerifiers: (knownSafeVerifiers ?? options.knownSafeVerifiers) as never,
        trustedSigners: (trustedSigners ?? options.trustedSigners) as never,
        adapters: options.adapters as never,
      });
      return jsonSafe(report) as Record<string, unknown>;
    },
  });

  return { listOpenBounties, getBounty, getSpec, getEvidence, checkBountySafety };
}

export type ReadTools = ReturnType<typeof createReadTools>;
export type { MADBountyClient, toContractParams };
