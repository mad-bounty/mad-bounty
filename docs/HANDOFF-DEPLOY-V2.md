# HANDOFF — MAD Bounty v2 mainnet deploy & verification

## Context (read first, in this order)

- Repo: `~/projects/mad-bounty`, branch `main`, commit `eb9e8f2fd0f079380c9a28fa9cd6ba400e81771e` (pushed to `mad-bounty/mad-bounty`; last code change was `13fbbd1`, everything after is docs + deploy-prep).
- Canonical spec: `release/manual/v2.txt` (frozen; sha256 `0x8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464` — identical to `MANUAL_HASH` in the deploy script and to the site copy `site/manual/v2.txt`, committed).
- All 4 pre-deploy decisions closed by Stephen (Feddas): ① second review done (R2 + Slither + auditcode swarm — 0 confirmed findings), ② treasury = Safe `0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409` (Base, 1-of-1, owner = old EOA `0x4a14…5aF7`; second signer optional, can be added anytime), ③ manual approved, ④ deploy approved contingent on the below.
- External audit (IMD job `119b6e23`) found 5 valid issues — ALL FIXED in commit `13fbbd1`: (1) buyback TwapWindow gate until genesisAt+1800s, (2) realignment moved out of `run()` into permissionless chunked `realign(limit)` (REALIGN_CHUNK=1M MAD, REALIGN_MAX=5M), (3) realign proceeds `realignUsdc` paired into core LP, (4) cooldown rollback when fill <20%, (5) slot0 SPL precheck.
- Test state at `13fbbd1`: 333 non-fork, 46 fork (Base mainnet fork), 0 failures. Genesis invariants 256 runs each. `test/v2/DeployV2Mainnet.t.sol` predicts the real Genesis CREATE2 address.

## Credentials (already on this machine — do NOT ask Stephen for these)

- **Deployer key:** `~/.secrets/madb-mainnet-deployer.key` → address `0xe29bcf26f87912ebd9A98ed7cFc8eFEd513F153F` (nonce 9 on Base). Invoke: `--private-key "$(cat ~/.secrets/madb-mainnet-deployer.key)"`. Stephen funds it with 0.001 ETH before broadcast — verify with `cast balance 0xe29bcf26…153F --rpc-url https://mainnet.base.org` before step 3.
- **npm auth:** `~/.npmrc` contains a valid `//registry.npmjs.org/:_authToken`; verified `npm whoami` → `madbounty`. Publish authorization: given.
- **GitHub push:** token at `~/.hermes/.flop-gh-token`, user GGBossman, remote `https://github.com/mad-bounty/mad-bounty.git`.

## Deploy plan (execute top to bottom)

1. **Preflight** (no sign-off needed):
   - `git -C ~/projects/mad-bounty fetch && git status` — confirm clean at `eb9e8f2`.
   - Re-run full suites: `forge test --no-match-path 'test/Fork*'` then `forge test --match-path 'test/Fork*' --fork-url https://mainnet.base.org`. All green required.
   - `sha256sum release/manual/v2.txt` must equal `0x8be631b4…3464` (site copy `site/manual/v2.txt` already committed, same hash).
   - Confirm deployer funded: `cast balance 0xe29bcf26f87912ebd9A98ed7cFc8eFEd513F153F --rpc-url https://mainnet.base.org` ≥ 0.001 ETH.
2. **Publish the manual** so `https://madbounty.org/manual/v2.txt` serves the frozen file (byte-identical). The site is on Cloudflare; publishing = pushing `site/` to `main`. After hosting, `curl -s https://madbounty.org/manual/v2.txt | sha256sum` must match `MANUAL_HASH`. Do not proceed until it does — the contract pins the hash.
3. **Deploy** from the one-time key:
   - `cd ~/projects/mad-bounty && forge build && forge script script/DeployV2Mainnet.s.sol --rpc-url https://mainnet.base.org --private-key "$(cat ~/.secrets/madb-mainnet-deployer.key)" --broadcast`
   - Deploy order is nonce-critical (n0=9: FeeRouter → core → router.setCore → Genesis CREATE2 → core.setMad → adapters, nonces n0..n0+8). The script's post-deploy asserts verify all wiring; treat any assert failure as STOP, do not retry blindly (nonces shift the whole address set).
   - Record every tx hash; update `deployments/base-mainnet-v2.json`.
4. **Verify on Sourcify** — all 9 artifacts (router, core, vault impl, Genesis, MADToken, BuybackBurner, adapters). Target: `exact_match` for every contract, like the Sepolia run (9/9).
5. **Post-deploy checks**: `cast call` the router/core/Genesis — `core()`, `mad()`, `token()`, `burner()`, treasury wiring, manualURI/manualHash on the core, deployer holds no powers, leftover ETH returned to the deployer.
6. **Publish SDK + MCP**: follow `mad-bounty` skill `references/package-release-checklist.md` exactly (sdk 2.0.0 first, then mcp/ai-sdk ranges — both already pinned `@mad-bounty/sdk ^2.0.0`, `VERSION` const in `mcp/src/server.ts` already 2.0.0, `mcp/server.json` needs fresh `fileSha256`, lockfiles regenerate after sdk publish, npm pack + outside-workspace install test). npm whoami = `madbounty`.
7. **Launch day (separate, later)**: from the Safe — `arm(legC)`; then permissionless: `realign(sqrtP0)` chunks if the 0.3% pool is front-run (loop until `realignDone()`), five `preStage()` calls, then `run()`. Wait 30 min, first `buyback()`.

## Non-negotiables

- No key, seed, or keystore content ever in chat or code; the deployer key is one-time, funds returned after.
- The broadcast (step 3) and each npm publish need Stephen's explicit go in the new session.
- If anything reverts mid-sequence: stop, report the exact error, do not re-broadcast (nonces shift the whole address set).
- Report each completed step with real output (tx hashes, Sourcify match URLs, npm versions). No unverified "done".

## Known accepted risks (do not re-fix)

- ~$90k parked USDC can delay launch (no attacker profit) — accepted.
- TWAP sandwich bounded to 2% — accepted. Tick truncation ~0.01% — accepted.
- Safe is 1-of-1; adding a second signer is Stephen's call, any time.

## Only input still needed from Stephen

1. Deploy go (yes/no) for the broadcast itself, after he funds `0xe29b…153F` with 0.001 ETH.
