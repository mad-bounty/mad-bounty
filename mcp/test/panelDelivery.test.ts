// PanelVerifierV2 end-to-end: two agent MCP sessions (poster + worker) over stdio against local Anvil with
// the real MADBountyCoreV2, FeeRouter and PanelVerifierV2 forge artifacts. The panel is a 2-of-3 EIP-712
// signer set; its revision note is published in the relay calldata after MADBNOTE1 and the worker reads it
// back through madb_v2_get_bounty deliveryTx, resubmits, and a different 2-of-3 quorum resolves the bounty paid.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { privateKeyToAccount } from 'viem/accounts';
import {
  concatHex, encodeAbiParameters, encodeFunctionData, erc20Abi, keccak256, parseAbi, parseEventLogs,
  stringToHex, type Address, type Hex,
} from 'viem';
import { startChainV2, KEYS, type ChainV2 } from '../../sdk/test/anvilV2.js';
import { V2_CORE_ABI } from '../src/v2.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', 'dist', 'index.js');
const REPO = join(HERE, '..', '..');

const PANEL_ABI = parseAbi([
  'function requestRevision(uint256 id, bytes32 noteHash, address[] signers, bytes[] sigs)',
  'function resolve(uint256 id, bool accept, bytes32 noteHash, address[] signers, bytes[] sigs)',
  'function reviseDigest(uint256 id, address worker, bytes32 evidenceHash, uint8 round, bytes32 noteHash) view returns (bytes32)',
  'function currentVerdictDigest(uint256 id, bool accept, bytes32 noteHash) view returns (bytes32)',
  'function config(uint256 id) view returns (address[], uint8, address[], uint32)',
  'function isConfigured(uint256 id) view returns (bool)',
]);
const CORE_EVENTS = parseAbi([
  'event Submitted(uint256 indexed id, bytes32 evidenceHash, uint8 round, uint64 reviewDeadline)',
  'event RevisionRequested(uint256 indexed id, uint8 round, bytes32 noteHash, uint64 workDeadline)',
  'event Paid(uint256 indexed id, address indexed worker, uint256 toWorker, uint256 fee, uint8 resolvedBy)',
]);

const A = privateKeyToAccount(KEYS.agent).address;
const W = privateKeyToAccount(KEYS.worker).address;
// Three disposable anvil accounts form the panel; sorted ascending as PanelVerifierV2 requires.
const PANEL_KEYS = [KEYS.keeper, KEYS.verifier, KEYS.treasury]
  .map((key) => ({ key: key as Hex, address: privateKeyToAccount(key as Hex).address }))
  .sort((a, b) => (a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1));

let chain: ChainV2;
let panel: Address;
let agent: Client, worker: Client, panelReader: Client;
const clients: Client[] = [];
const lc = (x: unknown): unknown => (typeof x === 'string' ? x.toLowerCase() : Array.isArray(x) ? x.map(lc) : x);

async function connect(key?: Hex): Promise<Client> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '', MADB_RPC_URL: chain.rpcUrl, MADB_USDC: chain.usdc, MADB_CHAIN_ID: '31337',
    MADB_CORE_V2: chain.core, MADB_ROUTER_V2: chain.router,
  };
  if (key) env.MADB_PRIVATE_KEY = key;
  const transport = new StdioClientTransport({ command: process.execPath, args: [SERVER], env, stderr: 'ignore' });
  const c = new Client({ name: 'madb-panel-test', version: '0.0.0' });
  await c.connect(transport);
  clients.push(c);
  return c;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = r.content[0]?.text ?? '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

const sign = (key: Hex, digest: Hex) => privateKeyToAccount(key).sign({ hash: digest });
const usdcBalance = (who: Address) =>
  chain.publicClient.readContract({ address: chain.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [who] }) as Promise<bigint>;
const coreEvents = (logs: readonly { address: string; [k: string]: unknown }[]) =>
  parseEventLogs({ abi: CORE_EVENTS, logs: logs.filter((l) => l.address.toLowerCase() === chain.core.toLowerCase()) as never });

async function sendPanel(data: Hex) {
  const relayer = chain.wallet(KEYS.deployer);
  const hash = await relayer.sendTransaction({ to: panel, data, account: relayer.account!, chain: relayer.chain });
  return chain.publicClient.waitForTransactionReceipt({ hash });
}

