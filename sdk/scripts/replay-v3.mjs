#!/usr/bin/env node
// MAD Bounty v3 replay CLI — read-only, with explicit chain and contract selection.
//
//   node sdk/scripts/replay-v3.mjs --rpc <url> --chain-id <n> --core <0x address> --from-block <n>
//                                  [--to-block <n>] [--chunk-size <n>] [--no-state] [--bounty <id>]
//                                  [--json | --summary]
//
// Replays one MADBountyCoreV3 from logs with explicit chain, core and fromBlock (never guessed, no
// default address). Fails visibly (exit 2) on missing history, reorgs, hash mismatches or any
// disagreement with on-chain state. No keys, no transactions: reads only.
// Build first: `cd sdk && npm run build` (the CLI loads ../dist/v3Replay.js).
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { createPublicClient, http, defineChain } from 'viem';

const HERE = dirname(fileURLToPath(import.meta.url));

function usage(msg) {
  if (msg) console.error(`replay-v3: ${msg}`);
  console.error(`usage: node sdk/scripts/replay-v3.mjs --rpc <url> --chain-id <n> --core <0x> --from-block <n>
       [--to-block <n>] [--chunk-size <n>] [--no-state] [--bounty <id>] [--json | --summary]

  --rpc          JSON-RPC endpoint of the chain (reads only)
  --chain-id     expected chain id; must equal the endpoint's chain id
  --core         MADBountyCoreV3 address (explicit; there is no default and no deployed v3 core)
  --from-block   first block to read, inclusive. Must reach back to the contract's first Posted log.
  --to-block     last block to read, inclusive (default: current head)
  --chunk-size   max blocks per eth_getLogs call (default 2000)
  --no-state     log-only replay; skips the on-chain state reconciliation (weaker: a partial
                 history that starts at bounty 1 cannot then be detected)
  --bounty       restrict the printed bounties to one id (the replay itself always covers all ids)
  --json         print the full replay as JSON with bigints as decimal strings (default on stdout)
  --summary      print a short human table instead of JSON

Exit codes: 0 ok; 1 usage; 2 replay failed (stderr carries a JSON object with code and detail).`);
  process.exit(msg ? 1 : 0);
}

function parseArgs(argv) {
  const out = {};
  const need = new Set(['--rpc', '--chain-id', '--core', '--from-block', '--to-block', '--chunk-size', '--bounty']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') usage();
    if (a === '--json') { out.json = true; continue; }
    if (a === '--summary') { out.summary = true; continue; }
    if (a === '--no-state') { out.noState = true; continue; }
    if (need.has(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) usage(`${a} needs a value`);
      out[a.slice(2)] = v;
      continue;
    }
    usage(`unknown argument ${a}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.rpc) usage('--rpc is required');
if (!args['chain-id']) usage('--chain-id is required');
if (!args.core) usage('--core is required');
if (!args['from-block']) usage('--from-block is required');
const chainId = Number(args['chain-id']);
if (!Number.isInteger(chainId) || chainId <= 0) usage('--chain-id must be a positive integer');
if (!/^0x[0-9a-fA-F]{40}$/.test(args.core)) usage('--core must be a 0x address');
const parseBlock = (s, name) => {
  if (!/^\d+$/.test(s)) usage(`${name} must be a non-negative integer`);
  return BigInt(s);
};
const fromBlock = parseBlock(args['from-block'], '--from-block');
const toBlock = args['to-block'] ? parseBlock(args['to-block'], '--to-block') : undefined;
let chunkSize;
if (args['chunk-size'] !== undefined) {
  chunkSize = Number(args['chunk-size']);
  if (!Number.isInteger(chunkSize) || chunkSize < 1) usage('--chunk-size must be a positive integer');
}

let mod;
try {
  const built = join(HERE, '..', 'dist', 'v3Replay.js');
  if (!existsSync(built)) {
    throw new Error(`missing ${built}; run \`npm run build\` in sdk/ first (the CLI loads the compiled replay)`);
  }
  mod = await import(pathToFileURL(built).href);
} catch (e) {
  console.error(`replay-v3: ${e.message}`);
  process.exit(1);
}
const { replayV3, v3ReplayToJson, V3ReplayError } = mod;

// Local-only: no deployment, no keys. A custom chain definition avoids any viem chain default.
const chain = defineChain({
  id: chainId,
  name: `rpc-${chainId}`,
  nativeCurrency: { name: 'native', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [args.rpc] } },
});
const client = createPublicClient({ chain, transport: http(args.rpc, { timeout: 30_000 }), cacheTime: 0 });

let replay;
try {
  replay = await replayV3(client, {
    chainId,
    core: args.core,
    fromBlock,
    toBlock,
    chunkSize,
    reconcileState: !args.noState,
  });
} catch (e) {
  if (e instanceof V3ReplayError) {
    console.error(JSON.stringify({ ok: false, error: e.code, message: e.message, detail: e.detail }));
    process.exit(2);
  }
  console.error(JSON.stringify({ ok: false, error: 'INTERNAL', message: e?.message ?? String(e) }));
  process.exit(2);
}

if (args.summary) {
  const r = replay;
  const bounties = args.bounty ? r.bounties.filter((b) => b.id === BigInt(args.bounty)) : r.bounties;
  if (args.bounty && bounties.length === 0) usage(`bounty ${args.bounty} is not in this replay`);
  console.log(`core ${r.core} chain ${r.chainId} blocks ${r.fromBlock}..${r.toBlock} asOf ${r.asOf} (${r.integrity.chunks} chunks, ${r.integrity.logs} logs)`);
  console.log(`state reconciled: ${r.integrity.stateChecked ? (r.integrity.stateReconciled ? 'yes' : 'no') : 'NO (log-only)'}`);
  for (const b of bounties) {
    const res = b.resolution;
    const how = res
      ? `${res.kind} basis=${res.acceptanceBasis}` +
        (res.bilateral ? ' bilateral-NOT-VERIFIED' : '') +
        (res.verified ? ` verified-${res.reproducible ? 'reproducible' : 'subjective'}` : '') +
        (res.rewardSunk ? ' reward-sunk' : '') +
        (res.paidOnSilence ? ' PAID-ON-SILENCE-NOT-VERIFIED' : '')
      : '-';
    const out = res?.outcome ?? `unresolved-so-far(${b.status})`;
    console.log(
      `#${b.id} ${b.mode} phase=${b.phase} round=${b.round} outcome=${out} how=${how} ` +
      `R=${b.reward} T=${b.tip} fee=${b.fee} credited=${b.credited} withdrawn=${b.withdrawn} outstanding=${b.outstanding} sunk=${b.sunk}` +
      `${b.overdue ? ' OVERDUE' : ''}`,
    );
  }
  console.log(
    `totals: bounties=${r.totals.bounties} closed=${r.totals.closed} pending=${r.totals.pending} ` +
    `credited=${r.totals.credited} withdrawn=${r.totals.withdrawn} outstanding=${r.totals.outstanding} sunk=${r.totals.sunk} ` +
    `unclaimed-BURN-credit=${r.totals.creditsOutstandingToBurn}`,
  );
} else {
  const j = v3ReplayToJson(replay);
  if (args.bounty) {
    const id = args.bounty;
    j.bounties = j.bounties.filter((b) => b.id === id);
  }
  process.stdout.write(JSON.stringify(j, null, 2) + '\n');
}
