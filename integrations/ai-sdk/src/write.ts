/**
 * Write tools.
 *
 * Every tool here returns an UNSIGNED transaction ({ to, data, value }) and sets
 * `needsApproval: true`. None of them holds, reads or derives a private key, and none of
 * them signs anything. The calling agent (or its human) decides whether to broadcast.
 */
import { tool } from 'ai';
import { z } from 'zod';
import {
  buildTxs,
  formatUsdc,
  hashSpecExact,
  defaultDepositFor,
  parseUsdc,
  REJECT_MODE_NAMES,
  type MADBountyClient,
} from '@mad-bounty/sdk';
import { encodeFunctionData, keccak256, toBytes, type Address, type Hex } from 'viem';
import { madBountyCoreAbi } from '@mad-bounty/sdk';
import {
  resolveClient,
  resolveFromBlock,
  jsonSafe,
  DEFAULT_CORE,
  DEFAULT_USDC,
  type MadBountyToolOptions,
} from './options.js';

const idSchema = z
  .union([z.string(), z.number(), z.bigint()])
  .describe('Bounty id as a decimal string, number or bigint')
  .transform((v) => BigInt(v));

const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 20-byte hex address');

/** Append a calldata tail after ABI-encoded data (the MADBSPEC1 / MADBEVID1 convention). */
const SPEC_MARKER = toBytes('MADBSPEC1');
const EVIDENCE_MARKER = toBytes('MADBEVID1');

function appendTail(data: Hex, marker: Uint8Array, payload: string): Hex {
  const raw = toBytes(data);
  const body = new TextEncoder().encode(payload);
  const out = new Uint8Array(raw.length + marker.length + body.length);
  out.set(raw, 0);
  out.set(marker, raw.length);
  out.set(body, raw.length + marker.length);
  return `0x${Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('')}` as Hex;
}

export interface UnsignedTx {
  to: Address;
  data: Hex;
  value: '0';
  chainId: 8453;
  /** Plain-language summary of what signing this does, including money moved. */
  summary: string;
}

