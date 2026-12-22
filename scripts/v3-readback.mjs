#!/usr/bin/env node
// Read-only post-deployment verification for MADBountyCoreV3.
// Loopback (Anvil) by default. A public chain is only contacted with --allow-public-rpc plus
// explicit --block-number and --block-hash pins: the block hash is verified through
// eth_getBlockByNumber, every state read (eth_getCode, eth_call) is pinned to that block, and
// any other block hash fails the run before state is read. The transport only admits read
// eth_* methods, so a write cannot be issued.
// Compares a deployed core against the compiled Foundry artifact (out/MADBountyCoreV3.sol/
// MADBountyCoreV3.json): runtime bytes with immutable references masked, immutable values read
// back through the contract's own getters (TOKEN, FEE_RECIPIENT), the deploy receipt, the
// canonical runtime hash (artifact with immutables inserted from the pins), and the public
// constants. Never signs, never sends a transaction; only eth_* read calls are issued.
//
// Usage: node scripts/v3-readback.mjs --rpc http://127.0.0.1:8893 --chain-id 31337 \
//   --core 0x.. --token 0x.. --fee-recipient 0x.. --deploy-receipt 0x.. --runtime-code-hash 0x.. \
//   [--artifact out/MADBountyCoreV3.sol/MADBountyCoreV3.json] \
//   [--block-number N --block-hash 0x..] [--allow-public-rpc]
// Exit 0: all checks passed (stdout JSON, ok:true). Exit 1: a check failed (stdout JSON, ok:false).
// Exit 2: usage error (stderr one line).
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function usage(msg) {
  process.stderr.write(`v3-readback: ${msg}\n`);
  process.exit(2);
}

// ---- viem resolution: sdk/node_modules, repo node_modules, or explicit MADB_V3_REQUIRE_FROM
async function loadViem() {
  const bases = [
    join(root, 'sdk', 'package.json'),
    join(root, 'package.json'),
    ...(process.env.MADB_V3_REQUIRE_FROM ? [process.env.MADB_V3_REQUIRE_FROM] : []),
  ];
  for (const base of bases) {
    try {
      const req = createRequire(pathToFileURL(isAbsolute(base) ? base : join(root, base)));
      return req('viem');
    } catch { /* try next */ }
  }
  usage('viem not found (install sdk deps or set MADB_V3_REQUIRE_FROM=/abs/package.json)');
}

// ---- argument parsing: every pin is explicit, nothing is defaulted except the artifact path
const FLAGS = ['rpc', 'chain-id', 'core', 'token', 'fee-recipient', 'deploy-receipt', 'runtime-code-hash', 'artifact', 'block-number', 'block-hash', 'allow-public-rpc'];
const BOOL_FLAGS = new Set(['allow-public-rpc']);
const REQUIRED = FLAGS.filter((f) => f !== 'artifact' && f !== 'block-number' && f !== 'block-hash' && !BOOL_FLAGS.has(f));
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) usage(`unexpected argument ${a}`);
    let key = a.slice(2);
    let val;
    const eq = key.indexOf('=');
    if (eq >= 0) { val = key.slice(eq + 1); key = key.slice(0, eq); }
    if (!FLAGS.includes(key)) usage(`unknown flag --${key}`);
    if (key in out) usage(`duplicate flag --${key}`);
    if (BOOL_FLAGS.has(key)) {
      if (eq >= 0) usage(`--${key} takes no value`);
      out[key] = true;
      continue;
    }
    if (eq < 0) { val = argv[++i]; if (val === undefined) usage(`--${key} needs a value`); }
    out[key] = val;
  }
  for (const f of REQUIRED) if (!out[f]) usage(`missing required --${f}`);
  return out;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const ZERO_ADDRESS = `0x${'0'.repeat(40)}`;

function isLoopbackRpc(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  return LOOPBACK.has(u.hostname.toLowerCase());
}

// ---- expected public constants, taken from the compiled contract's own declared values
const EXPECTED_CONSTANTS = {
  VERSION: '3.0.0',
  NAME: 'MAD Bounty v3',
  BPS: 10_000n,
  FEE_DIVISOR: 20n,
  MIN_WINDOW: 24n * 60n * 60n,
  MAX_WINDOW: 30n * 24n * 60n * 60n,
  MAX_OPEN: 30n * 24n * 60n * 60n,
  COOLING: 24n * 60n * 60n,
  MAX_REVISIONS: 3n,
  MAX_SPEC_BYTES: 2048n,
  MAX_BODY_BYTES: 2048n,
  MAX_REF_BYTES: 256n,
  MAX_ENC_REF_BYTES: 256n,
  MAX_FEEDBACK_BYTES: 512n,
  BURN: '0x000000000000000000000000000000000000dEaD',
};
const FORBIDDEN_ABI_NAMES = ['owner', 'upgradeTo', 'upgradeToAndCall', 'renounceOwnership', 'transferOwnership', 'pause', 'unpause', 'setFeeRecipient', 'sweep', 'withdrawAll'];

