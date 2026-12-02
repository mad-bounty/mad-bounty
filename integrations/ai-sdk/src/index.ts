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
 */
export function madBountyTools(
  options: MadBountyToolOptions & { readOnly?: boolean } = {},
) {
  const { readOnly, ...rest } = options;
  const read = createReadTools(rest);
  if (readOnly) return { ...read };
  const write = createWriteTools(rest);
  return { ...read, ...write };
}

export default madBountyTools;
