// Test harness (v2): anvil + MockUSDC + GenesisStub + FeeRouter + MADBountyCoreV2 from forge artifacts.
// Mirrors test/v2/CoreV2.t.sol _deploy(). Needs `forge build` in the repo root.
import type { ChildProcess } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  createPublicClient, createTestClient, createWalletClient, parseAbi,
  type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { KEYS as V1_KEYS, REPO, launchFreshAnvil, type StartOptions } from './anvil.js';

// Default anvil mnemonic keys (test only). `funder` is anvil account #6.
export const KEYS = {
  ...V1_KEYS,
  funder: '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e',
} as const satisfies Record<string, Hex>;

function artifact(rel: string): { abi: unknown[]; bytecode: Hex } {
  const p = join(REPO, 'out', rel);
  if (!existsSync(p)) throw new Error(`missing forge artifact ${p}; run \`forge build\` in ${REPO}`);
  const j = JSON.parse(readFileSync(p, 'utf8'));
  return { abi: j.abi, bytecode: j.bytecode.object as Hex };
}

const mockAbi = parseAbi([
  'function mint(address to, uint256 a)',
  'function setToken(address t)',
  'function setCore(address c)',
]);

export interface ChainV2 {
  rpcUrl: string;
  chainId: number;
  core: Address;
  router: Address;
  genesis: Address;
  usdc: Address;
  mad: Address;
  treasury: Address;
  ops: Address;
  proc: ChildProcess;
  publicClient: ReturnType<typeof createPublicClient>;
  testClient: ReturnType<typeof createTestClient>;
  wallet: (key: Hex) => ReturnType<typeof createWalletClient>;
  increaseTime: (seconds: number) => Promise<void>;
  mint: (to: Address, amount: bigint) => Promise<void>;
  mintMad: (to: Address, amount: bigint) => Promise<void>;
  stop: () => Promise<void>;
}

export async function startChainV2(opts: StartOptions = {}): Promise<ChainV2> {
  const { proc, rpcUrl, transport, publicClient, testClient } = await launchFreshAnvil({
    ...opts, extraArgs: ['--code-size-limit', '50000'], logName: (p) => `anvil-v2-${p}.log`,
  });
  // Determinism: decouple the chain clock from the wall clock. Without this anvil stamps each block with
  // max(parent+1, now), while eth_estimateGas runs on a pending block stamped "now"; a wall-clock second
  // ticking between estimate and mining changes block.timestamp-dependent SSTORE costs and the tx runs out
  // of the exact estimated gas (observed: v2 submit -> ReentrancySentryOOG). Every block is now parent+1s.
  await testClient.setBlockTimestampInterval({ interval: 1 });
  const wallet = (key: Hex) => createWalletClient({ chain: foundry, transport, account: privateKeyToAccount(key) });
  const deployer = wallet(KEYS.deployer);
  const treasury = privateKeyToAccount(KEYS.treasury).address; // feeAdmin
  const ops = privateKeyToAccount(KEYS.keeper).address;

  const deploy = async (rel: string, args: unknown[]) => {
    const a = artifact(rel);
    const hash = await deployer.deployContract({ abi: a.abi as never, bytecode: a.bytecode, args: args as never });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    if (!r.contractAddress) throw new Error(`deploy failed ${rel}`);
    return r.contractAddress;
  };
  const send = async (address: Address, functionName: 'setToken' | 'setCore', arg: Address) => {
    const hash = await deployer.writeContract({ address, abi: mockAbi, functionName, args: [arg] });
    await publicClient.waitForTransactionReceipt({ hash });
  };

  const usdc = await deploy('MADBountyCore.t.sol/MockUSDC.json', []);
  const mad = await deploy('CoreV2.t.sol/MockMAD.json', []);
  const genesis = await deploy('CoreV2.t.sol/GenesisStub.json', []);
  const router = await deploy('FeeRouter.sol/FeeRouter.json', [usdc, ops, [], genesis]);
  const core = await deploy('MADBountyCoreV2.sol/MADBountyCoreV2.json', [
    usdc, router, treasury, 'https://madbounty.org/manual/v2.txt', '0x' + '22'.repeat(32),
  ]);
  await send(router, 'setCore', core);
  await send(genesis, 'setToken', mad);

  const mintTo = async (token: Address, to: Address, amount: bigint) => {
    const hash = await deployer.writeContract({ address: token, abi: mockAbi, functionName: 'mint', args: [to, amount] });
    await publicClient.waitForTransactionReceipt({ hash });
  };

  return {
    rpcUrl, chainId: 31337, core, router, genesis, usdc, mad, treasury, ops, proc, publicClient, testClient, wallet,
    async increaseTime(seconds: number) {
      // Mine one block exactly `seconds` after the latest one (no wall-clock component).
      const { timestamp } = await publicClient.getBlock({ blockTag: 'latest' });
      await testClient.setNextBlockTimestamp({ timestamp: timestamp + BigInt(seconds) });
      await testClient.mine({ blocks: 1 });
    },
    mint: (to, amount) => mintTo(usdc, to, amount),
    mintMad: (to, amount) => mintTo(mad, to, amount),
    async stop() {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 50));
    },
  };
}
