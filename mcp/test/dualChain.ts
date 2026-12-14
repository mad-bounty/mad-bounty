// Dual-core anvil harness for the safety-tool regression: ONE chain, BOTH cores, so bounty ids
// collide exactly as they do on Base mainnet (v1 nextId 47, v2 nextId 53). Builds the live-shaped
// layout the bug report describes: 46 bounties on v1 (id 43 Paid), 52 on v2 (all Open).
// Artifacts come from `forge build` at the repo root, same as sdk/test/anvil*.ts.
import { existsSync, readFileSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { createClient, createClientV2 } from '@mad-bounty/sdk';
import { createPublicClient, createWalletClient, http, erc20Abi, keccak256, parseAbi, stringToHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { KEYS, REPO, launchFreshAnvil } from '../../sdk/test/anvil.js';

export { KEYS, REPO };

export const A = privateKeyToAccount(KEYS.agent).address;
export const W = privateKeyToAccount(KEYS.worker).address;
export const V = privateKeyToAccount(KEYS.verifier).address;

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

export interface DualChain {
  rpcUrl: string;
  chainId: number;
  v1Core: Address;
  v2Core: Address;
  router: Address;
  usdc: Address;
  proc: ChildProcess;
  publicClient: ReturnType<typeof createPublicClient>;
  wc: (key: Hex) => ReturnType<typeof createWalletClient>;
  increaseTime: (seconds: number) => Promise<void>;
  stop: () => Promise<void>;
}

/** One anvil, one MockUSDC, v1 core + FeeRouter + v2 core wired to each other. */
export async function startDualChain(): Promise<DualChain> {
  const { proc, rpcUrl, transport, publicClient, testClient } = await launchFreshAnvil({
    extraArgs: ['--code-size-limit', '50000'], logName: (p) => `anvil-dual-${p}.log`,
  });
  // Determinism: every block is parent+1s (same rationale as sdk/test/anvil*.ts).
  await testClient.setBlockTimestampInterval({ interval: 1 });
  const wc = (key: Hex) => createWalletClient({ chain: foundry, transport: http(rpcUrl), account: privateKeyToAccount(key) });
  const deployer = wc(KEYS.deployer);

  const deploy = async (rel: string, args: unknown[]): Promise<Address> => {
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
  const v1Core = await deploy('MADBountyCore.sol/MADBountyCore.json', [
    usdc, privateKeyToAccount(KEYS.treasury).address, 'ipfs://test/llms.txt', '0x' + '11'.repeat(32),
  ]);
  const mad = await deploy('CoreV2.t.sol/MockMAD.json', []);
  const genesis = await deploy('CoreV2.t.sol/GenesisStub.json', []);
  const router = await deploy('FeeRouter.sol/FeeRouter.json', [usdc, privateKeyToAccount(KEYS.keeper).address, [], genesis]);
  const v2Core = await deploy('MADBountyCoreV2.sol/MADBountyCoreV2.json', [
    usdc, router, privateKeyToAccount(KEYS.treasury).address, 'https://madbounty.org/manual/v2.txt', '0x' + '22'.repeat(32),
  ]);
  await send(router, 'setCore', v2Core);
  await send(genesis, 'setToken', mad);

  return {
    rpcUrl, chainId: 31337, v1Core, v2Core, router, usdc, proc,
    publicClient: publicClient as never,
    wc: wc as never,
    async increaseTime(seconds: number) {
      const { timestamp } = await publicClient.getBlock({ blockTag: 'latest' });
      await testClient.setNextBlockTimestamp({ timestamp: timestamp + BigInt(seconds) });
      await testClient.mine({ blocks: 1 });
    },
    async stop() { proc.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 50)); },
  };
}

/** v1/v2 SDK clients on this chain, for seeding scenarios from a test. */
export function sdkClients(chain: DualChain) {
  return {
    v1: (key: Hex) => createClient({ publicClient: chain.publicClient as never, walletClient: chain.wc(key) as never, core: chain.v1Core, usdc: chain.usdc }),
    v2: (key: Hex) => createClientV2({ publicClient: chain.publicClient as never, walletClient: chain.wc(key) as never, core: chain.v2Core, usdc: chain.usdc, router: chain.router }),
  };
}

/**
 * Live-shaped id layout on one chain: 52 Open v2 bounties (ids 1..52) and 46 v1 bounties
 * (ids 1..46, id 43 Paid). That is the mainnet collision exactly: ids 1..46 exist on both
 * cores, 47..52 only on v2, and id 43 is Paid on v1 while Open on v2.
 */
export async function seedLiveShapedLayout(chain: DualChain): Promise<void> {
  const { publicClient, usdc, v1Core, v2Core, router } = chain;
  const now = (await publicClient.getBlock({ blockTag: 'latest' })).timestamp;
  const openUntil = now + 7n * 86400n;

  for (const to of [A, W]) {
    const h = await chain.wc(KEYS.deployer).writeContract({ address: usdc, abi: mockAbi, functionName: 'mint', args: [to, 10_000_000_000n] });
    await publicClient.waitForTransactionReceipt({ hash: h });
  }
  for (const owner of [KEYS.agent, KEYS.worker]) {
    for (const spender of [v1Core, v2Core]) {
      const h = await chain.wc(owner).writeContract({ address: usdc, abi: erc20Abi, functionName: 'approve', args: [spender, 2n ** 255n] });
      await publicClient.waitForTransactionReceipt({ hash: h });
    }
  }

  const v1 = createClient({ publicClient: publicClient as never, walletClient: chain.wc(KEYS.agent) as never, core: v1Core, usdc });
  const v2 = createClientV2({ publicClient: publicClient as never, walletClient: chain.wc(KEYS.agent) as never, core: v2Core, usdc, router });

  for (let i = 0; i < 52; i++) {
    await v2.post({
      verifier: V, reward: 2_000_000n, workWindow: 86400, reviewWindow: 43200,
      openUntil, specHash: keccak256(stringToHex(`v2-${i}`)),
    });
  }
  for (let i = 0; i < 46; i++) {
    await v1.post({
      verifier: V, reward: 2_000_000n, deposit: 1_000_000n, workWindow: 86400, reviewWindow: 43200,
      openUntil, specHash: keccak256(stringToHex(`v1-${i}`)),
    });
  }

  // v1 id 43 -> Paid (worker claims, submits, verifier accepts).
  const workerV1 = createClient({ publicClient: publicClient as never, walletClient: chain.wc(KEYS.worker) as never, core: v1Core, usdc });
  const verifierV1 = createClient({ publicClient: publicClient as never, walletClient: chain.wc(KEYS.verifier) as never, core: v1Core, usdc });
  await workerV1.claim(43n);
  await workerV1.submit(43n, keccak256(stringToHex('v1-43-evidence')));
  await verifierV1.settle(43n, true);
}
