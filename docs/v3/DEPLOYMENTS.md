# MAD Bounty v3 — verified testnet and Base mainnet deployments

Recorded 22 Dec 2026 (HKT). Deployment and verification only: no public package publication, site cutover, pilot bounty, or mainnet test payment was performed.

## Deployed contract

`MADBountyCoreV3` — immutable, operator-free, no owner/proxy/pause. Both deployments are byte-identical apart from constructor immutables and are verified as exact source matches on Sourcify.

| Chain | Core | USDC | Fee recipient | Deploy tx | Block |
|---|---|---|---|---|---|
| Base mainnet (8453) | `0x94359D64f92C503C418DFC615193596d144d27dD` | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | `0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409` (existing treasury contract) | `0xddf17b693d0d8bd60a5a48ef3478d564a9b60d159ebb54933c58a3c371693c6f` | `73710129` |
| Base Sepolia (84532) | `0x878953e88409d5Ff2da5E6d3C5A0D464298938a2` | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | `0x4a1447FC0466cECFCa2966E1116204E7906B5aF7` | `0x1ec86d1a1ff386e9ea5f18410bb2a8a9293a82a7ff41c06c32b48bceab122d77` | `75052068` |

Deployment source: local branch `protocol-v3`, commit `0b170507d4e636eaf64c0d1f97562a5e2eb002a5` (contract source unchanged since the tested `dc0ad66` review).

- Mainnet runtime code hash: `0xae96dd76b39ab7879eb26d432e42d591cd7f41586a1e0d9963aed16012361b72`
- Sepolia runtime code hash: `0xf9abdf8f06088fec77552cf8d10c530d4571dc21fd334b9c5d42d871f880caa9`
- Mainnet deploy block hash: `0x4f8b9394f2aedf8eba431f36c543341055f6948aaaac371083c5805e4a8f6b16`
- Sepolia deploy block hash: `0xa033c437c206580935e0b56db61f3be919d609737125527739fbc20a47a4489d`
- Mainnet deployment cost: `19,882,605,507,750` wei (3,311,775 gas × 6,003,610 wei), from deployer `0xe29bcf26f87912ebd9A98ed7cFc8eFEd513F153F`.
- Sepolia deployment cost: `19,870,650,000,000` wei (3,311,775 gas × 6,000,000 wei), from deployer `0xdb04aa53590e1D93A9Dd747552f7f51aa8f4d720`.

## Verification evidence

1. **Sourcify: exact_match** — mainnet and Sepolia contract creation and runtime both match the compiled source with constructor args `(USDC, feeRecipient)`.
2. **Readback: `ok:true`, 42 checks, 0 failed** on both chains, pinned to the deploy block and its hash. Includes runtime byte-for-byte match apart from immutables, getter/immutable-slot agreement, canonical runtime hash, deploy-receipt status, constants, pristine state (`nextId=0`, `totalOutstanding=0`), and read-only-method/wire-pin assertions.
   - Machine-readable: `deployments/base-v3-readback.json`, `deployments/base-sepolia-v3-readback.json`.
3. **Base Sepolia live smoke test — passed** with real testnet USDC and three distinct accounts (`deployments/base-sepolia-v3-smoke.json`):
   - Bounty `#1`, `VerifiedRule`, reward 1 USDC, tip 0.05 USDC.
   - Posted → claimed → exact body submitted → `AcceptedRule` (state 5, outcome 11).
   - Credits: worker `1.95 USDC`, fee `0.05 USDC`, poster tip `0.05 USDC`.
   - Each credit withdrawn by a third-party finalizer via `withdrawFor`; contract ended at 0, `totalOutstanding` 0, exact net balances, supply conserved.
   - Submission tx: `0x6b8c8383a9f83bee674cfb03f007d28907b373e6c8461c69db1044ca480aa02c`.
   - Withdrawal txs: `0xdc1e972123819887fdf43924358fe9248a6608d3323cab1c8e501d383110f7bd`, `0x014dd784d30d48b23e2434c200640036d1e8c622c9d79f563d026c5c57233f44`, `0x490c7be4beb05f355817e371682518c9e46c68ba27dab16a66a71435b6c9a187`.

## Pre-deployment review

- Local gate: 58 Forge, 31 SDK v3, 2 MCP stdio, 14 AI SDK v3, 41 app v3 tests passed; full SDK 137 passed; full MCP 43 passed; full AI SDK 64 passed.
- Pinned Base USDC fork: 10 tests passed (inline delivery, withdrawal accounting, dead-address sink, judge silence, cooling boundary, finalizer gas).
- Independent adversarial review of `MADBountyCoreV3`: 1 medium (VerifiedRule claim is a zero-cost trap for a worker without the exact preimage), 0 high/critical. Client-side remediation: SDK `plan()` now refuses a VerifiedRule claim unless the caller supplies exact 1..2048 raw bytes whose keccak256 equals the on-chain ruleCommitment; app, MCP and AI SDK wire `candidateBody`. Docs warn that raw claim does not enforce this. The immutable contract itself cannot check preimage possession before staking.
- Static analysis: Slither exact-equality findings are the intentional receipt invariant; uninitialized-local is a zero-initialized counter false positive.

**Residual caveats:** this was an AI agent review, not a paid independent third-party audit. VerifiedRule still requires worker-side preimage verification before signing raw calldata. External refs/encRefs are not fetched or proven available. USDC blacklist/pause/upgrade or non-standard token behavior can freeze a beneficiary's withdrawal (no theft path found). Do not present deployment as guaranteed safety or as an external audit.

## Not done (separate release decisions)

- No npm packages, MCP registry entry, MCPB, plugin or site listing changed. Existing published packages remain v2-only.
- No public pilot bounty, subsidy, or mainnet customer campaign.
- v1/v2 escrows and frozen manuals unchanged.
