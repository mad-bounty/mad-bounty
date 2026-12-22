# Protocol v3 — local preview validation and quickstart

Status: **preview — local source only, not deployed.** No v3 contract, address, token or feed exists on any chain. Everything here runs on loopback Anvil with Foundry's public test keys. Do not send funds to any address presented as v3.

This page covers: the one-command check, a browser preview, an independent CLI reconstruction, and host-pinned agent setup. The binding rules are in `docs/V3-ARCHITECTURE.md`; the operational preview is `site/manual/v3-ops.txt`; replay details are in `docs/v3/REPLAY.md`.

## Prerequisites

- Node 22 and npm (the offline installs need a warm npm cache; no registry access is used).
- Foundry (`forge`, `anvil`) in `~/.foundry/bin`.
- Python 3.10+.

### First-time cache priming (fresh machine only)

On a fresh machine the offline checks require a warm npm cache and compiled Forge artifacts. Run once before the first offline check:

```sh
# Prime the Forge cache (required for `forge build --offline`)
forge build

# Prime npm caches for the 4 packages (required for `npm ci --offline`)
npm ci --prefix sdk
npm ci --prefix mcp
npm ci --prefix integrations/ai-sdk
npm ci --prefix app
```

No broadcast or network activity after this point; all subsequent installs and builds are `--offline`.

## One command

From the repository root, on a clean checkout:

```sh
bash scripts/v3-local-check.sh
```

It exits non-zero on any failure, and also when a required v3 suite has any skipped or pending case or runs fewer cases than the reference counts below. Logs and machine-readable reports go to `out/v3-local-check/` (gitignored). It takes about 7 minutes; the full `via_ir` Forge build is most of it.

| Step | What runs | Required cases |
|---|---|---|
| 1 | fresh `npm ci --offline` in `sdk/`, `mcp/`, `integrations/ai-sdk/`, `app/` | — |
| 2 | full `forge build --offline` | — |
| 3 | `forge test --offline --match-path 'test/v3/*'` | 58 passed, 0 failed, 0 skipped |
| 4 | `node sdk/scripts/gen-abi-v3.mjs --check` | `sdk/src/abiV3.ts` equals the compiled ABI |
| 5 | SDK v3: `clientV3.anvil.test.ts`, `v3Replay.anvil.test.ts`, `v3ReplayCli.test.ts` on Anvil 8641/8651 | 25 passed |
| 6 | `npm --prefix mcp run link:sdk`, MCP build, `test/stdioV3.test.ts` on Anvil 8661 | 2 passed |
| 7 | `npm --prefix integrations/ai-sdk run link:sdk`, AI SDK build, `test/v3.test.ts`, `test/v3-anvil.test.ts` on Anvil 8671 | 10 passed |
| 8 | app v3 `node --test`: model, pinned config, route, Anvil 8681 | 38 passed |
| 9 | `python3 scripts/check_v3_discovery.py` and `scripts/check_v3_channels.py` | preview surfaces, links, sitemap, A2A, pins, sink wording |

The Anvil tests use fixed loopback ports (8641, 8651, 8661, 8671, 8681). Stop any other Anvil on those ports first.

## Browser preview (local only)

First run the one-command check and wait for it to exit `0`. The browser walkthrough starts after a successful local check, not before: the check itself starts and stops loopback Anvil instances on the fixed test ports, so a walkthrough Anvil must not be running yet.

Terminal 1 — a fresh local chain:

```sh
~/.foundry/bin/anvil --host 127.0.0.1 --port 8681 --chain-id 31337
```

Terminal 2 — build the contracts, deploy to that fresh chain, print the pin:

```sh
~/.foundry/bin/forge build --offline
node app/scripts/v3-local-deploy.mjs
```

The deploy script refuses any chain other than local 31337, refuses a chain that is not fresh (block > 0), and prints the JSON pin (`chainId`, `rpcUrl`, `core`, `token`, `runtimeCodeHash`) that the app expects. On a fresh Anvil it is the pinned `V3_ANVIL_PIN` in `app/src/v3/pinned.ts`.

Then build and serve the static site, and open the preview:

```sh
npm --prefix app ci --offline && npm --prefix app run build   # writes site/app
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
# open http://127.0.0.1:8000/app/#/v3
```

Bind the static server to loopback only (`--bind 127.0.0.1`); do not serve the site on a LAN interface.

