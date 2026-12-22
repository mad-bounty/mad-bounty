// v3 replay test harness: a fresh anvil on port 8651, MockTokenV3 + MADBountyCoreV3 from forge artifacts.
// Uses only local anvil accounts. No external RPC, no real keys.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import {
  createPublicClient, createTestClient, createWalletClient, http, getAddress,
  type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { REPO } from './anvil.js';

export const V3_PORT = 8651;

export const V3_KEYS = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  poster: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  worker: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  judge: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  closer: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  feeRecipient: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
  poster2: '0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6',
  worker2: '0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97',
} as const satisfies Record<string, Hex>;

export const V3_ADDR = Object.fromEntries(
  Object.entries(V3_KEYS).map(([k, v]) => [k, privateKeyToAccount(v).address]),
) as Record<keyof typeof V3_KEYS, Address>;

function artifact(rel: string): { abi: unknown[]; bytecode: Hex } {
  const p = join(REPO, 'out', rel);
  if (!existsSync(p)) throw new Error(`missing forge artifact ${p}; run \`forge build\` in ${REPO}`);
  const j = JSON.parse(readFileSync(p, 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object as Hex };
}

const tokenAbi = [
  { type: 'function', name: 'mint', stateMutability: 'nonpayable', inputs: [{ name: 'to', type: 'address' }, { name: 'a', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', inputs: [{ name: 's', type: 'address' }, { name: 'a', type: 'uint256' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const;

export interface ChainV3 {
  rpcUrl: string;
  proc: ChildProcess;
  chainId: number;
  core: Address;
  token: Address;
  publicClient: ReturnType<typeof createPublicClient>;
  testClient: ReturnType<typeof createTestClient>;
  wallet: (key: Hex) => ReturnType<typeof createWalletClient>;
  /** Next block timestamp for the next transaction. */
  setNext: (timestamp: bigint) => Promise<void>;
  blockTimestamp: () => Promise<bigint>;
  stop: () => Promise<void>;
}

/** Start a fresh anvil on 127.0.0.1:8651 and deploy the v3 core with MockTokenV3. */
const LOCK = join(tmpdir(), `mad-v3-replay-${V3_PORT}.lock`);
async function acquireLock(timeoutMs = 120_000): Promise<void> {
  const started = Date.now();
  for (;;) {
    try { mkdirSync(LOCK); return; } catch (e) {
      // stale lock (dead process): older than 2 minutes
      try { if (Date.now() - statSync(LOCK).mtimeMs > 120_000) { rmdirSync(LOCK); continue; } } catch { /* retry */ }
      if (Date.now() - started > timeoutMs) throw new Error(`v3 replay test lock ${LOCK} timed out`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

export async function startChainV3(): Promise<ChainV3> {
  // Tests in different files share port 8651, so they must run one at a time: take the lock first.
  await acquireLock();
  try {
    return await startChainV3Unlocked();
  } catch (e) {
    try { rmdirSync(LOCK); } catch { /* ignore */ }
    throw e;
  }
}

async function startChainV3Unlocked(): Promise<ChainV3> {
  // Refuse to run against a chain that is not ours and fresh.
  const rpcUrl = `http://127.0.0.1:${V3_PORT}`;
  const transport = http(rpcUrl);
  const publicClient = createPublicClient({ chain: foundry, transport, pollingInterval: 50 });
  let existing = -1n;
  try { existing = await createPublicClient({ chain: foundry, transport: http(rpcUrl, { timeout: 500 }) }).getBlockNumber({ cacheTime: 0 }); } catch { existing = -1n; }
  if (existing >= 0n) { try { rmdirSync(LOCK); } catch { /* ignore */ } throw new Error(`port ${V3_PORT} already has a chain at block ${existing}; refusing to share (stop it first)`); }

  const anvilBin = process.env.ANVIL_BIN ?? join(homedir(), '.foundry', 'bin', 'anvil');
  const proc = spawn(anvilBin, ['--port', String(V3_PORT), '--chain-id', '31337', '--silent'], { stdio: 'ignore' });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    try { await publicClient.getChainId(); ready = true; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  if (!ready) { proc.kill(); throw new Error('anvil on 8651 did not start'); }
  const testClient = createTestClient({ chain: foundry, mode: 'anvil', transport });
  const chainId = await publicClient.getChainId();
  const wallet = (key: Hex) => createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(key) });

  const deploy = async (rel: string, args: unknown[]) => {
    const a = artifact(rel);
    const hash = await wallet(V3_KEYS.deployer).deployContract({ abi: a.abi as never, bytecode: a.bytecode, args: args as never });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    if (!r.contractAddress) throw new Error(`deploy failed ${rel}`);
    return getAddress(r.contractAddress);
  };
  const token = await deploy('MADBountyCoreV3.t.sol/MockTokenV3.json', []);
  const core = await deploy('MADBountyCoreV3.sol/MADBountyCoreV3.json', [token, V3_ADDR.feeRecipient]);

  const setNext = async (timestamp: bigint) => { await testClient.setNextBlockTimestamp({ timestamp }); };
  const blockTimestamp = async () => (await publicClient.getBlock({ blockNumber: await publicClient.getBlockNumber({ cacheTime: 0 }) })).timestamp;

  const stop = async () => {
    proc.kill();
    await new Promise((r) => setTimeout(r, 200));
    try { rmdirSync(LOCK); } catch { /* ignore */ }
  };
  return { rpcUrl, proc, chainId, core, token, publicClient, testClient, wallet, setNext, blockTimestamp, stop };
}

export const TOKEN_ABI = tokenAbi;
