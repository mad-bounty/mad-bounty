# MAD Bounty on 0G Chain — distribution plan

> **STATUS: DEFERRED (2026-12-10).** Stephen decided to wait on 0G deployment. Nothing below is
> approved or scheduled. This file is kept as measured background so a future decision starts from
> facts, not a fresh research round. Do not act on it, and do not mention MAD-on-0G publicly, until
> Stephen reopens it.

Written 2026-12-10 HKT. Every chain fact below was read live from 0G RPCs that day; the contract
constraints were read from `src/v2/` in this repo, not from the docs. Blocker list at the end.

---

## 1. What the chain actually gives us

| Fact | Value | How checked |
|---|---|---|
| 0G mainnet chain id | 16661 (`0x4115`) | `cast chain-id` |
| 0G mainnet block gas limit | 36,000,000 | `eth_getBlockByNumber` |
| 0G mainnet gas price | 4 gwei | `eth_gasPrice` |
| 0G testnet (Galileo) chain id | 16602, producing (block age < 1s) | `cast block latest` |
| 0G testnet gas price | **2000 gwei** — a 500× floor, not a cheap chain | `eth_gasPrice` |
| Hardfork config | Pectra-style precompiles advertised, `eth_config` present | `eth_config` |
| Deterministic CREATE2 deployer | absent — `cast code` returns `0x7fff…ffff`, i.e. the sentinel EIP-7702 delegation marker, not the canonical factory | `eth_getCode` |
| Uniswap V3 (Base addresses) | absent, as expected | `eth_getCode` |
| USDC on 0G | **USDC.e is Circle-incompatible**: CCIP "Bridged USDC", 6 decimals, totalSupply 689,496 USDC | `symbol()`/`decimals()`/`totalSupply()` |
| USDC.e address | `0x1f3AA82227281cA364bFb3d253B0f1af1Da6473E` (pool `0x0A3d8eD619ECF1E984488710eB2cEcE4FDbd83CA`) | Chainlink CCIP directory, then confirmed on-chain |
| W0G | `0x1Cd0690fF9a693f5EF2dD976660a8dAFc81A109c` | `symbol()` |

**Why USDC.e matters and is not a detail:** `totalSupply` is 689,496 USDC for the whole chain. That is
the entire addressable escrow liquidity on 0G. A $1,000 bounty is 0.15% of every dollar of USDC on the
chain. Any launch plan that assumes 0G bounties clear at Base-like sizes is wrong.

---

## 2. Three options, and what each actually buys us

### Option A — Deploy the v2 core only, USDC.e, no token (recommended first step)

The core is asset-parametric: `post` reverts only if `asset == MAD && mad == address(0)`
(`MADBountyCoreV2.sol` §post). So a USDC.e-only core is fully functional with `setMad` never called.

- Cost: ~0.06 0G at mainnet gas (the 12-02 dry-run figure), i.e. cents.
- What it buys: **a real 0G-native escrow contract** that 0G's own agent ecosystem can post to, without
  touching the token design, the Genesis gate, or a Uniswap deployment.
- What it does not buy: any reason for a 0G agent to prefer it over the Base core, except lower
  latency to 0G-native infra (InferenceServing reads, Storage roots). That is a real but narrow edge.

### Option B — Full v2 including the MAD token

Blocked, three ways (see §5). The token side needs a Uniswap V3 factory + NonfungiblePositionManager +
SwapRouter02 on 0G, and `Genesis.sol` reverts `BadParam` if any is the zero address. 0G has UniV3
*forks* (Bond, Zia, Comfy) but I have not verified that any of them exposes a stock
`IUniswapV3Factory` interface with the exact pool-creation semantics Genesis expects. Assuming one does
is how a token launch bricks.

### Option C — Don't deploy to 0G; integrate instead (the honest option)

Ship the **verifier** on 0G, not the escrow. MAD Bounty on Base, verdicts from 0G TeeML. This is what
`docs/proposals/0G-PARTNER-REQUEST.md` already asks for, and it is the only version where 0G gives us
something Base cannot: an enclave that is *in the chain's own registry*, so the adapter reads
`InferenceServing` at verdict time instead of trusting a copied signer address.

The blocker for C is the same one in that document and it is not ours to fix: the signed request hash
covers the broker's rewritten bytes, not ours.

---

## 3. Recommendation

**A now, C in parallel, B never until a real UniV3 on 0G is verified.**

Sequence:

