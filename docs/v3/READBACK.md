# Protocol v3 — post-deployment readback

`scripts/v3-readback.mjs` is a read-only verifier for a deployed `MADBountyCoreV3`. It compares the deployed runtime against the compiled Foundry artifact (`out/MADBountyCoreV3.sol/MADBountyCoreV3.json`) and against explicit pins. It never signs or sends a transaction. It contacts loopback only unless a public chain is opted into explicitly and pinned to a specific block.

Status: **deployed and readback-verified** on Base mainnet and Base Sepolia. Run it against loopback Anvil by default. The public-chain path (below) verifies the pinned deployments; see `docs/v3/DEPLOYMENTS.md` for addresses and evidence. Public preview/package surfaces remain unchanged until a separate release decision.

## Pins (all required, none defaulted)

| Flag | Meaning |
|---|---|
| `--rpc` | RPC URL. Loopback (`127.0.0.1`, `localhost`, `[::1]`, `::1`) is always accepted. Any other host is refused (exit 2) before a request is made unless `--allow-public-rpc` and the two block pins are also given. |
| `--chain-id` | Expected `eth_chainId`. |
| `--core` | Deployed core address. |
| `--token` | Expected `TOKEN()` immutable and the token the canonical hash is built with. |
| `--fee-recipient` | Expected `FEE_RECIPIENT()` immutable. |
| `--deploy-receipt` | Transaction hash of the core deployment. |
| `--runtime-code-hash` | Canonical `keccak256` of the deployed runtime, immutables included (the `runtimeCodeHash` printed by `app/scripts/v3-local-deploy.mjs`). |

Optional: `--artifact <path>` (default `out/MADBountyCoreV3.sol/MADBountyCoreV3.json`). `viem` is resolved from `sdk/node_modules`, the repo root, or `MADB_V3_REQUIRE_FROM=/abs/path/to/package.json`.

## Public chains: opt-in and block pins

A non-loopback RPC needs all three, or the run is a usage error (exit 2, stderr, no request):

| Flag | Meaning |
|---|---|
| `--allow-public-rpc` | Boolean switch (takes no value). Acknowledges that the RPC is not loopback. |
| `--block-number <n>` | Decimal block number every read is pinned to. Non-negative integer. |
| `--block-hash <0x..>` | Expected hash of that block (32 bytes). |

- `--block-number` and `--block-hash` are only meaningful together; giving one without the other is a usage error.
- On loopback the pins are optional. When given there they behave exactly as on a public chain, which is how the tests exercise them.
- `--allow-public-rpc` without pins is still refused for a non-loopback RPC.

With block pins, the run does the following before reading any state:

1. `eth_getBlockByNumber(<block-number>, false)` and compares `hash` with `--block-hash`. A mismatch (including `null` for a block past the head) fails `block.hashMatchesPin` and **stops the run**; no `eth_getCode`, `eth_call` or receipt read is issued and nothing downstream is reported as passing.
2. On a match, every state read is pinned to that block: `eth_getCode` and `eth_call` carry the block number as their block parameter (encodings: `eth_getCode(addr, "0x..")`, `eth_call(tx, "0x..")`). `eth_getTransactionReceipt` and `eth_getTransactionByHash` are hash-addressed and immutable once mined.
3. The deploy receipt must have been mined at or before the pinned block (`deployReceipt.atOrBeforeBlockPin`).

A pinned run replaces the head-number check with `readOnly.pinnedBlockHashUnchanged`: the block hash is re-read through `eth_getBlockByNumber` after all state reads and must still equal the pin. A logically invalid pair (a real hash that does not belong to the pinned number) is caught by step 1 because the node is asked by number.

## What is checked

