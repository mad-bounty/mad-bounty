// Loopback-only Anvil proof for scripts/v3-readback.mjs (port 8893). Never touches a public chain.
// Usage: forge build && node --test scripts/v3-readback.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(root, 'scripts', 'v3-readback.mjs');
const ARTIFACT = join(root, 'out', 'MADBountyCoreV3.sol', 'MADBountyCoreV3.json');
const TOKEN_ARTIFACT = join(root, 'out', 'MADBountyCoreV3.t.sol', 'MockTokenV3.json');
const PORT = 8893;
const RPC = `http://127.0.0.1:${PORT}`;
const ANVIL = process.env.ANVIL_BIN || join(process.env.HOME, '.foundry', 'bin', 'anvil');
const ANVIL_KEY_0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'; // public Foundry test key

function loadViem() {
  for (const base of [join(root, 'sdk', 'package.json'), join(root, 'package.json'), ...(process.env.MADB_V3_REQUIRE_FROM ? [process.env.MADB_V3_REQUIRE_FROM] : [])]) {
    try {
      const req = createRequire(pathToFileURL(base));
      return { ...req('viem'), accounts: req('viem/accounts'), chains: req('viem/chains') };
    } catch { /* next */ }
  }
  throw new Error('viem not found for the test harness');
}

let anvil = null;
let viem, pub, wallet, deploy;
let pin;