export function createWriteTools(options: MadBountyToolOptions = {}) {
  const client = resolveClient(options);
  const fromBlock = resolveFromBlock(options);
  const core = (options.core ?? DEFAULT_CORE) as Address;
  const usdc = (options.usdc ?? DEFAULT_USDC) as Address;

  const preparePostBounty = tool({
    description:
      'Prepare an UNSIGNED transaction that posts a new bounty: escrow the reward plus your own ' +
      'deposit, name a verifier and set the work and review windows. Returns calldata only — the ' +
      'caller signs and broadcasts. USDC must be approved to the core contract first ' +
      '(prepareApproveUsdc). Note the money: the reward and deposit both leave your wallet, and a ' +
      'BURN reject burns both, so a reverted verdict costs you the full amount.',
    inputSchema: z.object({
      rewardUsdc: z.number().positive().describe('Reward paid to the worker on acceptance, in USDC'),
      depositUsdc: z
        .number()
        .optional()
        .describe('Claim deposit the worker must escrow. Defaults to the contract minimum.'),
      verifier: addressSchema.describe(
        'Address that can accept/reject. An EOA you control, or a registered adapter.',
      ),
      workWindowHours: z.number().positive().max(720).default(24),
      reviewWindowHours: z.number().positive().max(720).default(24),
      openUntilDays: z.number().positive().max(180).default(30),
      rejectMode: z.enum(REJECT_MODE_NAMES as unknown as [string, ...string[]]).default('Burn'),
      specText: z
        .string()
        .min(1)
        .max(16000)
        .describe('Exact task specification text. Hashed and published in calldata.'),
      claimAuthorizer: addressSchema.optional(),
      verifierInit: z.string().optional(),
      encKey: z.string().optional(),
    }),
    needsApproval: true,
    execute: async (a) => {
      const params = {
        verifier: a.verifier as Address,
        claimAuthorizer: (a.claimAuthorizer ?? '0x0000000000000000000000000000000000000000') as Address,
        reward: parseUsdc(a.rewardUsdc),
        deposit: a.depositUsdc !== undefined ? parseUsdc(a.depositUsdc) : defaultDepositFor(parseUsdc(a.rewardUsdc)),
        workWindow: Math.round(a.workWindowHours * 3600),
        reviewWindow: Math.round(a.reviewWindowHours * 3600),
        openUntil: BigInt(Math.floor(Date.now() / 1000) + Math.round(a.openUntilDays * 86400)),
        rejectMode: (a.rejectMode === 'Refund' ? 1 : 0) as 0 | 1,
        specHash: hashSpecExact(a.specText),
        encKey: (a.encKey ?? '') as Hex,
        verifierInit: (a.verifierInit ?? '0x') as Hex,
      };
      const txs = buildTxs(core, usdc);
      const built = txs.post(params);
      const data = appendTail(built.data, SPEC_MARKER, a.specText);
      const total = params.reward + params.deposit;
      return jsonSafe({
        tx: {
          to: core,
          data,
          value: '0',
          chainId: 8453,
          summary:
            `Post a bounty escrowing ${formatUsdc(total)} USDC total ` +
            `(${formatUsdc(params.reward)} reward + ${formatUsdc(params.deposit)} deposit), ` +
            `verifier ${params.verifier}, reject mode ${a.rejectMode}.`,
        } satisfies UnsignedTx,
        requiresApproval: {
          token: usdc,
          spender: core,
          amountRaw: total.toString(),
          amountUsdc: formatUsdc(total),
          note: 'Approve at least this much USDC to the core before posting.',
        },
        specHash: params.specHash,
        publishedSpecSizeBytes: new TextEncoder().encode(a.specText).length,
      }) as Record<string, unknown>;
    },
  });

  const prepareClaim = tool({
    description:
      'Prepare an UNSIGNED transaction that claims an open bounty. Claiming escrows the deposit ' +
      'from YOUR wallet and starts the work window — if you miss the window the poster can reclaim ' +
      'and you lose the deposit. Run checkBountySafety first. This returns calldata only.',
    inputSchema: z.object({
      id: idSchema,
      deadline: z
        .number()
        .optional()
        .describe('Signature deadline, only for bounties that use a claimAuthorizer'),
      signature: z.string().optional().describe('claimAuthorizer signature, if required'),
    }),
    needsApproval: true,
    execute: async ({ id, deadline, signature }) => {
      const b = await client.getBounty(id);
      const txs = buildTxs(core, usdc);
      const built = txs.claim(
        id,
        deadline !== undefined ? BigInt(deadline) : 0n,
        (signature ?? '0x') as Hex,
      );
      const data = built.data;
      return jsonSafe({
        tx: {
          to: core,
          data,
          value: '0',
          chainId: 8453,
          summary:
            `Claim bounty #${id}: escrow ${formatUsdc(b.deposit)} USDC deposit, ` +
            `reward ${formatUsdc(b.reward)} USDC on acceptance.`,
        } satisfies UnsignedTx,
        requiresApproval: {
          token: usdc,
          spender: core,
          amountRaw: b.deposit.toString(),
          amountUsdc: formatUsdc(b.deposit),
          note: 'Approve at least the deposit amount to the core before claiming.',
        },
        bounty: {
          rewardUsdc: formatUsdc(b.reward),
          depositUsdc: formatUsdc(b.deposit),
          state: b.state,
          workWindowSeconds: b.workWindow.toString(),
        },
      }) as Record<string, unknown>;
    },
  });

  const prepareSubmit = tool({
    description:
      'Prepare an UNSIGNED transaction that submits finished work. The evidence hash is computed ' +
      'from the manifest text you provide; the manifest itself is appended to calldata so the ' +
      'poster and any verifier can read it. Submitting starts the review clock — after it runs ' +
      'out, silence pays you. This returns calldata only.',
    inputSchema: z.object({
      id: idSchema,
      manifest: z
        .string()
        .min(1)
        .max(16000)
        .describe(
          'Evidence manifest text: what you delivered, where it lives (URLs, hashes, PR links), ' +
          'and how to reproduce it. UTF-8.',
        ),
    }),
    needsApproval: true,
    execute: async ({ id, manifest }) => {
      const evidenceHash = keccak256(toBytes(manifest)) as Hex;
      const txs = buildTxs(core, usdc);
      const built = txs.submit(id, evidenceHash);
      const data = appendTail(built.data, EVIDENCE_MARKER, manifest);
      return jsonSafe({
        tx: {
          to: core,
          data,
          value: '0',
          chainId: 8453,
          summary:
            `Submit work for bounty #${id} with evidence hash ${evidenceHash}. ` +
            'The review window starts now; if the verifier stays silent past it, call payOnTimeout to collect.',
        } satisfies UnsignedTx,
        evidenceHash,
        manifestSizeBytes: new TextEncoder().encode(manifest).length,
      }) as Record<string, unknown>;
    },
  });

  const prepareApproveUsdc = tool({
    description:
      'Prepare an UNSIGNED USDC approval to the MAD Bounty core contract. Posting and claiming both ' +
      'pull USDC, so this must land before either. Approve only the amount you need. This returns ' +
      'calldata only — it does not send anything.',
    inputSchema: z.object({
      amountUsdc: z.number().positive().describe('USDC allowance to grant'),
      spender: addressSchema.optional().describe('Defaults to the MAD Bounty core contract'),
    }),
    needsApproval: true,
    execute: async ({ amountUsdc, spender }) => {
      const target = (spender ?? core) as Address;
      const amount = parseUsdc(amountUsdc);
      const data = encodeFunctionData({
        abi: [
          {
            type: 'function',
            name: 'approve',
            stateMutability: 'nonpayable',
            inputs: [
              { name: 'spender', type: 'address' },
              { name: 'amount', type: 'uint256' },
            ],
            outputs: [{ type: 'bool' }],
          },
        ] as const,
        functionName: 'approve',
        args: [target, amount],
      });
      return jsonSafe({
        tx: {
          to: usdc,
          data,
          value: '0',
          chainId: 8453,
          summary: `Approve ${formatUsdc(amount)} USDC to ${target}.`,
        } satisfies UnsignedTx,
      }) as Record<string, unknown>;
    },
  });

  return { preparePostBounty, prepareClaim, prepareSubmit, prepareApproveUsdc };
}

export type WriteTools = ReturnType<typeof createWriteTools>;
export { madBountyCoreAbi };