function words(hex) {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = [];
  for (let i = 0; i + 64 <= h.length; i += 64) out.push(h.slice(i, i + 64));
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const rpc = args.rpc;
  const chainIdPin = Number(args['chain-id']);
  if (!/^\d+$/.test(args['chain-id']) || !Number.isSafeInteger(chainIdPin) || chainIdPin <= 0) usage('--chain-id must be a positive integer');
  for (const k of ['core', 'token', 'fee-recipient']) if (!ADDR_RE.test(args[k])) usage(`--${k} must be a 20-byte address`);
  if (!HASH_RE.test(args['deploy-receipt'])) usage('--deploy-receipt must be a 32-byte transaction hash');
  if (!HASH_RE.test(args['runtime-code-hash'])) usage('--runtime-code-hash must be a 32-byte hash');
  const artifactPath = args.artifact ? (isAbsolute(args.artifact) ? args.artifact : join(process.cwd(), args.artifact)) : join(root, 'out', 'MADBountyCoreV3.sol', 'MADBountyCoreV3.json');
  if (!existsSync(artifactPath)) usage(`artifact not found: ${artifactPath}`);
  const allowPublic = !!args['allow-public-rpc'];
  const loopback = isLoopbackRpc(rpc);
  if (!loopback && !allowPublic) usage(`refusing non-loopback RPC ${rpc}: this verifier only targets 127.0.0.1/localhost/[::1]; pass --allow-public-rpc with --block-number and --block-hash to verify a public chain`);
  const hasNum = args['block-number'] !== undefined;
  const hasHash = args['block-hash'] !== undefined;
  if (hasNum !== hasHash) usage('--block-number and --block-hash must be given together');
  let blockNumberPin = null;
  let blockHashPin = null;
  if (hasNum) {
    if (!/^\d+$/.test(args['block-number']) || !Number.isSafeInteger(Number(args['block-number']))) usage('--block-number must be a non-negative integer');
    if (!HASH_RE.test(args['block-hash'])) usage('--block-hash must be a 32-byte hash');
    blockNumberPin = BigInt(args['block-number']);
    blockHashPin = args['block-hash'].toLowerCase();
  }
  if (!loopback && blockNumberPin === null) usage(`refusing non-loopback RPC ${rpc}: --allow-public-rpc requires explicit --block-number and --block-hash pins`);
  return { args, rpc, chainIdPin, artifactPath, allowPublic, loopback, blockNumberPin, blockHashPin };
}

const { args, rpc, chainIdPin, artifactPath, allowPublic, loopback, blockNumberPin, blockHashPin } = main();
const viem = await loadViem();
const { createPublicClient, http, keccak256, getAddress, encodeFunctionData, decodeFunctionResult, parseAbi, toHex, padHex } = viem;

// Read-only methods only. The transport rejects anything else before it reaches the network,
// so a transaction, account or signing method cannot be issued.
const READ_METHODS = ['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call', 'eth_getTransactionReceipt', 'eth_getTransactionByHash'];
// Every JSON-RPC request actually put on the wire, recorded by the transport's onFetchRequest hook.
const sentRequests = [];
function noteMethods(init) {
  try {
    const body = JSON.parse(init.body);
    for (const req of Array.isArray(body) ? body : [body]) sentRequests.push({ method: req.method, params: req.params });
  } catch { sentRequests.push({ method: '<unparsed>', params: null }); }
}

const checks = [];
function check(name, pass, detail) {
  checks.push({ name, pass: !!pass, ...(detail !== undefined ? { detail } : {}) });
}

let artifact;
try {
  artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
  if (!artifact.abi || !artifact.deployedBytecode || !artifact.deployedBytecode.object) throw new Error('missing abi/deployedBytecode');
} catch (e) {
  usage(`cannot load artifact ${artifactPath}: ${e.message}`);
}