beforeAll(async () => {
  chain = await startChainV2();
  await chain.mint(A, 10_000_000_000n);
  await chain.mint(W, 10_000_000_000n);

  const art = JSON.parse(readFileSync(join(REPO, 'out', 'PanelVerifierV2.sol', 'PanelVerifierV2.json'), 'utf8')) as {
    abi: unknown[]; bytecode: { object: Hex };
  };
  const deployer = chain.wallet(KEYS.deployer);
  const dh = await deployer.deployContract({
    abi: art.abi as never, bytecode: art.bytecode.object, args: [chain.core] as never,
    account: deployer.account!, chain: deployer.chain,
  });
  const dr = await chain.publicClient.waitForTransactionReceipt({ hash: dh });
  if (!dr.contractAddress) throw new Error('PanelVerifierV2 deploy failed');
  panel = dr.contractAddress;

  [agent, worker, panelReader] = await Promise.all([connect(KEYS.agent), connect(KEYS.worker), connect(PANEL_KEYS[0]!.key)]);
}, 120_000);

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  await chain?.stop();
});

describe('PanelVerifierV2 delivery workflow (two agents, real local contracts)', () => {
  it('post -> claim -> submit -> verifier reads -> panel revision (MADBNOTE1) -> worker reads -> resubmit -> panel resolve paid', async () => {
    const verifierInit = encodeAbiParameters(
      [{ type: 'address[]' }, { type: 'uint8' }, { type: 'address[]' }, { type: 'uint32' }],
      [PANEL_KEYS.map((k) => k.address), 2, [], 0],
    ) as Hex;
    const spec = { specVersion: 'madb-spec/1', title: 'Panel verifier delivery', instructions: 'Publish a public manifest with the run output.', acceptanceCriteria: ['manifest lists the passing run'] };

    // 1. Poster agent posts a bounty whose verifier is the deployed PanelVerifierV2 (2-of-3, no backups).
    const posted = await call(agent, 'madb_v2_post', {
      verifier: panel, verifierInit, reward: '10', workWindowSeconds: 3600, reviewWindowSeconds: 43200, openUntilDays: 3, spec,
    });
    expect(posted.mode).toBe('sent');
    expect(posted.specPublished).toBe(true);
    const id = posted.ids[0] as string;
    expect(id).toMatch(/^\d+$/);

    const cfg = await chain.publicClient.readContract({ address: panel, abi: PANEL_ABI, functionName: 'config', args: [BigInt(id)] });
    expect(lc(cfg)).toEqual(lc([PANEL_KEYS.map((k) => k.address), 2, [], 0]));
    expect(await chain.publicClient.readContract({ address: panel, abi: PANEL_ABI, functionName: 'isConfigured', args: [BigInt(id)] })).toBe(true);

    // 2. Worker agent sees a real adapter of this core and claims, locking the 1 USDC deposit.
    const vc = await call(worker, 'madb_v2_check_verifier', { id });
    expect(vc).toMatchObject({ kind: 'adapter', safe: true });
    expect(vc.verifier.toLowerCase()).toBe(panel.toLowerCase());
    const beforeClaim = await usdcBalance(W);
    expect((await call(worker, 'madb_v2_claim', { id })).mode).toBe('sent');
    const afterClaim = await usdcBalance(W);
    expect(beforeClaim - afterClaim).toBe(1_000_000n);

    // 3. Worker submits a public manifest in calldata (MADBEVID1) and the core logs Submitted(round 0).
    const m1 = JSON.stringify({ id, items: [{ name: 'report.txt', text: 'draft: tests not yet run' }] });
    const sub = await call(worker, 'madb_v2_submit', { id, manifest: m1 });
    expect(sub.mode).toBe('sent');
    const subRc = await chain.publicClient.getTransactionReceipt({ hash: sub.txHash });
    expect(subRc.status).toBe('success');
    const subEvents = coreEvents(subRc.logs);
    expect(subEvents.map((e) => e.eventName)).toEqual(['Submitted']);
    expect(subEvents[0]!.args).toMatchObject({ id: BigInt(id), evidenceHash: keccak256(stringToHex(m1)), round: 0 });

    // 4. A panel member (verifier) reads the untrusted public text straight from the MCP deliveryTx path.
    const read1 = await call(panelReader, 'madb_v2_get_bounty', { id, deliveryTx: sub.txHash });
    expect(read1).toMatchObject({ state: 'Submitted', round: 0 });
    expect(read1.delivery).toMatchObject({ event: 'Submitted', hash: sub.txHash, digest: keccak256(stringToHex(m1)), text: m1, untrusted: true });

    // 5. Panel requests a revision: 2-of-3 EIP-712 Revise signatures relayed through PanelVerifierV2, with the
    //    public note appended after MADBNOTE1 in the same calldata.
    const b1 = (await chain.publicClient.readContract({ address: chain.core, abi: V2_CORE_ABI, functionName: 'getBounty', args: [BigInt(id)] })) as any;
    expect(b1.worker.toLowerCase()).toBe(W.toLowerCase());
    const NOTE = 'Panel revision: attach the actual test output and cite the run.';
    const noteHash = keccak256(stringToHex(NOTE));
    const reviseDigest = await chain.publicClient.readContract({
      address: panel, abi: PANEL_ABI, functionName: 'reviseDigest', args: [BigInt(id), b1.worker, b1.evidenceHash, b1.round, noteHash],
    });
    const revSigners = [PANEL_KEYS[0]!, PANEL_KEYS[1]!];
    const revSigs = await Promise.all(revSigners.map((k) => sign(k.key, reviseDigest)));
    const revRc = await sendPanel(concatHex([
      encodeFunctionData({ abi: PANEL_ABI, functionName: 'requestRevision', args: [BigInt(id), noteHash, revSigners.map((k) => k.address), revSigs] }),
      stringToHex('MADBNOTE1' + NOTE),
    ]));
    expect(revRc.status).toBe('success');
    const revEvents = coreEvents(revRc.logs);
    expect(revEvents.map((e) => e.eventName)).toEqual(['RevisionRequested']);
    expect(revEvents[0]!.args).toMatchObject({ id: BigInt(id), round: 1, noteHash });

    // 6. Worker reads the panel note through MCP deliveryTx; the stale submission tx no longer matches the round.
    const revRead = await call(worker, 'madb_v2_get_bounty', { id, deliveryTx: revRc.transactionHash });
    expect(revRead).toMatchObject({ state: 'Claimed', round: 1 });
    expect(revRead.delivery).toMatchObject({ event: 'RevisionRequested', hash: revRc.transactionHash, digest: noteHash, text: NOTE, untrusted: true });
    await expect(call(worker, 'madb_v2_get_bounty', { id, deliveryTx: sub.txHash })).rejects.toThrow(/wrong bounty or round/);

    // 7. Worker resubmits the revised manifest in round 1; the panel reads it back via MCP.
    const m2 = JSON.stringify({ id, items: [{ name: 'report.txt', text: 'OK: panelDelivery.test.ts passed on local Anvil' }, { name: 'run.txt', text: 'npx vitest run test/panelDelivery.test.ts' }] });
    const sub2 = await call(worker, 'madb_v2_submit', { id, manifest: m2 });
    expect(sub2.mode).toBe('sent');
    const read2 = await call(panelReader, 'madb_v2_get_bounty', { id, deliveryTx: sub2.txHash });
    expect(read2).toMatchObject({ state: 'Submitted', round: 1 });
    expect(read2.delivery).toMatchObject({ event: 'Submitted', digest: keccak256(stringToHex(m2)), text: m2, untrusted: true });

    // 8. Panel accepts with a different 2-of-3 quorum. Signatures are bound to the noteHash and round: a
    //    mismatched noteHash is refused by the real contract before the valid relay lands.
    const note2 = 'Panel accepted: revised manifest verified.';
    const noteHash2 = keccak256(stringToHex(note2));
    const acceptDigest = await chain.publicClient.readContract({
      address: panel, abi: PANEL_ABI, functionName: 'currentVerdictDigest', args: [BigInt(id), true, noteHash2],
    });
    const resSigners = [PANEL_KEYS[1]!, PANEL_KEYS[2]!];
    const resSigs = await Promise.all(resSigners.map((k) => sign(k.key, acceptDigest)));
    await expect(chain.publicClient.simulateContract({
      address: panel, abi: PANEL_ABI, functionName: 'resolve',
      args: [BigInt(id), true, keccak256(stringToHex('different note')), resSigners.map((k) => k.address), resSigs],
      account: chain.wallet(KEYS.deployer).account!,
    })).rejects.toThrow();

    const beforePay = await usdcBalance(W);
    const payRc = await sendPanel(encodeFunctionData({
      abi: PANEL_ABI, functionName: 'resolve', args: [BigInt(id), true, noteHash2, resSigners.map((k) => k.address), resSigs],
    }));
    expect(payRc.status).toBe('success');
    const afterPay = await usdcBalance(W);
    expect(afterPay - beforePay).toBe(10_500_000n); // 10 USDC reward - 0.5 USDC fee + 1 USDC deposit
    const payEvents = coreEvents(payRc.logs);
    expect(payEvents.map((e) => e.eventName)).toEqual(['Paid']);
    expect(payEvents[0]!.args).toMatchObject({ id: BigInt(id), worker: W, toWorker: 10_500_000n, fee: 500_000n, resolvedBy: 1 });

    const paid = await call(worker, 'madb_v2_get_bounty', { id });
    expect(paid).toMatchObject({ state: 'Paid', resolvedBy: 'Verdict', feePaid: '500000', round: 1 });
  }, 120_000);
});
