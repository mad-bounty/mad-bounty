# HANDOFF — MAD Bounty v2 mainnet deploy & verification

## Context (read first, in this order)

- Repo: `~/projects/mad-bounty`, branch `main`, commit `13fbbd1d0ce79eea8c556f697e4b0d1145423387` (pushed to `mad-bounty/mad-bounty`).
- Canonical spec: `release/manual/v2.txt` (frozen; sha256 `0x8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464` — identical to `MANUAL_HASH` in the deploy script).
- All 4 pre-deploy decisions closed by Stephen (Feddas): ① second review done (R2 + Slither + auditcode swarm — 0 confirmed findings), ② treasury = Safe `0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409` (Base, 1-of-1, owner = old EOA `0x4a14…5aF7`; second signer optional, can be added anytime), ③ manual approved, ④ deploy approved contingent on the below.
- External audit (IMD job `119b6e23`) found 5 valid issues — ALL FIXED in commit `13fbbd1`: (1) buyback TwapWindow gate until genesisAt+1800s, (2) realignment moved out of `run()` into permissionless chunked `realign(limit)` (REALIGN_CHUNK=1M MAD, REALIGN_MAX=5M), (3) realign proceeds `realignUsdc` paired into core LP, (4) cooldown rollback when fill <20%, (5) slot0 SPL precheck.
- Test state at `13fbbd1`: 333 non-fork, 46 fork (Base mainnet fork), 0 failures. Genesis invariants 256 runs each. `test/v2/DeployV2Mainnet.t.sol` predicts the real Genesis CREATE2 address.

## Deploy plan (execute top to bottom)

1. **Preflight** (no sign-off needed):
   - `git -C ~/projects/mad-bounty fetch && git status` — confirm clean at `13fbbd1`.
   - Re-run full suites: `forge test --no-match-path 'test/Fork*'` then `forge test --match-path 'test/Fork*' --fork-url https://mainnet.base.org`. All green required.
   - `sha256sum release/manual/v2.txt` must equal `0x8be631b4…3464`.
2. **Publish the manual** so `https://madbounty.org/manual/v2.txt` serves the frozen file (byte-identical). After hosting, `curl -s https://madbounty.org/manual/v2.txt | sha256sum` must match `MANUAL_HASH`. Do not proceed until it does — the contract pins the hash.
3. **Deploy** from the keystore/one-time key:
   - `cd ~/projects/mad-bounty && forge build && forge script script/DeployV2Mainnet.s.sol --rpc-url <base-mainnet-rpc> --keystore <one-time-deployer-keystore> --broadcast`
   - Deploy order is nonce-critical (FeeRouter → MADBountyCoreV2 → router.setCore → Genesis CREATE2 → core.setMad). The script's post-deploy asserts verify all wiring; treat any assert failure as STOP, do not retry blindly (nonces).
   - Record every tx hash; update `deployments/base-mainnet-v2.json`.
4. **Verify on Sourcify** — all 9 artifacts (router, core, vault impl, Genesis, MADToken, BuybackBurner, adapters). Target: `exact_match` for every contract, like the Sepolia run (9/9).
5. **Post-deploy checks**: `cast call` the router/core/Genesis — `core()`, `mad()`, `token()`, `burner()`, treasury wiring, manualURI/manualHash on the core, deployer holds no powers, leftover ETH returned to the deployer.
6. **Publish SDK + MCP**: follow `mad-bounty` skill `references/package-release-checklist.md` exactly (sdk version first, then mcp/ai-sdk ranges, `VERSION` const in `mcp/src/server.ts`, `mcp/server.json` incl. fresh `fileSha256`, lockfile regen, npm pack + outside-workspace install test).
7. **Launch day (separate, later)**: from the Safe — `arm(legC)`; then permissionless: `realign(sqrtP0)` chunks if the 0.3% pool is front-run (loop until `realignDone()`), five `preStage()` calls, then `run()`. Wait 30 min, first `buyback()`.

## Non-negotiables

- No key, seed, or keystore content ever in chat or code; the deployer key is one-time, funds returned after.
- Nothing broadcast/published without Stephen's explicit go for that step.
- If anything reverts mid-sequence: stop, report the exact error, do not re-broadcast (nonces shift the whole address set).
- Report each completed step with real output (tx hashes, Sourcify match URLs, npm versions). No unverified "done".

## Known accepted risks (do not re-fix)

- ~$90k parked USDC can delay launch (no attacker profit) — accepted.
- TWAP sandwich bounded to 2% — accepted. Tick truncation ~0.01% — accepted.
- Safe is 1-of-1; adding a second signer is Stephen's call, any time.

## Inputs the new session needs from Stephen (ask once, in one message)

1. Deploy go (yes/no) for the broadcast itself.
2. Keystore path for the one-time Base deployer (funded with enough ETH for ~24M gas total).
3. Confirmation the manual is live at madbounty.org (or who runs that step).
4. npm publish authorization for SDK/MCP.
