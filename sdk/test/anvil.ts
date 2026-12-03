// Test harness: start anvil on a random port, deploy MockUSDC + MADBountyCore from forge artifacts.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, existsSync, openSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import {
  createPublicClient, createTestClient, createWalletClient, http, parseAbi,
  type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

export const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// Default anvil mnemonic keys (test only).
export const KEYS = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  agent: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  worker: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  verifier: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  keeper: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  treasury: '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
} as const satisfies Record<string, Hex>;

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a ? a.port : 0;
      s.close(() => res(port));
    });
    s.on('error', rej);
  });
}

function artifact(rel: string): { abi: unknown[]; bytecode: Hex } {
  const p = join(REPO, 'out', rel);
  if (!existsSync(p)) throw new Error(`missing forge artifact ${p}; run \`forge build\` in ${REPO}`);
  const j = JSON.parse(readFileSync(p, 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object as Hex };
}

export const mockUsdcAbi = parseAbi([
  'function mint(address to, uint256 a)',
  'function blacklist(address a)',
  'function balanceOf(address) view returns (uint256)',
]);

export interface Chain {
  rpcUrl: string;
  chainId: number;
  core: Address;
  usdc: Address;
  treasury: Address;
  proc: ChildProcess;
  publicClient: ReturnType<typeof createPublicClient>;
  testClient: ReturnType<typeof createTestClient>;
  wallet: (key: Hex) => ReturnType<typeof createWalletClient>;
  increaseTime: (seconds: number) => Promise<void>;
  mint: (to: Address, amount: bigint) => Promise<void>;
  stop: () => Promise<void>;
}

export interface StartOptions {
  /** Test seam: pick the port for each launch attempt (default: OS-assigned free port). */
  selectPort?: () => Promise<number>;
  /** Max launch attempts before giving up (default 6). */
  attempts?: number;
}

export interface Launched {
  port: number;
  proc: ChildProcess;
  rpcUrl: string;
  transport: ReturnType<typeof http>;
  publicClient: ReturnType<typeof createPublicClient>;
  testClient: ReturnType<typeof createTestClient>;
}

/**
 * Spawn anvil on a fresh port and return only once it is provably OUR fresh chain.
 * freePort() releases the port before anvil binds it, so two parallel harnesses can pick the same one:
 * the loser's anvil exits (EADDRINUSE) while its RPC polls reach the winner. Such an attempt (process exited,
 * or the chain answering is not at block 0) is killed and retried on a new port; a chain is never shared.
 */
export async function launchFreshAnvil(o: StartOptions & {
  extraArgs?: string[]; logName: (port: number) => string;
}): Promise<Launched> {
  const anvilBin = process.env.ANVIL_BIN ?? join(homedir(), '.foundry', 'bin', 'anvil');
  const logDir = process.env.MADB_ANVIL_LOG_DIR; // debug: keep anvil's own tx/revert log per chain
  const attempts = o.attempts ?? 6;
  const pick = o.selectPort ?? freePort;
  let last = 'no attempt';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const port = await pick();
    const proc = spawn(anvilBin,
      ['--port', String(port), '--chain-id', '31337', ...(o.extraArgs ?? []), ...(logDir ? [] : ['--silent'])],
      { stdio: logDir ? ['ignore', openSync(join(logDir, o.logName(port)), 'w'), 'inherit'] : 'ignore' });
    let exited = false;
    proc.once('exit', () => { exited = true; });
    const rpcUrl = `http://127.0.0.1:${port}`;
    const transport = http(rpcUrl);
    const publicClient = createPublicClient({ chain: foundry, transport, pollingInterval: 50 });
    const testClient = createTestClient({ chain: foundry, mode: 'anvil', transport });
    let ready = false;
    for (let i = 0; i <= 100 && !exited; i++) {
      try { await publicClient.getChainId(); ready = true; break; } catch (e) {
        last = `anvil did not start: ${(e as Error).message}`;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // A loser of the bind race exits almost immediately; give that exit a moment to land before judging.
    if (ready) await new Promise((r) => setTimeout(r, 150));
    const fresh = ready && !exited && proc.exitCode === null
      && (await publicClient.getBlockNumber({ cacheTime: 0 }).catch(() => -1n)) === 0n;
    if (fresh) return { port, proc, rpcUrl, transport, publicClient, testClient };
    last = `anvil port collision on ${port}: chain is not fresh (exitCode=${proc.exitCode}, ready=${ready})`;
    proc.kill();
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${last} (gave up after ${attempts} attempts)`);
}

export async function startChain(opts: StartOptions = {}): Promise<Chain> {
  const { port: _port, proc, rpcUrl, transport, publicClient, testClient } =
    await launchFreshAnvil({ ...opts, logName: (p) => `anvil-v1-${p}.log` });
  // Determinism: decouple the chain clock from the wall clock. Without this anvil stamps each block with
  // max(parent+1, now), while eth_estimateGas runs on a pending block stamped "now"; a wall-clock second
  // ticking between estimate and mining changes block.timestamp-dependent SSTORE costs and the tx runs out
  // of the exact estimated gas (observed: v2 submit -> ReentrancySentryOOG). Every block is now parent+1s.
  await testClient.setBlockTimestampInterval({ interval: 1 });
  const wallet = (key: Hex) => createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(key) });
  const deployer = wallet(KEYS.deployer);
  const treasury = privateKeyToAccount(KEYS.treasury).address;

  const deploy = async (rel: string, args: unknown[]) => {
    const a = artifact(rel);
    const hash = await deployer.deployContract({ abi: a.abi as never, bytecode: a.bytecode, args: args as never });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    if (!r.contractAddress) throw new Error(`deploy failed ${rel}`);
    return r.contractAddress;
  };
  const usdc = await deploy('MADBountyCore.t.sol/MockUSDC.json', []);
  const core = await deploy('MADBountyCore.sol/MADBountyCore.json', [
    usdc, treasury, 'ipfs://test/llms.txt', '0x' + '11'.repeat(32),
  ]);

  return {
    rpcUrl, chainId: 31337, core, usdc, treasury, proc, publicClient, testClient, wallet,
    async increaseTime(seconds: number) {
      // Mine one block exactly `seconds` after the latest one (no wall-clock component).
      const { timestamp } = await publicClient.getBlock({ blockTag: 'latest' });
      await testClient.setNextBlockTimestamp({ timestamp: timestamp + BigInt(seconds) });
      await testClient.mine({ blocks: 1 });
    },
    async mint(to: Address, amount: bigint) {
      const hash = await deployer.writeContract({ address: usdc, abi: mockUsdcAbi, functionName: 'mint', args: [to, amount] });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    async stop() {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 50));
    },
  };
}