async function waitForRpc() {
  for (let i = 0; i < 100; i++) {
    try { await pub.getChainId(); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('anvil did not start on 8893');
}

let deployedBlock;
const coreDeployBlock = () => deployedBlock;

before(async () => {
  for (const f of [ARTIFACT, TOKEN_ARTIFACT]) if (!existsSync(f)) assert.fail(`missing ${f}; run forge build first`);
  viem = loadViem();
  const { createPublicClient, createWalletClient, http } = viem;
  const { privateKeyToAccount } = viem.accounts;
  const { foundry } = viem.chains;
  pub = createPublicClient({ transport: http(RPC, { retryCount: 0 }), chain: foundry });
  wallet = createWalletClient({ transport: http(RPC), chain: foundry, account: privateKeyToAccount(ANVIL_KEY_0) });
  anvil = spawn(ANVIL, ['--host', '127.0.0.1', '--port', String(PORT), '--chain-id', '31337', '--silent'], { stdio: 'ignore' });
  await waitForRpc();
  const tokenArt = JSON.parse(readFileSync(TOKEN_ARTIFACT, 'utf8'));
  const coreArt = JSON.parse(readFileSync(ARTIFACT, 'utf8'));
  let hash = await wallet.deployContract({ abi: tokenArt.abi, bytecode: tokenArt.bytecode.object, args: [] });
  let receipt = await pub.waitForTransactionReceipt({ hash });
  const token = viem.getAddress(receipt.contractAddress);
  hash = await wallet.deployContract({ abi: coreArt.abi, bytecode: coreArt.bytecode.object, args: [token, wallet.account.address] });
  receipt = await pub.waitForTransactionReceipt({ hash });
  deployedBlock = Number(receipt.blockNumber);
  const core = viem.getAddress(receipt.contractAddress);
  const code = await pub.getCode({ address: core });
  deploy = { core, token, feeRecipient: viem.getAddress(wallet.account.address), deployReceipt: hash, runtimeCodeHash: viem.keccak256(code) };
  pin = { ...deploy, chainId: 31337 };
});

after(() => { if (anvil) anvil.kill('SIGTERM'); });

function runCli(overrides = {}, extra = []) {
  const p = { ...pin, ...overrides };
  const argv = [CLI, '--rpc', RPC, '--chain-id', String(p.chainId), '--core', p.core, '--token', p.token, '--fee-recipient', p.feeRecipient, '--deploy-receipt', p.deployReceipt, '--runtime-code-hash', p.runtimeCodeHash, ...extra];
  const r = spawnSync(process.execPath, argv, { encoding: 'utf8', timeout: 60_000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* usage errors have no stdout JSON */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

test('correct pins: every check passes and JSON evidence is emitted', () => {
  const r = runCli();
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.schema, 'madbounty.v3.readback.v1');
  assert.equal(r.json.failed.length, 0);
  assert.ok(r.json.checks.length >= 25);
  const names = r.json.checks.map((c) => c.name);
  for (const n of ['chainId', 'deployReceipt.status', 'deployReceipt.contractAddress', 'runtime.matchesArtifactOutsideImmutables', 'getter.TOKEN', 'getter.FEE_RECIPIENT', 'canonicalHash.equalsPin', 'constant.VERSION', 'constant.RULE_EXACT_BYTES', 'readOnly.blockUnchanged']) assert.ok(names.includes(n), n);
  assert.equal(r.json.canonicalRuntimeHash, deploy.runtimeCodeHash);
  // fresh deployment: no bounty state, block unchanged => read-only
  assert.ok(r.json.checks.find((c) => c.name === 'state.nextIdZero').pass);
  assert.ok(r.json.checks.find((c) => c.name === 'readOnly.blockUnchanged').pass);
  assert.equal(r.json.blockNumber, r.json.blockNumberAfter);
});

test('wrong chain id pin fails and exits 1', () => {
  const r = runCli({ chainId: 8453 });
  assert.equal(r.status, 1);
  assert.equal(r.json.ok, false);
  assert.ok(r.json.failed.includes('chainId'));
});

test('wrong core pin fails', () => {
  const r = runCli({ core: '0x0000000000000000000000000000000000001234' });
  assert.equal(r.status, 1);
  assert.ok(r.json.failed.includes('deployReceipt.contractAddress'));
  assert.ok(r.json.failed.includes('core.hasCode'));
  assert.ok(r.json.failed.includes('runtime.lengthMatchesArtifact'));
});

test('wrong token pin fails getter.TOKEN and canonical hash', () => {
  const r = runCli({ token: '0x000000000000000000000000000000000000dEaD' });
  assert.equal(r.status, 1);
  assert.ok(r.json.failed.includes('getter.TOKEN'));
  assert.ok(r.json.failed.includes('canonicalHash.equalsPin'));
  assert.ok(r.json.failed.includes('runtime.immutableSlotsEqualGetters'));
});

test('wrong fee recipient pin fails getter.FEE_RECIPIENT', () => {
  const r = runCli({ feeRecipient: '0x000000000000000000000000000000000000dEaD' });
  assert.equal(r.status, 1);
  assert.ok(r.json.failed.includes('getter.FEE_RECIPIENT'));
  assert.ok(r.json.failed.includes('canonicalHash.equalsPin'));
});

test('wrong runtime hash pin fails canonicalHash.equalsPin', () => {
  const r = runCli({ runtimeCodeHash: `0x${'11'.repeat(32)}` });
  assert.equal(r.status, 1);
  assert.deepEqual(r.json.failed.filter((f) => f.startsWith('canonicalHash') || f === 'runtime.keccakEqualsPin').sort(), ['canonicalHash.equalsPin', 'runtime.keccakEqualsPin']);
});

test('wrong deploy receipt pin fails', () => {
  const r = runCli({ deployReceipt: `0x${'22'.repeat(32)}` });
  assert.equal(r.status, 1);
  assert.equal(r.json.ok, false);
  assert.ok(r.json.failed.some((f) => f === 'deployReceipt.status' || f === 'deployReceipt.contractAddress' || f === 'rpc'));
});

test('token deployed with a different fee recipient yields a different canonical hash', async () => {
  // Second deployment with fee recipient = account #1 must not match the pinned hash of #0.
  const { privateKeyToAccount } = viem.accounts;
  const { createWalletClient, http } = viem;
  const w2 = createWalletClient({ transport: http(RPC), chain: viem.chains.foundry, account: privateKeyToAccount(ANVIL_KEY_0) });
  const coreArt = JSON.parse(readFileSync(ARTIFACT, 'utf8'));
  const hash = await w2.deployContract({ abi: coreArt.abi, bytecode: coreArt.bytecode.object, args: [deploy.token, '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'] });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  const core2 = viem.getAddress(receipt.contractAddress);
  const code2 = await pub.getCode({ address: core2 });
  const r = runCli({ core: core2, deployReceipt: hash, runtimeCodeHash: viem.keccak256(code2), feeRecipient: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' });
  assert.equal(r.status, 0, r.stdout);
  assert.notEqual(viem.keccak256(code2), deploy.runtimeCodeHash, 'immutables change the runtime hash');
  // same core but reusing the first pin must fail the hash check
  const bad = runCli({ core: core2, deployReceipt: hash });
  assert.equal(bad.status, 1);
  // the pin says fee recipient #0, but the deployed runtime embeds #1: artifact+pin reconstruction must differ from chain bytes
  assert.ok(bad.json.failed.includes('canonicalHash.equalsArtifactWithPins'));
  assert.ok(bad.json.failed.includes('getter.FEE_RECIPIENT'));
});

test('refuses a non-loopback RPC without contacting it', () => {
  const r = spawnSync(process.execPath, [CLI, '--rpc', 'http://127.0.0.1.example.com:8893', '--chain-id', '31337', '--core', pin.core, '--token', pin.token, '--fee-recipient', pin.feeRecipient, '--deploy-receipt', pin.deployReceipt, '--runtime-code-hash', pin.runtimeCodeHash], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /refusing non-loopback/);
});

test('usage errors: missing pin, malformed hash, unknown flag', () => {
  const missing = spawnSync(process.execPath, [CLI, '--rpc', RPC, '--chain-id', '31337'], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /missing required/);
  const badHash = runCli({ deployReceipt: '0x1234' });
  assert.equal(badHash.status, 2);
  const badFlag = runCli({}, ['--broadcast']);
  assert.equal(badFlag.status, 2);
  assert.match(badFlag.stderr, /unknown flag/);
});

// ---- public-RPC guard: loopback-only by default, explicit opt-in plus block pins required
test('guard: non-loopback RPC is refused unless --allow-public-rpc is given, and the refusal happens before any request', () => {
  const base = ['--chain-id', '31337', '--core', pin.core, '--token', pin.token, '--fee-recipient', pin.feeRecipient, '--deploy-receipt', pin.deployReceipt, '--runtime-code-hash', pin.runtimeCodeHash];
  const plain = spawnSync(process.execPath, [CLI, '--rpc', 'http://127.0.0.1.example.com:8893', ...base], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(plain.status, 2);
  assert.match(plain.stderr, /refusing non-loopback/);
  assert.equal(plain.stdout, '', 'no JSON evidence is emitted for a refused RPC');
  // opt-in alone is not enough: block pins are still required
  const noPins = spawnSync(process.execPath, [CLI, '--rpc', 'http://127.0.0.1.example.com:8893', ...base, '--allow-public-rpc'], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(noPins.status, 2);
  assert.match(noPins.stderr, /refusing non-loopback/);
  assert.match(noPins.stderr, /--block-number and --block-hash/);
  // a block number without a hash is a usage error, not a request
  const onePin = spawnSync(process.execPath, [CLI, '--rpc', 'http://127.0.0.1.example.com:8893', ...base, '--allow-public-rpc', '--block-number', '1'], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(onePin.status, 2);
  assert.match(onePin.stderr, /must be given together/);
});

test('guard: malformed block pins and valued --allow-public-rpc are usage errors', () => {
  const badNum = runCli({}, ['--block-number', '-1', '--block-hash', `0x${'ab'.repeat(32)}`]);
  assert.equal(badNum.status, 2);
  assert.match(badNum.stderr, /--block-number must be a non-negative integer/);
  const badHash = runCli({}, ['--block-number', '1', '--block-hash', '0x1234']);
  assert.equal(badHash.status, 2);
  assert.match(badHash.stderr, /--block-hash must be a 32-byte hash/);
  const valued = runCli({}, ['--allow-public-rpc=true']);
  assert.equal(valued.status, 2);
  assert.match(valued.stderr, /takes no value/);
  const lone = runCli({}, ['--block-hash', `0x${'ab'.repeat(32)}`]);
  assert.equal(lone.status, 2);
  assert.match(lone.stderr, /must be given together/);
});

test('pinned block on loopback: correct number+hash passes with block checks and pinned reads', async () => {
  const blk = await pub.getBlock({ blockNumber: BigInt(coreDeployBlock()) });
  const r = runCli({}, ['--block-number', String(blk.number), '--block-hash', blk.hash]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.pins.blockNumber, String(blk.number));
  assert.equal(r.json.pins.blockHash, blk.hash.toLowerCase());
  assert.equal(r.json.blockNumber, String(blk.number));
  assert.equal(r.json.blockNumberAfter, String(blk.number));
  assert.equal(r.json.blockHashAfter, blk.hash.toLowerCase());
  const byName = Object.fromEntries(r.json.checks.map((c) => [c.name, c]));
  assert.equal(byName['block.hashMatchesPin'].pass, true);
  assert.equal(byName['readOnly.pinnedBlockHashUnchanged'].pass, true);
  assert.equal(byName['readOnly.onlyReadMethods'].pass, true);
  assert.equal(byName['readOnly.readsPinnedToBlock'].pass, true);
  assert.ok(byName['readOnly.readsPinnedToBlock'].detail.stateReads > 0);
  assert.equal(byName['readOnly.readsPinnedToBlock'].detail.offPin, 0);
  assert.equal(byName['deployReceipt.atOrBeforeBlockPin'].pass, true);
  // no unpinned head-number check on a pinned run
  assert.ok(!('readOnly.blockUnchanged' in byName));
  // every method that went on the wire is a read
  for (const m of r.json.methods) assert.match(m, /^eth_(chainId|blockNumber|getBlockByNumber|getCode|call|getTransactionReceipt|getTransactionByHash)$/);
});

test('pinned block: a mismatched block hash fails before any state is read', async () => {
  const blk = await pub.getBlock({ blockNumber: BigInt(coreDeployBlock()) });
  const wrongHash = `0x${'cd'.repeat(32)}`;
  const r = runCli({}, ['--block-number', String(blk.number), '--block-hash', wrongHash]);
  assert.equal(r.status, 1);
  assert.equal(r.json.ok, false);
  assert.ok(r.json.failed.includes('block.hashMatchesPin'));
  assert.ok(r.json.failed.includes('readOnly.pinnedBlockHashUnchanged'));
  assert.equal(r.json.checks.find((c) => c.name === 'block.hashMatchesPin').detail.expected, wrongHash);
  assert.equal(r.json.checks.find((c) => c.name === 'block.hashMatchesPin').detail.actual, blk.hash.toLowerCase());
  const names = r.json.checks.map((c) => c.name);
  // the pin check is first and nothing that reads state ran after it
  assert.equal(names[0], 'block.hashMatchesPin');
  for (const n of ['chainId', 'core.hasCode', 'getter.TOKEN', 'canonicalHash.equalsPin', 'readOnly.readsPinnedToBlock']) assert.ok(!names.includes(n), n);
  assert.deepEqual(r.json.methods, ['eth_getBlockByNumber']);
});

test('pinned block: a stale but valid block (before the deploy) fails the bytecode check at that block', async () => {
  const genesis = await pub.getBlock({ blockNumber: 0n });
  const before = runCli({}, ['--block-number', '0', '--block-hash', genesis.hash]);
  // the pin itself is valid, so the run proceeds and reads state at block 0: no core code there
  assert.equal(before.status, 1);
  assert.equal(before.json.checks.find((c) => c.name === 'block.hashMatchesPin').pass, true);
  assert.ok(before.json.failed.includes('core.hasCode'));
  assert.ok(before.json.failed.includes('token.hasCode'));
  assert.equal(before.json.checks.find((c) => c.name === 'core.hasCode').detail.bytes, 0);
  // same number, wrong hash: rejected before any state read
  const mismatched = runCli({}, ['--block-number', String(coreDeployBlock()), '--block-hash', `0x${'00'.repeat(32)}`]);
  assert.equal(mismatched.status, 1);
  assert.ok(mismatched.json.failed.includes('block.hashMatchesPin'));
  assert.ok(!mismatched.json.failed.includes('core.hasCode'));
  // a block number past the head: the node answers null, so the pin fails cleanly
  const blk = await pub.getBlock({ blockNumber: BigInt(coreDeployBlock()) });
  const future = runCli({}, ['--block-number', '99999999', '--block-hash', blk.hash]);
  assert.equal(future.status, 1);
  assert.equal(future.json.ok, false);
  assert.ok(future.json.failed.includes('block.hashMatchesPin'));
  assert.equal(future.json.checks.find((c) => c.name === 'block.hashMatchesPin').detail.actual, null);
});
