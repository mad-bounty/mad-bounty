/**
 * @mad-bounty/ai-sdk
 *
 * Vercel AI SDK tools for MAD Bounty — immutable dual-deposit escrow for agent work on Base.
 *
 * Read tools are safe for any agent with no wallet. Write tools return unsigned
 * transactions with `needsApproval: true`; nothing in this package signs, and no tool
 * accepts, reads or stores a private key or mnemonic.
 */
import {
  createReadTools,
  type ReadTools,
} from './read.js';
import {
  createWriteTools,
  type WriteTools,
} from './write.js';
import type { MadBountyToolOptions } from './options.js';
import { createV2ToolGroups, type MadBountyV2Options } from './v2/index.js';

export type { MadBountyToolOptions } from './options.js';
export {
  DEFAULT_RPC,
  DEFAULT_CORE,
  DEFAULT_USDC,
  DEFAULT_FROM_BLOCK,
  resolveClient,
  resolveFromBlock,
  jsonSafe,
} from './options.js';
export type { UnsignedTx } from './write.js';
export { createReadTools, createWriteTools };
export * from './v2/index.js';
export type { ReadTools, WriteTools };

/**
 * Returns every MAD Bounty tool for the Vercel AI SDK.
 *
 * ```ts
 * import { generateText, stepCountIs } from 'ai';
 * import { madBountyTools } from '@mad-bounty/ai-sdk';
 *
 * const result = await generateText({
 *   model,
 *   tools: madBountyTools(),
 *   stopWhen: stepCountIs(6),
 *   prompt: 'Find an open bounty worth at least 5 USDC and tell me what it asks for.',
 * });
 * ```
 *
 * Pass `{ readOnly: true }` to omit the write tools entirely — useful when the agent has
 * no signer, or when you want a browsing-only assistant.
 *
 * Pass `{ v2: { core, rpcUrl | publicClient } }` to add the MAD Bounty v2 tools (`*V2`: asset,
 * funder, referrer, batch, revisions) next to the unchanged v1 tools.
 */
export function madBountyTools(
  options: MadBountyToolOptions & { readOnly?: boolean; v2?: MadBountyV2Options } = {},
) {
  const { readOnly, v2, ...rest } = options;
  const read = createReadTools(rest);
  // v2 tools are opt-in: only when the caller names a v2 core. No v2 address ships until v2 is on mainnet.
  const g = v2 ? createV2ToolGroups({ v2 }) : undefined;
  if (readOnly) return { ...read, ...(g?.reads ?? {}) };
  const write = createWriteTools(rest);
  return { ...read, ...write, ...(g?.reads ?? {}), ...(g?.writes ?? {}) };
}

export default madBountyTools;
