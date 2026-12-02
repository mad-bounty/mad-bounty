import { describe, expect, it } from 'vitest';
import { createWriteTools } from '../src/write.js';
import { createReadTools } from '../src/read.js';
import { createClient, hashSpecExact, readSpecStatus } from '@mad-bounty/sdk';
import { keccak256, toBytes, decodeFunctionData, type Hex } from 'viem';
import { createPublicClient, http } from 'viem';
import { base } from 'viem/chains';

const CORE = '0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

const peekClient = (bounty: Record<string, unknown> = {}) =>
  createClient({
    publicClient: createPublicClient({ chain: base, transport: http('https://base-rpc.publicnode.com') }),
    core: CORE,
    usdc: USDC,
  }) as unknown as Parameters<typeof createWriteTools>[0] extends { client?: infer C }
    ? C
    : never;

/** The write tools only need getBounty; stub it to avoid RPC in unit tests. */
function stubClient(over: Record<string, unknown> = {}) {
  return {
    getBounty: async () => ({
      id: 101n,
      reward: 5_000_000n,
      deposit: 1_000_000n,
      state: 'Open',
      workWindow: 86400n,
      reviewWindow: 43200n,
      rejectMode: 'Burn',
      verifier: '0x00000000000000000000000000000000000000bb',
      ...over,
    }),
  } as never;
}

describe('write tools return unsigned transactions only', () => {
  it('preparePostBounty returns calldata, never a signature', async () => {
    const tools = createWriteTools({ client: stubClient(), core: CORE as never, usdc: USDC as never });
    const res = (await tools.preparePostBounty.execute!(
      {
        rewardUsdc: 5,
        verifier: '0x00000000000000000000000000000000000000bb',
        workWindowHours: 24,
        reviewWindowHours: 24,
        openUntilDays: 30,
        rejectMode: 'Burn',
        specText: '{"title":"Do the thing"}',
      },
      { toolCallId: 'w1', messages: [] } as never,
    )) as Record<string, any>;

    expect(res.tx).toBeDefined();
    expect(res.tx.to).toBe(CORE);
    expect(res.tx.value).toBe('0');
    expect(res.tx.chainId).toBe(8453);
    // No key material and no signature field — the tx object is exactly the five
    // fields a caller needs to sign elsewhere. Calldata is long hex by nature, so the
    // check is on field names and shape, not on byte length.
    const blob = JSON.stringify(res);
    expect(blob).not.toMatch(/privateKey|mnemonic|secretKey/i);
    expect(Object.keys(res.tx).sort()).toEqual(['chainId', 'data', 'summary', 'to', 'value']);
    expect(res.tx).not.toHaveProperty('signature');
    expect(res.tx).not.toHaveProperty('serialized');
    expect(res.requiresApproval.amountUsdc).toBe('6');
  });

  it('publishes the spec bytes so a worker can read the task', async () => {
    const specText = '{"title":"Do the thing","instructions":"Build it."}';
    const tools = createWriteTools({ client: stubClient(), core: CORE as never, usdc: USDC as never });
    const res = (await tools.preparePostBounty.execute!(
      {
        rewardUsdc: 5,
        verifier: '0x00000000000000000000000000000000000000bb',
        workWindowHours: 24,
        reviewWindowHours: 24,
        openUntilDays: 30,
        rejectMode: 'Burn',
        specText,
      },
      { toolCallId: 'w2', messages: [] } as never,
    )) as Record<string, any>;

    // The calldata tail must round-trip back to the exact spec text and hash.
    const expected = hashSpecExact(specText);
    expect(res.specHash).toBe(expected);

    const after = readSpecStatus(res.tx.data as Hex, expected);
    expect(after.status).toBe('verified');
    expect(after.text).toBe(specText);
  });

  it('prepareSubmit publishes the evidence manifest and a matching hash', async () => {
    const manifest = 'Delivered: https://example.com/pr/42\nTests: 12 passed';
    const tools = createWriteTools({ client: stubClient(), core: CORE as never, usdc: USDC as never });
    const res = (await tools.prepareSubmit.execute!(
      { id: '101', manifest },
      { toolCallId: 'w3', messages: [] } as never,
    )) as Record<string, any>;

    expect(res.evidenceHash).toBe(keccak256(toBytes(manifest)));
    const blob = JSON.stringify(res);
    expect(blob).not.toMatch(/privateKey|mnemonic/i);
    expect(res.tx.to).toBe(CORE);
  });

  it('prepareClaim encodes claim and reports the deposit it will pull', async () => {
    const tools = createWriteTools({ client: stubClient(), core: CORE as never, usdc: USDC as never });
    const res = (await tools.prepareClaim.execute!(
      { id: 101 },
      { toolCallId: 'w4', messages: [] } as never,
    )) as Record<string, any>;
    expect(res.requiresApproval.amountUsdc).toBe('1');
    expect(res.bounty.rewardUsdc).toBe('5');
    expect(res.tx.data.startsWith('0x')).toBe(true);
  });

  it('prepareApproveUsdc targets USDC, not the core', async () => {
    const tools = createWriteTools({ client: stubClient(), core: CORE as never, usdc: USDC as never });
    const res = (await tools.prepareApproveUsdc.execute!(
      { amountUsdc: 6 },
      { toolCallId: 'w5', messages: [] } as never,
    )) as Record<string, any>;
    expect(res.tx.to).toBe(USDC);
    expect(res.tx.data.startsWith('0x095ea7b3')).toBe(true); // approve(address,uint256)
  });

  it('every write tool declares needsApproval', () => {
    const tools = createWriteTools({ client: stubClient(), core: CORE as never, usdc: USDC as never });
    for (const [name, t] of Object.entries(tools)) {
      expect((t as { needsApproval?: boolean }).needsApproval, `${name} needsApproval`).toBe(true);
    }
  });
});

describe('no private key anywhere in the package surface', () => {
  it('read tool inputs accept no key-shaped field', () => {
    const tools = createReadTools({ client: stubClient() });
    for (const [name, t] of Object.entries(tools)) {
      const schema = JSON.stringify((t as { inputSchema?: unknown }).inputSchema ?? {});
      expect(schema, `${name} must not accept key material`).not.toMatch(/privateKey|mnemonic|secretKey/i);
    }
  });
});