1. **Deploy v2 core + adapters + MADReceiptsV2 to 0G mainnet, USDC.e only.** Needs ~0.1 0G for gas and
   a signed decision on the USDC.e address (§5.1). No token, no Genesis, no Uniswap.
2. **Point the site's `.well-known/agent-registration.json` and llms.txt at it** as a second core, the
   way the codebase already reads two cores on Base.
3. **Seed 3–5 bounties at $1–$5.** Deliberately small, because the chain's whole USDC supply is
   $689K and a large bounty is unfillable. Measure whether any 0G-native agent claims one.
4. **Pursue C separately** with 0G: the partner request is already written and every claim in it was
   tested on their mainnet.

Do not migrate the Base TVL, do not re-denominate anything, and do not tell anyone the token is coming
to 0G until a Uniswap V3 deployment is verified and the Genesis gate (3 external funders OR $1,000
external fees OR a design partner) is passed.

---

## 4. What 0G distribution actually looks like (the marketing answer)

There is no airdrop plan, no farming programme, and no incentive budget for MAD on 0G — and inventing
one before the escrow works would be the wrong order. The distribution that exists and is real:

- **0G Builder Grants.** We *run* this programme (`0g-builder-grants` skill, `madbounty.org/grants`).
  A 0G-native MAD Bounty is the most credible case study the programme could have: it spends its
  credits on a real protocol. Wire one probe grant to a builder who posts a 0G bounty end to end.
- **0G's own agent surfaces.** ERC-8004 registries live at the same addresses on 0G as on Base (tested
  12-02), so the same agent-registration file registers us on both chains for free.
- **The Builder Hub listing** already requested in the partner doc.
- **What not to do:** a token airdrop to 0G wallets. The MAD token is a fee-allocation instrument with
  a Genesis gate and a 30-day linear claim; spraying it at a chain with $689K of USDC and no bounties
  buys nothing and burns the one thing the design is for.

---

## 5. Blockers, in the order they bite

### 5.1 USDC.e is not USDC, and the choice is permanent
The core fixes one token at deploy (`core.usdc()` is immutable). Deploying against USDC.e means every
0G bounty is a *bridged* asset. If Circle ever issues native USDC on 0G, we are on the wrong token with
no migration path — exactly the situation v1 is in on Base today. **Needs Stephen's decision, in
writing, before any deploy.** The alternative is to wait for native USDC.

### 5.2 No verified Uniswap V3 on 0G (blocks the token, not the core)
`Genesis.sol` requires factory + positionManager + swapRouter. Unverified for 0G's forks.

### 5.3 No canonical CREATE2 deployer
The v2 mainnet script deploys Genesis through `0x4e59b448…4956C`. On 0G that address is not the
factory (it returns a 7702 delegation marker, not code). Genesis would need a different deploy path,
which changes the predicted address and therefore any signed/announced address.

### 5.4 Gas is not cheap on 0G testnet
The testnet floor measures **2000 gwei**, ~500× mainnet's 4 gwei. A faucet drip sized from an Ethereum
mental model does not cover a contract deploy. Mainnet is genuinely cheap; testnet is not.

### 5.5 **No testnet tokens are in any of our wallets** — measured, not assumed
Every MAD key, the 0G Sentinel test wallet, and the imd proxy key: **0 on 0G testnet, nonce 0** (never
sent a transaction). The only 0G we hold is **1.997 0G on the Sentinel test wallet on 0G mainnet**.

| Wallet | 0G testnet | 0G mainnet |
|---|---|---|
| `0x3552…D649` (Sentinel test) | 0 | 1.997 0G |
| `0xe29b…153F` (MAD mainnet deployer) | 0 | 0 |
| `0xc4F8…b429`, `0xb8Eb…e1FE`, `0x8349…dA57` | 0 | 0 |
| `0xE54d…59B1`, `0x2Ae5…34F7`, `0xdb04…D720` (MAD testnet) | 0 | 0 |

What *is* funded is **Base Sepolia**: 1.816 + 1.6 + 2.0 USDC test dollars and ~0.003 ETH across three
testnet deployers. If "testnet tokens" meant those, they are there and usable.

**To move on 0G testnet someone has to claim the Galileo faucet once per address** — it is one claim
per address/IP and cannot be scripted past the captcha. That needs either Stephen to claim, or approval
to spend from the 1.997 0G mainnet balance (which can bridge, but bridging costs more than a faucet).