The preview is inert until you acknowledge the local-only notice and paste the printed JSON on that page (or accept the pinned config). It is only offered on loopback hosts; the config is stored in this browser's localStorage and is never read from a URL, query, hash or env var. There are two paths, and they are different:

- **Unsigned export (default):** every action first builds an exact unsigned transaction plan (chain 31337, loopback RPC, amounts and calldata shown) that you can copy out and sign yourself. The page holds no key and never broadcasts on its own.
- **Optional local send:** you may connect an injected browser wallet that is set to chain 31337 at the loopback RPC. Even then nothing is sent until you open the confirmation sheet, review the exact amounts, and explicitly confirm; the wallet prompt then appears for that one transaction. Use disposable local Anvil test accounts only. Never connect a wallet that holds real funds and never paste a real private key or seed phrase into a local chain.

The page never points at Base or any public network; all reads and writes target the loopback Anvil chain.

## Independent CLI reconstruction

The replay CLI is a read-only reader: plain JSON-RPC, no app, indexer, database, API key or MAD service. With the Anvil from above still running and `core` from the deploy output:

```sh
npm --prefix sdk ci --offline && npm --prefix sdk run build
node sdk/scripts/replay-v3.mjs \
  --rpc http://127.0.0.1:8681 --chain-id 31337 \
  --core <core-from-deploy> --from-block 0 --summary
```

It rebuilds every bounty from the core's logs, checks itself against the contract's state views, and prints `state reconciled: yes`. `--json` gives the full replay; `--bounty ID` narrows to one job. Exit `0` on success, `1` on usage error, `2` on a failed replay (stderr is one JSON object). Addresses and chain are always explicit; nothing is defaulted. A freshly deployed core with no bounties is valid and prints zero totals.

## Host-pinned agent setup

v3 tools are opt-in and exist only when the trusted host supplies every pin in its own environment or options. They are never defaulted, never taken from tool arguments, and never sign or broadcast.

MCP stdio — set all six in the host environment, then start the server:

```sh
npm --prefix mcp ci --offline
npm --prefix sdk ci --offline && npm --prefix sdk run build
npm --prefix mcp run link:sdk && npm --prefix mcp run build

MADB_V3_RPC_URL=http://127.0.0.1:8681 \
MADB_V3_CHAIN_ID=31337 \
MADB_V3_CORE=<core-from-deploy> \
MADB_V3_TOKEN=<token-from-deploy> \
MADB_V3_RUNTIME_CODE_HASH=<runtimeCodeHash-from-deploy> \
MADB_V3_FROM_BLOCK=0 \
node mcp/dist/index.js
```

With none of the six set, the server is the usual v1/v2 server with no `madb_v3_*` tools. A partial set fails startup. The SDK re-checks chain, runtime code hash and token on each call. Leave legacy signing disabled for unsigned-only use.

AI SDK — pass the same pins explicitly as `v3`; without it no `*V3` tools are added:

```ts
import { madBountyTools } from '@mad-bounty/ai-sdk';
const tools = madBountyTools({
  readOnly: true,
  v3: {
    chainId: 31337,
    core: '<core-from-deploy>',
    token: '<token-from-deploy>',
    runtimeCodeHash: '<runtimeCodeHash-from-deploy>',
    sender: '<address the unsigned plans are built for>',
    rpcUrl: 'http://127.0.0.1:8681',
  },
});
```

## Limitations

- Nothing here is a deployment, audit, independent walkthrough or published package. The npm 3.0.0 line (`@mad-bounty/sdk`, `@mad-bounty/mcp`) and `@mad-bounty/ai-sdk` 0.3.0 are v2 and contain no v3 code; the v3 source in this checkout is preview only.
- `npm ci --offline` needs the packages already in the local npm cache. A cold cache needs one online install first.
- The check is local-only by construction: loopback Anvil, public test keys, fixed ports, no RPC to Base or any public network. It does not test a real deployment, real USDC/MAD, wallets or gas.
- The full Forge build is slow (several minutes) because of `via_ir`; the scoped v3 test run itself is under a second once built.
- Counts in the table are the reference run's. If a legitimate change adds or removes v3 cases, update `MIN_*` in `scripts/v3-local-check.sh` and this table together; a suite that silently stops running cases fails the check.