const abi = artifact.abi;
const norm = (a) => getAddress(a);
const pinCore = norm(args.core);
const pinToken = norm(args.token);
const pinFee = norm(args['fee-recipient']);
const pinHash = args['runtime-code-hash'].toLowerCase();

const client = createPublicClient({
  transport: http(rpc, {
    retryCount: 0,
    methods: { include: READ_METHODS },
    onFetchRequest: (_request, init) => { noteMethods(init); },
  }),
});

let failure = null;
async function run(pinned) {
  // Reads are pinned to the pinned block whenever --block-number/--block-hash are given;
  // without pins (loopback only) they read the node's head, as before.
  const at = pinned ? { blockNumber: blockNumberPin } : {};
  // ---- 1. chain
  const chainId = Number(await client.getChainId());
  check('chainId', chainId === chainIdPin, { expected: chainIdPin, actual: chainId });

  // ---- 2. artifact sanity: no link refs, no privileged surface
  const linkRefs = artifact.deployedBytecode.linkReferences || {};
  check('artifact.noLinkReferences', Object.keys(linkRefs).length === 0, Object.keys(linkRefs));
  const fnNames = new Set(abi.filter((x) => x.type === 'function').map((x) => x.name));
  const forbidden = FORBIDDEN_ABI_NAMES.filter((n) => fnNames.has(n));
  check('artifact.noOwnerOrUpgradeSurface', forbidden.length === 0, forbidden);
  const immutableRefs = artifact.deployedBytecode.immutableReferences || {};
  const refs = Object.values(immutableRefs).flat().map((r) => ({ start: r.start, length: r.length })).sort((a, b) => a.start - b.start);
  check('artifact.hasImmutableRefs', refs.length > 0 && refs.every((r) => r.length === 32), { count: refs.length });

  // ---- 3. deploy receipt
  const receipt = await client.getTransactionReceipt({ hash: args['deploy-receipt'] });
  check('deployReceipt.status', receipt.status === 'success', receipt.status);
  check('deployReceipt.contractAddress', receipt.contractAddress && norm(receipt.contractAddress) === pinCore, { expected: pinCore, actual: receipt.contractAddress });
  if (pinned) {
    const rb = receipt.blockNumber === null || receipt.blockNumber === undefined ? null : BigInt(receipt.blockNumber);
    check('deployReceipt.atOrBeforeBlockPin', rb !== null && rb <= blockNumberPin, { receiptBlock: rb === null ? null : String(rb), blockPin: String(blockNumberPin) });
  }
  let tx = null;
  try { tx = await client.getTransaction({ hash: args['deploy-receipt'] }); } catch { /* optional */ }
  check('deployReceipt.isContractCreation', tx !== null && tx.to === null, tx ? { to: tx.to } : null);
  if (tx) {
    const input = tx.input.toLowerCase();
    check('deployReceipt.carriesCoreBytecode', input.startsWith((artifact.bytecode.object || '').toLowerCase().slice(0, 40)), { inputPrefix: input.slice(0, 42) });
  }

  // ---- 4. runtime code
  const code = await client.getCode({ address: pinCore, ...at });
  const codeHex = (code || '0x').toLowerCase();
  const artifactHex = ('0x' + artifact.deployedBytecode.object.replace(/^0x/, '')).toLowerCase();
  check('core.hasCode', codeHex.length > 2, { bytes: (codeHex.length - 2) / 2 });
  check('runtime.lengthMatchesArtifact', codeHex.length === artifactHex.length, { expectedBytes: (artifactHex.length - 2) / 2, actualBytes: (codeHex.length - 2) / 2 });

  if (codeHex.length === artifactHex.length && refs.length > 0) {
    // mask immutable slots in both and require the rest to be byte-identical
    const mask = (h) => {
      const chars = h.split('');
      for (const r of refs) for (let i = 0; i < r.length * 2; i++) chars[2 + r.start * 2 + i] = '0';
      return chars.join('');
    };
    const maskedCode = mask(codeHex);
    const maskedArtifact = mask(artifactHex);
    check('runtime.matchesArtifactOutsideImmutables', maskedCode === maskedArtifact, { maskedKeccak: keccak256(maskedCode) });

    // ---- 5. immutable getters
    const callGetter = async (name, inputs = []) => {
      const data = encodeFunctionData({ abi, functionName: name, args: inputs });
      const { data: ret } = await client.call({ to: pinCore, data, ...at });
      return decodeFunctionResult({ abi, functionName: name, data: ret });
    };
    const tokenOnchain = norm(await callGetter('TOKEN'));
    const feeOnchain = norm(await callGetter('FEE_RECIPIENT'));
    check('getter.TOKEN', tokenOnchain === pinToken, { expected: pinToken, actual: tokenOnchain });
    check('getter.FEE_RECIPIENT', feeOnchain === pinFee, { expected: pinFee, actual: feeOnchain });

    // on-chain immutable slots must equal the values the getters return
    const tokenWord = padHex(pinToken.toLowerCase(), { size: 32 }).slice(2).toLowerCase();
    const feeWord = padHex(pinFee.toLowerCase(), { size: 32 }).slice(2).toLowerCase();
    const slotOf = (r) => codeHex.slice(2 + r.start * 2, 2 + r.start * 2 + 64);
    const slotsOk = refs.every((r) => { const w = slotOf(r); return w === tokenWord || w === feeWord; });
    check('runtime.immutableSlotsEqualGetters', slotsOk, { slots: refs.map((r) => ({ start: r.start, word: slotOf(r) })) });

    // ---- 6. canonical hash: artifact with immutables inserted from the pins
    const chars = artifactHex.split('');
    for (const r of refs) {
      const w = slotOf(r); // which immutable this slot holds, as deployed
      const v = w === tokenWord ? tokenWord : feeWord;
      for (let i = 0; i < 64; i++) chars[2 + r.start * 2 + i] = v[i];
    }
    const canonical = keccak256(chars.join(''));
    const onchainHash = keccak256(codeHex);
    check('canonicalHash.equalsArtifactWithPins', canonical === onchainHash, { canonical, onchain: onchainHash });
    check('canonicalHash.equalsPin', canonical === pinHash, { expected: pinHash, actual: canonical });
    if (pinHash !== onchainHash) check('runtime.keccakEqualsPin', onchainHash === pinHash, { expected: pinHash, actual: onchainHash });
  }

  // ---- 7. token: has code, and if it exposes ERC-20 metadata, it is readable
  const tokenCode = await client.getCode({ address: pinToken, ...at });
  check('token.hasCode', !!tokenCode && tokenCode !== '0x', { bytes: tokenCode ? (tokenCode.length - 2) / 2 : 0 });
  try {
    const erc20 = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)']);
    const { data: sym } = await client.call({ to: pinToken, data: encodeFunctionData({ abi: erc20, functionName: 'symbol' }), ...at });
    const symbol = decodeFunctionResult({ abi: erc20, functionName: 'symbol', data: sym });
    check('token.symbolReadable', typeof symbol === 'string' && symbol.length > 0, symbol);
  } catch (e) {
    check('token.symbolReadable', false, String(e.message || e).slice(0, 120));
  }

  // ---- 8. public constants and fresh-deployment state through the contract's own getters
  const getter = async (name) => {
    const data = encodeFunctionData({ abi, functionName: name, args: [] });
    const { data: ret } = await client.call({ to: pinCore, data, ...at });
    return decodeFunctionResult({ abi, functionName: name, data: ret });
  };
  for (const [name, expected] of Object.entries(EXPECTED_CONSTANTS)) {
    const actual = await getter(name);
    const ok = typeof expected === 'string' ? String(actual).toLowerCase() === expected.toLowerCase() : BigInt(actual) === expected;
    check(`constant.${name}`, ok, { expected: String(expected), actual: String(actual) });
  }
  const rule = await getter('RULE_EXACT_BYTES');
  const ruleExpected = keccak256(toHex('MADBountyV3.EXACT_BYTES.v1'));
  check('constant.RULE_EXACT_BYTES', String(rule).toLowerCase() === ruleExpected.toLowerCase(), { expected: ruleExpected, actual: String(rule) });
  const nextId = await getter('nextId');
  const outstanding = await getter('totalOutstanding');
  check('state.nextIdZero', BigInt(nextId) === 0n, String(nextId));
  check('state.totalOutstandingZero', BigInt(outstanding) === 0n, String(outstanding));
  try {
    const data = encodeFunctionData({ abi, functionName: 'feeOn', args: [1000n] });
    const { data: ret } = await client.call({ to: pinCore, data, ...at });
    const v = decodeFunctionResult({ abi, functionName: 'feeOn', data: ret });
    check('getter.feeOn', BigInt(v) === 50n, { input: '1000', expected: '50', actual: String(v) });
  } catch (e) { check('getter.feeOn', false, String(e.message || e).slice(0, 120)); }
}

