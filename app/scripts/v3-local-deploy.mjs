#!/usr/bin/env node
// LOCAL ONLY. Deploys MADBountyCoreV3 + MockTokenV3 to a fresh Anvil on 127.0.0.1:8681 from the
// public Anvil dev account #0, then prints the pinned local config the app expects. Refuses any
// other chain id or RPC host. Uses the well-known Anvil test key (never a real credential).
// Usage: forge build && node scripts/v3-local-deploy.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createWalletClient, createPublicClient, http, keccak256, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

const RPC = 'http://127.0.0.1:8681';
const ANVIL_KEY_0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const transport = http(RPC);
const pub = createPublicClient({ transport, chain: foundry });
const chainId = await pub.getChainId();
if (chainId !== 31337) throw new Error(`refusing: chain ${chainId} is not local Anvil 31337`);
if (await pub.getBlockNumber() !== 0n) throw new Error('refusing: Anvil on 8681 is not fresh (block > 0)');
const account = privateKeyToAccount(ANVIL_KEY_0);
const wallet = createWalletClient({ transport, chain: foundry, account });
const artifact = (p) => JSON.parse(readFileSync(join(root, 'out', p), 'utf8'));
const tokenArt = artifact('MADBountyCoreV3.t.sol/MockTokenV3.json');
const coreArt = artifact('MADBountyCoreV3.sol/MADBountyCoreV3.json');
let hash = await wallet.deployContract({ abi: tokenArt.abi, bytecode: tokenArt.bytecode.object, args: [] });
let receipt = await pub.waitForTransactionReceipt({ hash });
const token = getAddress(receipt.contractAddress);
hash = await wallet.deployContract({ abi: coreArt.abi, bytecode: coreArt.bytecode.object, args: [token, account.address] });
receipt = await pub.waitForTransactionReceipt({ hash });
const core = getAddress(receipt.contractAddress);
const runtimeCodeHash = keccak256(await pub.getCode({ address: core }));
console.log(JSON.stringify({ chainId: 31337, rpcUrl: RPC, core, token, runtimeCodeHash }, null, 2));
