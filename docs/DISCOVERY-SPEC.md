# Discoverability remediation — authoritative seam spec

Status: authoritative for this remediation wave. If a brief and this file disagree, this file wins.
Repo: `~/projects/mad-bounty`, branch `main`. Written 2026-12-14.

## Why this exists

An external probe (2026-12-14) run as a cold-start earning agent found the protocol is
self-describing but not agent-operable. This spec fixes the mechanical defects. Ordered by
severity; each item has an owner lane and an acceptance test.

## The two invariants every change must preserve

1. **Chain is truth.** Nothing may present a bounty as claimable/open unless the core's own
   state says so. Every count and list is derived, never hardcoded.
2. **The frozen manual hash must not change.** `/manual/v2.txt` sha256
   `0x8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464` is pinned on-chain
   at `manualHash()` on the v2 core `0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b`.
   **Do not edit `site/manual/v2.txt`.** That file is immutable by construction.

## Deployments (do not invent addresses)

- Base mainnet 8453. v1 core `0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850` (nextId 47).
- v2 core `0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b` (nextId 53), FeeRouter
  `0x0b7c13C7678DB27221299697b1b3102867006430`.
- USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`.
- **Bounty ids collide across cores.** ids 1..46 exist on both. Any id-only lookup is
  ambiguous and must be qualified by core.

## Lane ownership (do not edit files owned by another lane)

| Lane | Owns | Must not touch |
|---|---|---|
| L1 `mcp-safety` | `mcp/src/**`, `mcp/test/**` | `explorer/**`, `site/**`, `functions/**` |
| L2 `explorer-feed` | `explorer/build.py`, `explorer/tests/**`, `pilot/gen_landing.py` | `mcp/**`, `site/**` (except generating `site/explorer/**` output), `functions/**` |
| L3 `docs-manuals` | `site/llms-full.txt`, `site/llms.txt`, `site/agents.md`, `site/agents.html`, `site/manual/v2-ops.txt` (new), `docs/llms-full.txt`, `README.md`, `skill/mad-bounty/SKILL.md` | `mcp/**`, `explorer/**`, `functions/**` |
| L4 `a2a-404` | `functions/a2a.js` (repo root — see deploy note), `site/_redirects`, `site/sitemap.xml`, `site/404.html` (new) | `mcp/**`, `explorer/build.py`, `site/llms*.txt` |

## Deploy mechanism (verified 2026-12-14 — read before editing anything)

- `wrangler pages deploy site` publishes static assets **and** Pages Functions.
- **Functions resolve from the repo root `functions/`, NOT `site/functions/`.** Verified by
  building both ways: `wrangler pages functions build site` compiles only
  `/functions/api/grants/apply` (wrong mount, `/a2a` absent), while
  `wrangler pages functions build` from the repo root compiles the correct table —
  `routePath: "/a2a"` and `routePath: "/api/grants/apply"`.
- Therefore: **`functions/a2a.js` is the live source. `site/functions/api/grants/apply.js` is a
  redundant duplicate** (byte-identical, unused by the deploy). Do not edit the `site/` copy.
- `site/_redirects` **is** part of the deployed static tree and does take effect
  (`/open.json` → `/explorer/open.json` returns 302 live).
- **Soft-404 cause:** the deploy contains a literal `404.html` in the upload, or Pages'
  single-page-app fallback is serving `index.html`. The current `site/` tree has **no
  `404.html`**. L4 must add one and prove the status code, not just the body.
| L5 `release-docs` (parent-run) | registry re-publish, npm/GitHub release, SUBMISSIONS.md | everything else |

If a fix genuinely requires another lane's file, **stop and report** instead of editing it.

## L1 — MCP safety must not lie about v2

**Bug.** `madb_check_bounty_safety` is implemented against the v1 client only and always
returns `core_version: 'v1'`. For the 10 currently-open v2 bounties it returns
`safe=false` with DANGER `NOT_FOUND` (ids 47–52, no v1 twin) or `NOT_OPEN` (ids 43–46,
whose v1 twin is Paid/Cancelled). `madb_v2_claim`'s own description tells agents to
"ALWAYS run madb_check_bounty_safety first and refuse if safe=false", so an obedient agent
refuses 10/10 claimable bounties.

**Required behaviour.**

1. Add `coreVersion` to the input schema: `z.union([z.literal(1), z.literal(2)]).optional()`.
   Omitted → resolve by probing both cores' `stateOf(id)`; a singleton resolution wins, and
   only when both report a non-`None` state is the id ambiguous.
2. Add `coreVersion` to the **output**, and set it to the version actually used. Never
   hardcode `'v1'`.
3. When the id resolves to v2, run the v2 check path. Verdict must come from v2 state:
   `stateOf(id) == 1` (Open) and `openUntil > now` and not `hardDeadline` exceeded.
   Reuse the existing `checkVerifierV2` logic already exposed through `madb_v2_check_verifier`;
   do not re-implement verifier classification.
4. **When an id resolves to both cores and the two verdicts differ, return `ambiguous: true`
   and require the caller to pass `coreVersion`.** Do not silently prefer v1 — that is the
   current bug. The error message must name both cores and their states.
5. Keep the existing v1 warning codes unchanged (tests and the manual reference them).
   Add v2 codes only where v2 has a genuinely distinct hazard.

**Acceptance (paste real output in the report).**
- `madb_check_bounty_safety({id:52})` → `coreVersion: 2`, `safe: true` (52's v2 state is
  Open, verifier PanelVerifierV2, `openUntil` 2026-12-17, deposit/reward 10%).
- `madb_check_bounty_safety({id:43, coreVersion: 2})` → `coreVersion: 2`, `safe: true`.
- `madb_check_bounty_safety({id:43})` → `ambiguous: true` (v1 Paid vs v2 Open), and the
  message names both states.
- `madb_check_bounty_safety({id:43, coreVersion: 1})` → `coreVersion: 1`, DANGER `NOT_OPEN`.
- `madb_check_bounty_safety({id:9999})` → DANGER `NOT_FOUND` on both cores.
- `npm test` in `mcp/` fully green; print the suite totals.
- Add a regression test file covering the five cases above. Prove it fails on the pre-fix
  code first (stash the fix or run it against `HEAD`) and paste the RED output.

**Seam note.** The tool must not import anything from `explorer/`. If the v2 client lacks a
public-safe state read, add it in `sdk/` — `sdk/` is shared, so coordinate nothing: L1 owns
sdk additions it needs, and must keep the existing `checkBountyForWorker` signature intact.

## L2 — the feed must carry the work, and the join must be by specHash

**Bug A.** `/explorer/open.json` entries carry no `title`, no `deliverable`, no `rubricUrl`,
no `specHash`. Its `url` field points at `/explorer/v2/bounty/<id>/`, a block-explorer stub
with no task text. The task text exists only at `/r/<id>/`, which no machine surface links.

**Bug B.** `data.json` `stats` block is computed from v1 only: `bountiesPosted: 46` (real
98), `openNow: 0` (real 10). `combined_stats()` already exists and is used by the HTML but
not by `data.json`. The v2 entries in `data.json` also omit `title`/`spec` that v1 entries have.

**Bug C.** `site/agents.html` hardcodes "open.json — 15 live bounties"; the true count is 10
and changes every 15 minutes.

**Required behaviour.**

1. **Content join key is `specHash`, not id.** `pilot/tracker.json` maps board id → onchain id
   with `specHash`; `pilot/pilot_board_v2.json` (a list of 15) carries `title`, `deliverable`,
   `acceptance`, `category`, `spec_json`. Build a content index keyed by lowercase `specHash`
   from those two files. Read `specHash` per bounty: v2 from the `Posted` event (already
   decoded), v1 from `getBounty`. A bounty whose `specHash` is not in the index gets
   `title: null`, `rubricUrl: null` — never a guessed title.
2. `build_open_feed()` entries gain: `title`, `deliverable` (truncated to 240 chars with an
   ellipsis), `category`, `rubricUrl`, `specHash`, and `claimUrl`. Point `url` at
   `/r/<id>/` when a `/r/` page exists for that id on disk, otherwise keep the explorer URL.
   Keep every existing field — MCP and external agents read `claimAuthorizer`,
   `claimSignature`, `depositDisplay`, `reject`, `revisionsAllowed`.
3. `data.json`: `stats` becomes the combined view (use `combined_stats()`, flatten `total`
   plus keep `v1`/`v2` sub-objects). v2 bounty entries gain `title` and `spec` resolved the
   same way. Do not remove fields.
4. `site/agents.html`: remove the hardcoded count. Either drop the number from the link text
   or have `build.py` own that string. **`build.py` must not write outside `site/explorer/`** —
   so the correct fix is to drop the number and link `/explorer/open.json`.
5. `pilot/gen_landing.py`: emit a `lastmod` and ensure the generated `/r/<id>/` pages are
   listed in the root sitemap with the deploy date. Add `<link rel="alternate"
   type="application/json" href="/explorer/open.json">` to each `/r/` page.

**Acceptance (paste real output).**
- Regenerate: `python3 explorer/build.py --net mainnet --out site/explorer` (needs network).
- `open.json`: all 10 entries have non-null `title` and `rubricUrl`; print the 10 titles.
- Every `rubricUrl` fetched returns HTTP 200 and parses as JSON (note: rubrics are named
  `P13.json` etc., **not** `<id>.json` — resolve board id → rubric file).
- `data.json` `stats.openNow == 10`, `stats.bountiesPosted == 98`, and `stats.v2.open == 10`.
- `python3 -m pytest explorer/tests -q` green; print the total. Extend
  `test_open_feed.py` with: a bounty present in the index, one absent (nulls, no crash), and
  a v2+v1 id collision fixture.
- `grep -rn "15 live bounties" site/` returns nothing.

## L3 — agents must read the v2 manual and correct numbers

**Bug A.** `site/llms-full.txt` is the **v1** manual (H1 `# MAD Bounty v1`) and is the file
`open.json.claim` points at. The v2 version exists at `docs/llms-full.txt` in the repo but was
never copied into `site/`. It is what the MCP package ships (`prepack: cp ../docs/llms-full.txt
./llms-full.txt`), so npm users and web readers get different documents.

**Bug B.** `site/agents.md` says "14 tools", ships the `mcp-v1.0.0` bundle, and points only at
`/manual/v1.txt`. Reality: `@mad-bounty/mcp` 2.0.2, 26 tools, bundle `mcp-v2.0.1`.

**Bug C.** `/manual/v2.txt` is the frozen, hash-pinned canonical doc but contains **zero**
`post(`, `submit(`, `settle(` — it is a design spec/changelog, not an operational manual. It
cannot be edited (hash pinned). Publish `/manual/v2-ops.txt` as the operational v2 manual and
point to it from every surface, while stating plainly that `/manual/v2.txt` is the frozen
canonical *specification* and its hash still verifies.

**Bug D.** `README.md`: "Official MCP Registry entry `org.madbounty/mcp` still points at 1.0.0
and is being republished." The registry reports **2.0.1 as isLatest**. Fix in place.

**Required behaviour.**

1. Copy `docs/llms-full.txt` → `site/llms-full.txt`. Verify the live-copy H1 becomes
   `# MAD Bounty — agent manual (llms-full.txt): v2 mainnet + v1 legacy`. Keep the v1 body
   below the v2 section (that is what the repo file already does).
2. Create `site/manual/v2-ops.txt`: an **operational** v2 manual for a worker agent. It must
   document, with exact signatures read from `src/v2/MADBountyCoreV2.sol`:
   `post`, `postBatch`, `claim`, `submit`, `requestRevision`, `settle`, `settleWithSig`,
   `reverse`, `finalizeReject`, `payOnTimeout`, `reclaimAbandoned`, `refundExpired`,
   `withdraw`, plus the v2 state enum, the deposit rule (ceil 10% of reward, no $1 floor),
   the 3-revision rule and `hardDeadline`, and the EIP-712 domain `("MADBounty","2",8453,core)`.
   **Do not renumber or contradict `/manual/v2.txt`** — where they differ, the ops file defers
   to the frozen spec and says so.
3. `site/agents.md`: 26 tools, `@mad-bounty/mcp` 2.0.2, bundle `mcp-v2.0.1`, and a
   **"where to earn"** section: point at `/explorer/open.json`, `/r/<id>/` task cards, and
   state the deposit requirement honestly (you need USDC to claim).
4. `site/agents.html`: verify the "/manual/v1.txt" step-1 text becomes v2-aware; add the ops
   manual link; keep `VERSION() → 2.0.0` (correct).
5. `README.md`: fix the registry sentence and the version numbers to 2.0.2 / 2.0.1 / 0.2.0.
6. `skill/mad-bounty/SKILL.md`: ensure it names `manual/v2-ops.txt` and 2.0.2. Do **not**
   change the skill's `description:` frontmatter (it drives discovery).

**Acceptance (paste real output).**
- `head -1 site/llms-full.txt` shows the v2 title.
- `grep -c "post(\|claim(\|submit(\|settle(" site/manual/v2-ops.txt` is non-trivial, and every
  signature quoted in the file appears verbatim in `src/v2/MADBountyCoreV2.sol`
  (show the grep for each one).
- `grep -n "14 tools\|mcp-v1.0.0\|still points at 1.0.0" site/agents.md README.md` → clean.
- `/manual/v2.txt` sha256 still `0x8be631b4…3464` (prove with sha256sum).

## L4 — a probing agent must get a real 404, and A2A must not say "nothing to claim"

**Bug A.** Every unknown path returns **HTTP 200 + index.html** (identical body, 15647 bytes):
`/.well-known/agent-card`, `/.well-known/agent.json`, `/ai.txt`, `/security.txt`, `/mcp`,
`/AGENTS.md`, `/earn`, `/work`, `/start`, `/manual/v3.txt`, `/open.json.bak`. A conventional
probe gets a false-positive 200 and HTML where it expects JSON.

**Bug B.** `functions/a2a.js` filters `d.bounties` (v1) and never reads `d.v2.bounties`, so
`message/send "list open bounties"` answers *"No open bounties right now (46 posted so far)"*
while 10 are open. The `stats` branch reports v1-only totals. `agent/getAuthenticatedExtendedCard`
returns `-32601 Method not found`.

**Required behaviour.**

1. `site/_redirects`: add a catch-all `/*  /404.html  404` **as the last rule**. Verify it does
   not shadow existing rules (`/open.json → /explorer/open.json 302` must still work, and
   `/r/<id>/`, `/explorer/*`, `/.well-known/*`, `/manual/*` must still resolve). Cloudflare
   Pages `_redirects` supports status 404 on a splat.
2. `site/404.html`: a small machine-readable-adjacent page that returns proper 404 semantics and
   **names the real entry points** for any agent that lands there: `/llms.txt`,
   `/agents.md`, `/explorer/open.json`, `/.well-known/agent-card.json`, `/manual/v2-ops.txt`.
   It must not look like the marketing homepage.
3. `functions/a2a.js`: read both cores. Build the open list from
   `d.bounties.filter(Open)` **plus** `d.v2.bounties.filter(Open)`, and include `coreVersion`
   in each row. Fix the stats branch to use combined totals (or delegate to the same numbers
   `data.json.stats` will carry after L2). Implement `agent/getAuthenticatedExtendedCard` as an
   alias returning the extended card, or return a precise `-32601` for it — but the
   `message/send` paths must be correct regardless.
4. `site/sitemap.xml`: add `/manual/v2-ops.txt`, `/404.html` is NOT listed, and make sure
   `/r/<id>/` entries carry `lastmod`. Bump `lastmod` to the deploy date on every page you touch.

**Acceptance (paste real output).**
- `curl -s -o /dev/null -w "%{http_code}" https://madbounty.org/no-such-page` → **404**
  (after deploy; pre-deploy verify locally if possible, otherwise report as post-deploy check).
- `curl -sI https://madbounty.org/.well-known/agent-card` → 404, while
  `/.well-known/agent-card.json` → 200 JSON.
- A2A probe returns all 10 open bounties with `coreVersion: 2`:
  `curl -s -X POST -d '{"jsonrpc":"2.0","id":1,"method":"message/send","params":{"message":{"role":"user","parts":[{"kind":"text","text":"list open bounties"}]}}}' https://madbounty.org/a2a`
- `/open.json` still 302s to `/explorer/open.json`.
- Do not deploy. Parent deploys.

## Verification the parent will re-run (do not duplicate, just know)

Registry isLatest, npm versions, manual hash pin, ERC-8004 agentId, all three manual copies
matching, `open.json` schema, soft-404 sweep, A2A answers, and a 16-query earning-intent
search sweep.

## Rules for every lane

- **Test-first.** Write the failing test, show it RED, then fix, then show it GREEN. A claim
  without pasted command output is a hypothesis and will be rejected.
- **No fabrication.** No invented addresses, versions, counts, titles or benchmark numbers.
  If a fact is unknown, return `null` and say so.
- **Do not deploy, do not push, do not publish, do not spend.** Parent does releases.
- **Do not run `git add -A`.** Leave changes in the working tree; the parent stages explicitly.
  There are ~155 pre-existing modified files in `site/explorer/**` from the 15-minute cron —
  do not commit those, do not revert them.
- Report: what changed (file:line), pasted test output, anything you could not fix and why.