// read-only proof. Loopback without pins: the head block number before and after must be identical.
// Pinned runs: eth_getBlockByNumber must return the pinned hash before any state read and the same
// hash after, and every JSON-RPC method put on the wire must be a read method.
const pinned = blockNumberPin !== null;
let blockBefore = null, blockAfter = null;
let pinBlockBefore = null, pinBlockAfter = null;
const blockHashAt = async () => {
  const blk = await client.request({ method: 'eth_getBlockByNumber', params: [toHex(blockNumberPin), false] });
  return blk && blk.hash ? String(blk.hash).toLowerCase() : null;
};
try {
  if (pinned) {
    // ---- block pin: reject a mismatched hash before any state is read
    pinBlockBefore = await blockHashAt();
    const hashOk = pinBlockBefore === blockHashPin;
    check('block.hashMatchesPin', hashOk, { blockNumber: String(blockNumberPin), expected: blockHashPin, actual: pinBlockBefore });
    if (hashOk) {
      blockBefore = blockNumberPin;
      await run(true);
      blockAfter = blockNumberPin;
      pinBlockAfter = await blockHashAt();
    }
  } else {
    blockBefore = await client.getBlockNumber();
    await run(false);
    blockAfter = await client.getBlockNumber();
  }
} catch (e) {
  failure = String(e.shortMessage || e.message || e);
  checks.push({ name: 'rpc', pass: false, detail: failure });
}