- **Artifact**: no link references; no owner/upgrade/pause/sweep functions in the ABI; immutable references present (32-byte slots).
- **Block pin** (pinned runs only): `block.hashMatchesPin`, before anything else.
- **Deploy receipt**: `status == success`, `contractAddress == --core`, transaction is a contract creation whose input carries the artifact creation bytecode prefix; at or before the pinned block on a pinned run.
- **Runtime**: core has code **at the pinned block**; length equals the artifact's `deployedBytecode`; with immutable slots masked, the runtime is byte-identical to the artifact.
- **Immutables**: `TOKEN()` and `FEE_RECIPIENT()` getters equal the pins, and the raw runtime immutable slots equal those getter values.
- **Canonical hash**: the artifact runtime with the two immutable values inserted is hashed; it must equal `keccak256` of the on-chain code and the `--runtime-code-hash` pin. A deployment with different constructor arguments therefore hashes differently and fails a reused pin.
- **Token**: has code (at the pinned block) and a readable `symbol()`.
- **Constants**: `VERSION`, `NAME`, `BPS`, `FEE_DIVISOR`, `MIN_WINDOW`, `MAX_WINDOW`, `MAX_OPEN`, `COOLING`, `MAX_REVISIONS`, size limits, `BURN`, `RULE_EXACT_BYTES` read through getters and compared to the source-declared values; `feeOn(1000) == 50`.
- **Fresh state**: `nextId == 0`, `totalOutstanding == 0`.
- **Read-only**: unpinned loopback runs require the head block number before and after to be identical. Pinned runs require `readOnly.pinnedBlockHashUnchanged`. Both require `readOnly.onlyReadMethods`.

## No writes

The viem transport allows only an include-list of read methods: `eth_chainId`, `eth_blockNumber`, `eth_getBlockByNumber`, `eth_getCode`, `eth_call`, `eth_getTransactionReceipt`, `eth_getTransactionByHash`. Any other request is rejected by the transport before it reaches the network, so `eth_sendRawTransaction`, `eth_sendTransaction`, `eth_sign*` and account methods cannot be issued even by mistake. The verifier has no key and never signs.

Every request body is also recorded by the transport's request hook after the fact and reported as `methods[]`; `readOnly.onlyReadMethods` asserts that every method that actually went on the wire is a read method. On a pinned run, `readOnly.readsPinnedToBlock` additionally asserts that every `eth_getCode` and `eth_call` carried the pinned block number.

## Output

Stdout is one JSON object (`schema: "madbounty.v3.readback.v1"`): `ok`, `rpc`, `loopback`, `allowPublicRpc`, `pins` (including `blockNumber` and `blockHash`, `null` when not pinned), `blockNumber`, `blockNumberAfter`, `blockHashAfter` (pinned runs), `canonicalRuntimeHash`, `onchainRuntimeHash`, `methods[]`, `checks[]` (`name`, `pass`, optional `detail`), `failed[]`. Exit `0` all pass, `1` a check failed, `2` usage error (stderr).

## Proof on loopback Anvil (port 8893)

```sh
export PATH=$HOME/.foundry/bin:$PATH
forge build --offline
MADB_V3_REQUIRE_FROM=$PWD/sdk/package.json node --test scripts/v3-readback.test.mjs
```

The test starts its own Anvil on `127.0.0.1:8893` (chain 31337), deploys `MockTokenV3` and `MADBountyCoreV3` from Foundry test account #0, and never contacts a public chain. It covers: all-correct pins pass with JSON evidence; wrong chain id, core, token, fee recipient, runtime hash and deploy receipt pins each exit 1 with the named check failing; a second core deployed with a different fee recipient has a different canonical hash; a non-loopback RPC is refused with exit 2; missing pins, malformed hashes and unknown flags are usage errors. For the public-chain path it covers, on loopback: a non-loopback RPC without `--allow-public-rpc`, with `--allow-public-rpc` but no block pins, or with only one block pin is a usage error; a correct number+hash pair passes with `block.hashMatchesPin`, `readOnly.pinnedBlockHashUnchanged`, `readOnly.onlyReadMethods` and `readOnly.readsPinnedToBlock`; a mismatched hash fails before any state read (only `eth_getBlockByNumber` is sent); a valid but pre-deploy block passes the pin and then fails the bytecode checks at that block; a block past the head fails the pin cleanly. The test harness needs `viem` (from `sdk/node_modules` or `MADB_V3_REQUIRE_FROM`).

`app/scripts/v3-local-deploy.mjs` is unchanged and remains the only deploy path.
