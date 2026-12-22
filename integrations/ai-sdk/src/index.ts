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
import { createV3ToolGroups, type MadBountyV3Options } from './v3/index.js';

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
export * from './v3/index.js';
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
 *
 * Pass `{ v3: { ...DEPLOYMENTS_V3[chainId], sender, publicClient | rpcUrl } }` to add the MAD Bounty v3
 * tools (`*V3`): list, terms, evidence/revisions replay, credit and unsigned plans for every action.
 * Protocol v3 is deployed on Base mainnet (8453) and Base Sepolia (84532); `DEPLOYMENTS_V3` in
 * `@mad-bounty/sdk` carries the verified core, token, runtime hash, fromBlock and fee recipient per
 * chain. The pins are still explicit: nothing is defaulted and an unknown chain has no record to
 * spread (there is no fallback). v3 tools need an SDK that exports `createClientV3` and
 * `DEPLOYMENTS_V3`; without one, only the opt-in v3 call fails and the v1/v2 tools keep working.
 */
export function madBountyTools(
  options: MadBountyToolOptions & { readOnly?: boolean; v2?: MadBountyV2Options; v3?: MadBountyV3Options } = {},
) {
  const { readOnly, v2, v3, ...rest } = options;
  const read = createReadTools(rest);
  // v2 tools are opt-in: only when the caller names a v2 core. No v2 address ships until v2 is on mainnet.
  const g = v2 ? createV2ToolGroups({ v2 }) : undefined;
  // v3 is opt-in too: it exists only when the host supplies explicit chain/core/token/runtime/sender pins.
  const g3 = v3 ? createV3ToolGroups({ v3 }) : undefined;
  if (readOnly) return { ...read, ...(g?.reads ?? {}), ...(g3?.reads ?? {}) };
  const write = createWriteTools(rest);
  return { ...read, ...write, ...(g?.reads ?? {}), ...(g?.writes ?? {}), ...(g3?.reads ?? {}), ...(g3?.writes ?? {}) };
}

export default madBountyTools;