const finalChecks = checks;
if (pinned) {
  check('readOnly.pinnedBlockHashUnchanged', pinBlockBefore !== null && pinBlockAfter !== null && pinBlockBefore === blockHashPin && pinBlockAfter === blockHashPin, { before: pinBlockBefore, after: pinBlockAfter });
} else {
  check('readOnly.blockUnchanged', blockBefore !== null && blockAfter !== null && blockBefore === blockAfter, { before: blockBefore === null ? null : String(blockBefore), after: blockAfter === null ? null : String(blockAfter) });
}
const sentNames = [...new Set(sentRequests.map((r) => r.method))];
check('readOnly.onlyReadMethods', sentRequests.length > 0 && sentNames.every((m) => READ_METHODS.includes(m)), { methods: sentNames });
if (pinned && blockBefore !== null) {
  // every state read (eth_getCode, eth_call) must carry the pinned block number as its block parameter
  const stateReads = sentRequests.filter((r) => r.method === 'eth_getCode' || r.method === 'eth_call');
  const pinHex = toHex(blockNumberPin);
  const offPin = stateReads.filter((r) => !Array.isArray(r.params) || r.params[r.params.length - 1] !== pinHex);
  check('readOnly.readsPinnedToBlock', stateReads.length > 0 && offPin.length === 0, { blockNumber: String(blockNumberPin), stateReads: stateReads.length, offPin: offPin.length });
}

const failed = finalChecks.filter((c) => !c.pass);
const ok = !failure && failed.length === 0 && finalChecks.length > 0;
const evidence = {
  ok,
  schema: 'madbounty.v3.readback.v1',
  rpc,
  loopback,
  allowPublicRpc: allowPublic,
  pins: {
    chainId: chainIdPin,
    core: pinCore,
    token: pinToken,
    feeRecipient: pinFee,
    deployReceipt: args['deploy-receipt'].toLowerCase(),
    runtimeCodeHash: pinHash,
    blockNumber: blockNumberPin === null ? null : String(blockNumberPin),
    blockHash: blockHashPin,
  },
  artifact: { path: artifactPath, deployedBytecodeKeccak: null },
  blockNumber: blockBefore === null ? null : String(blockBefore),
  checks: finalChecks.map((c) => ({ name: c.name, pass: c.pass, ...(c.detail !== undefined ? { detail: c.detail } : {}) })),
  failed: failed.map((c) => c.name),
  methods: sentNames,
  ...(failure ? { error: failure } : {}),
};
if (blockBefore !== null) evidence.blockNumberAfter = String(blockAfter);
if (pinned && pinBlockBefore !== null) evidence.blockHashAfter = pinBlockAfter;
if (checks.some((c) => c.name === 'canonicalHash.equalsArtifactWithPins')) {
  const c = checks.find((x) => x.name === 'canonicalHash.equalsArtifactWithPins');
  evidence.canonicalRuntimeHash = c.detail.canonical;
  evidence.onchainRuntimeHash = c.detail.onchain;
}
process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
process.exit(ok ? 0 : 1);
