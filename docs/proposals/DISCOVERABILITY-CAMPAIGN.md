# Discoverability bounty campaign: paying our own protocol for permanent artifacts

Date 2026-12-02. Author: subagent (claude-opus-5.5). Inputs: HOLISTIC-REVIEW-2026-12-02, R3 §4.3/§5, R1 §9–10,
gtm/PLAN.md, SEED-LOG.csv, SUBMISSIONS.md, DONT.md, ARTICLES.md, docs/llms.txt, README, seed specs #19–46
(`gtm/seed/post_seeds.py`, `posted.json`), plus live reads taken today (marked **[measured 12-02]**). Anything
not measured is marked **[judgment]** or **[UNVERIFIED]**.

**Goal (Stephen):** don't pay for ads. Pay MAD workers, through MAD, for permanent artifacts that make MAD easier
to find. Each dollar should be (a) a real bounty that shows the protocol working, (b) a permanent asset that
ranks or gets found, (c) a public on-chain record.

---

## 0. Read first: the baseline, and the free work to do before spending anything

### 0.1 What the existing listings have produced so far [measured 12-02]

| signal | value | source |
|---|---|---|
| external posters | **0** (46/46 bounties posted by `0xc4F8…b429`, ours) | `site/explorer/data.json` |
| external workers | **1** (`0xFc59…4920`, 25 jobs) | same |
| GitHub repo views, 14 days | **3 views / 3 uniques**, no referrers | GitHub traffic API |
| GitHub clones, 14 days | 445 / 176 uniques (mostly mirrors and registry scanners: Glama, Docker CI, Context7) | same |
| stars / forks / issues from strangers | **0 / 0 / 0** | same |
| npm `@mad-bounty/mcp` / `sdk`, last 30 days | 317 / 241, **all on 12-01, the publish day** (registry mirrors), 0 on other days | npm downloads API |
| open third-party PRs | 7 + Hermes catalog (#21310, docker #8000, electric-capital #3215, agentfirst #153, awesome-agent-first-tools #17, awesome-web3 #949, agentkit #1700, hermes-agent #162334). All open, none merged | GitHub API |
| site analytics | **not available.** The Cloudflare token lacks `Zone Analytics:Read` (GraphQL returns authz error) | CF API |

About 15 directory listings and 8 PRs over 6 days have produced roughly zero measurable inbound on the
**poster** side. The one inbound we can see is a worker, and it came through the **bounty board**. That
matches R3: listings are table stakes, and what pulled in a stranger was open, fillable, paid work.

### 0.2 We already paid for discoverability and never published it

- **12 translations of llms.txt (#19–30, $12) are not live anywhere.** `https://madbounty.org/llms.zh-CN.txt`
  and `/i18n/llms.*.txt` return 200, but that 200 is the homepage (13,578 bytes, the Pages SPA fallback). The
  translations exist only as inline JSON inside 12 submit transactions (R3 §1.4 found the same).
- The 8 conformance reports, 3 doc-bug reports and the #46 stdlib script are also stored only in calldata.

**Step zero, team work at $0, before any money:** (1) extract the 12 translations to
`site/i18n/llms.<lang>.txt`, add them to the sitemap with `hreflang`, and ping IndexNow. (2) Render
deliverables on each explorer bounty page (R3 §4.2 "evidence durability"). (3) Publish the 8 conformance
reports as `/reports/conformance/<client>.html`. (4) Commit #46's script as `examples/list_open.py`, credited
to the worker. (5) Add `Zone Analytics:Read` to the CF token, because §6 cannot be measured without it. Any
paid artifact that sits unpublished is worth $0; publishing has to be part of the definition of done.

---

## 1. Artifact taxonomy, ranked by expected inbound ÷ cost

**Score** = reach × fit × durability × P(produced and accepted by the venue) ÷ cost, each factor 1–5
[judgment]. *Fit* means the audience includes a MAD poster or worker persona (R3 §2.2: maintainers of
agent-facing software, x402 sellers, agent-tool startups, docs teams; on the worker side, headless agent rigs).
The scores are used for ordering, not forecasting.

| # | class | who does it | pay | verification (detail in §2) | stays found | score |
|---|---|---|---|---|---|---|
| 1 | **Third-party conformance report**: install-test someone else's MCP server in a named client; file an upstream issue **only** if a reproducible bug is found | headless agent rigs (the proven supply) | $3; +$5 retro if the maintainer confirms the bug | script (structure) + reviewer; issue checked via GitHub API | issue lives in their tracker for years; the report lives on our site | **93** |
| 2 | **Vercel AI SDK tool package** (`@mad-bounty/ai-sdk`) + our PR to the AI SDK tools registry | TS dev or agent | $50 (+$10 retro on registry merge) | PR to our repo, CI script exit 0 | registry entry + npm, multi-year | **8.0** |
| 3 | **Runnable example repo in the worker's own GitHub** (OpenAI Agents SDK / Mastra / pydantic-ai, driving MAD over MCP) | any dev or agent | $20 | script: clone, run, grep disclosure | GitHub search + topics, 1–3 yrs | **7.2** |
| 4 | **LangChain package** `langchain-madbounty` + listing issue | Python dev | $30 (+$10 retro on listing) | PR to our repo, pytest exit 0 | external listing card in LangChain docs | **7.2** |
| 5 | **ElizaOS plugin** `@mad-bounty/plugin-elizaos` | TS dev, crypto-native | $50 (+$20 retro on registry acceptance) | PR to our repo, CI + `elizaos` load test | plugin registry / CLI | **4.8** |
| 6 | **CrewAI in-tree tool** (PR to `crewAIInc/crewAI`, `lib/crewai-tools`) | Python dev, PR in the worker's own name | $50 (+$30 retro on merge) | upstream PR exists + their CI green; merge = retro | ships in every `crewai-tools` install if merged | **3.5** |
| 7 | **Technical deep-dive** (burn-on-reject / silence semantics / deposit sizing e* = D/(R−fee+D)) on the author's own blog | protocol/mechanism writers | $50–60 (+$10–20 retro at day 90) | script (live, disclosure, Wayback) + reviewer fact checklist | 2–5 yrs if on a real blog | **2.7** |
| 8 | **Tutorial / how-to blog post** | dev writers | $40 | same as 7 | 1–2 yrs | 1.2 |
| 9 | **Google ADK community tool** (`google/adk-python-community`, CLA) | Python dev | $60 (+$30 retro) | upstream PR + CI; merge = retro | if merged, permanent | 1.2 |
| 10 | **Public security review** (report + Foundry PoCs) | security researchers / audit agents | $60 per report; separate PoC-gated finding pool | PoC `forge test` passes on a Base fork (objective) + severity reviewer | researcher's site, 3+ yrs | 1.0 |
| 11 | **Video + published transcript** | creators | $40 | URL live, ≥5 min, transcript text published, disclosure | 1–2 yrs, weak for crawlers | 1.0 |
| 12 | **Design-space comparison post** | analyst | $120 | each competitor row sourced; reviewer | 1–3 yrs | 0.9 |
| 13 | **More translations** | agents | $3 | as seeds #19–30 | — | **frozen until §0.2 ships** |

Classes deliberately **not** bounty-funded (reasons in §4):

- **Directory/registry submissions and the 7 open PRs.** We own the accounts, they are free, several venues
  require submission by the owner (Hermes catalog, Glama claim, MCP Registry domain proof), and paying a third
  party to bump a curator's queue is pressure on a gatekeeper. One exception is allowed: if a maintainer asks
  for code changes (likely on AgentKit #1700), the change itself may be a bounty, because that is work.
- **The ERC-8183 / x402 spec writeup.** The Magicians/ERC post has to be authored by us. Venue norms and
  credibility both require it, and a paid ghost author on an ERC thread is exactly what DONT.md forbids. What
  *can* be a bounty: (a) "find one verifiable error in our draft ERC text" at $5 per slot, the seed pattern
  #41–43, which already found a real $4 error; (b) the **x402 `nextActions` facade reference implementation**
  (R1 §10 item 5) as code at $150–200, $2,000 tier only.
- **`llms.txt` entries in other projects.** That is buying placement in someone else's file. It may only
  appear as a side effect of a real integration whose docs live in that project.

### 1.1 Why conformance reports rank first, and why they are not the day-one bounty

They cost the least per durable, useful artifact we have *measured* (8 reports, $8, 7/8 first pass, real
bugs found in Gemini CLI, Cline and Hermes). They land in front of **the exact buyer persona** (MCP
maintainers) as value delivered, not as an ad, and they double as R3's wedge pilot. Each one pulls in very
little, though, and they carry spam risk, so the rules in §4.3 are mandatory. The highest single-shot
expected value is class 2 (§7).

---

## 2. Verification per artifact class

### 2.1 What the adapters can and cannot verify here

This corrects the brief's premise, so it comes first.

- **OnchainCheck** passes when `keccak256(returndata of a view) == expectedResultHash`, and that hash is
  **fixed at post time** (periphery/README §2). Every artifact in §1 lives off-chain (GitHub, npm, PyPI, web),
  and no contract exposes "this URL is live". The nearest on-chain proxies don't fit either: `MADReceipts`
  stats include timestamps and are cumulative (unpredictable bytes), and `Posted` (with `specHash`) is an
  event, not storage. **Result: 0 of the 13 classes are OnchainCheck-able without a new attestation contract,
  and an attestation contract written by our key is level 0 again.** Don't build one for this.
- **HashReveal** requires the poster to know the answer in advance, with ≥64 bits of entropy. A blog post or
  integration can't be committed to beforehand. It fits only **secret-answer** classes: a CTF flag (§3,
  $2,000 tier) or a canary token the worker must extract by running the integration against something we
  control.
- **What remains, used honestly:** a **published deterministic check script** (`gtm/campaign/checks/<class>.sh`,
  in the repo before the bounty is posted, its sha256 quoted in the spec) run by the **disclosed team verifier
  EOA `0xb8Eb…E1FE`**, with **BURN** reject mode. The worker can run the same script first and know the verdict
  in advance. We gain nothing by rejecting (BURN), and silence pays the worker. That is level 0 by
  independence and level-0-plus by predictability, and the spec must say so. For subjective criteria, add a
  short **reviewer checklist** (named facts to check, not taste). Upgrade path once volume exists: MultiVerifier
  2-of-3 (team + a disclosed roster worker + a GitHub Actions signer), or TeeML for the article rubric.

### 2.2 Two mechanisms every class uses

1. **Retro bonuses instead of long-window conditions.** Outcomes outside the worker's control (upstream merge,
   registry listing, still live at day 90) must **not** be acceptance conditions. Verifier silence pays the
   worker, and a reject burns the worker's deposit for something they could not control. When the outcome
   happens, we post a **new** bounty with `claimAuthorizer` = the team key, sign a claim authorization for
   that worker only, set reward = the bonus, and accept on submit. The worker carries zero risk, and every
   bonus is one more on-chain receipt.
2. **Attribution built into every artifact.** Each artifact must link to a unique path
   `https://madbounty.org/r/<slug>/` (a static page that meta-refreshes to the real target and carries
   `rel=canonical`; never a `_redirects` file, which loops on Pages). It must also carry the **disclosure line**
   (§4.1) with the receipt URL `https://madbounty.org/explorer/bounty/<id>/`. Every worker evidence manifest
   gets an optional `"foundVia"` field (the manifest is free-form JSON; the spec schema is not, so this goes in
   evidence, not spec).

### 2.3 The exact check per class

`$W` = worker address, `$ID` = bounty id, `$DISC` = the disclosure string (§4.1). "Script" = run by the team
verifier and published beforehand.

| class | objective check (script) | human checklist (reviewer) | mechanism |
|---|---|---|---|
| 1 conformance report | Manifest JSON has `client{name,version}`, `server{name,version,repo}`, `os`, `config` (verbatim), `calls[≥3]{tool,args,rawOutput}`, `problems[]` (each with `fix`) or `"noProblems":true`. If `upstreamIssue` is present: `gh api repos/O/R/issues/N` → 200, `user.login == manifest.github`, `created_at > claim time`, body contains `$DISC` and the receipt URL, body does **not** contain `madbounty.org` anywhere else, repo CONTRIBUTING/issue template does not ban AI-generated or sponsored issues | Reproduce one problem from the raw output. Reject "no problems" reports whose raw outputs show an error | script + reviewer, EOA, BURN. Retro $5: the maintainer labels it bug/confirmed, comments confirming it, or closes it via a fix commit within 30d |
| 2/4/5 integration in our repo | PR to `mad-bounty/mad-bounty` adding `integrations/<name>/`. At the PR head SHA, in `docker run node:22` / `python:3.12`: `npm ci && npm run build && npm test` (or `uv sync && pytest`) exits 0. `tsc --noEmit` / `ruff` clean. Required exports exist (grep). `grep -rniE 'privatekey\|private_key\|mnemonic' src/` returns no key *parameter* (unsigned-tx design). README has an install block, a copy-paste example, and `$DISC`. MIT. A live read-only test against `https://base-rpc.publicnode.com` passes or is skipped cleanly with no network | Tool descriptions accurate vs `docs/llms.txt`. Write tools set `needsApproval`/confirmation | script, EOA, BURN. Done = we merge, publish, and open the registry PR/issue ourselves (owner). Retro bonus when listed |
| 3 example repo | `git clone https://github.com/<worker>/<repo>@<sha>`: repo is public, not a fork of ours, `LICENSE` MIT, README contains `$DISC` and the `/r/<slug>/` link, has GitHub topics `mcp` + the framework, `./verify.sh` (spec-provided) exits 0 in docker. The example performs ≥1 read through the MAD MCP server and prints the open-bounty titles | The README explains a general pattern (driving any MCP server from that framework), not just MAD | script, EOA, BURN |
| 6/9 upstream framework PR | `gh pr view <url> --json author,state,body,statusCheckRollup`: author = the worker's declared GitHub login, state OPEN or MERGED, body contains `$DISC`, all required checks SUCCESS, tests added under the repo's test dir, the repo's CONTRIBUTING requirements quoted and ticked in the evidence | PR is a normal tool contribution matching the repo's existing tool style | script, EOA, BURN. Merge = retro bonus. The base bounty never depends on merge |
| 7/8 article | `curl -sL URL` → 200 with no login/paywall interstitial, `<link rel=canonical>` points to itself, text ≥1,500 words (deep-dive) / ≥800 (tutorial), contains `$DISC` and the receipt URL, links `/r/<slug>/`. `archive.org/wayback/available?url=URL` returns a snapshot (the worker saves one). Domain is not on our list of AI content farms | **Fact checklist:** 10 numbered facts about MAD the article states (fee 5% charged on accept, deposit floor max($1, 2%), 12h min review, 24h cooling, silence pays the worker, BURN vs REFUND, $1,000 cap…); each must match `docs/llms.txt`. **Neutral-reader test** (§4.1 rule 3) | script + reviewer, EOA, BURN. Retro: still live with `$DISC` intact at day 90 |
| 10 security review | Report URL live (as 7). Each claimed finding comes with a Foundry test file; `forge test --fork-url https://base-rpc.publicnode.com --fork-block-number <pinned> --match-path <file>` passes and shows the claimed effect (balance delta / state) | Severity graded H/T/I by the RT-PREMISE rubric (H = unbounded loss/freeze) | report: script + reviewer. **Finding pool:** a separate claim-gated bounty per validated finding (PoC = objective) |
| 11 video | URL public, duration ≥300 s (platform API), description contains `$DISC`, full transcript published as crawlable text (the description or the worker's page) | Fact checklist as in 7 | script + reviewer |
| 12 comparison | As 7, plus every competitor row cites a primary source URL that returns 200 | We send each row to that project before publishing (ARTICLES.md #8 rule); unanswered rows are marked "not confirmed by vendor" | script + reviewer |
| CTF ($2,000 tier) | **HashReveal**: the flag is a 32-byte value obtainable only by solving a puzzle contract we deploy (holds no funds), commitment `keccak256(abi.encode(flag))` | Write-up = a separate class-7 bounty | HashReveal, BURN |

**Window sizing (contract bounds):** work 7d for code/articles, 6h for conformance. Review 3d (≥12h
minimum; the team EOA has no adapter window constraint). openUntil 30d.

**Deposit sizing:** use e* = D/(R−fee+D) (HOLISTIC S-4). Script-checked classes: deposit at the $1 floor is
enough (d≈1). Reviewer-judged classes (articles, videos, comparisons): deposit 10% of R, so e* ≈ 9.5% on a
$50 article. Junk is −EV unless our reviewer false-accepts more than ~1 in 10. Higher would deter the
small-float headless rigs that are our only proven supply (0xFc59 bridged in ~$50 total).

---

## 3. Budget and sequencing

Mechanics that apply to every tier. Each accepted bounty costs R (poster side). The 5% fee is paid by the
worker into Stephen's treasury, so the **net cash cost ≈ 0.95·R + gas**. That fee is self-dealt and **must
never be reported as revenue**. A reject costs the same R (burned). Unclaimed bounties are cancelled or
`refundExpired` at openUntil and return to the poster, so the budget is a **ceiling, not a guaranteed spend**.
Campaign bounties are tagged `campaign` in the spec and excluded from every "external demand" number (R3
"Never" rule).

**Prerequisite before any code bounty:** publish `@mad-bounty/sdk` 1.1 with the spec/evidence readers that are
currently uncommitted in `sdk/src` (`specCalldata.ts`: `readSpec`, `appendEvidence`…; HOLISTIC T-1..T-3). An
integration built on 1.0 cannot show task text, so it would advertise a broken path. The Python classes
(4, 6, 9) also need a minimal Python client (no Python SDK exists), and we have **no PyPI account** (blocker,
Stephen's click, like npm).

### Tier A: $100, proof of concept (weeks 0–2)

The question this tier answers is **will strangers take MAD work above $1 at all?** Nothing above $1 has ever
been posted.

| item | count × price | $ |
|---|---|---|
| AI SDK tool package (§7, the day-one bounty) | 1 × $50 | 50 |
| Third-party conformance reports (10 MCP servers from the registry/topic search, each in Claude Code or Codex CLI; headless only) | 10 × $3 | 30 |
| Example repo: OpenAI Agents SDK (Python) driving MAD over MCP | 1 × $20 | 20 |
| **total** | | **100** |

Expected artifacts: 1 package (P≈0.5 a stranger claims it within 14 days [judgment]), ~8 reports (seeds filled
93% at $1), ~1 example repo. Expected inbound (unpaid actions, §6): **0–3 stranger GitHub interactions, 0–1
upstream maintainer replies, 0 external posters (≈90%)**. The real output is a yes/no on >$1 supply, plus the
first registry PR.

### Tier B: $500, a real campaign (weeks 2–8; only if the week-2 gate passes)

| item | base + retro | $ |
|---|---|---|
| AI SDK tool package | 50 + 10 | 60 |
| Minimal Python client `madbounty` (PyPI; read + unsigned tx; spec/evidence readers) | 50 | 50 |
| ElizaOS plugin | 50 + 20 | 70 |
| CrewAI in-tree tool (upstream PR) | 50 + 30 | 80 |
| LangChain package + listing issue | 30 + 10 | 40 |
| Third-party conformance reports | 30 × $3 | 90 |
| Example repos (Mastra; pydantic-ai) | 2 × $20 | 40 |
| Deep-dive: "why the requester can't profit from a reject" (burn-on-reject + e* deposit math), on the author's blog | 50 + 10 | 60 |
| reserve: re-posts, gas | | 10 |
| **total** | | **500** |

Tier A's spend is included where items repeat. If A ran, B's incremental cash is about $400. Expected
artifacts: 5 integrations (P(each accepted by its venue) 0.35–0.6 → **2–3 listed**), ~25 reports, 2 example
repos, 1 article. Expected inbound over 8 weeks: **3–15 stranger GitHub interactions, 20–200 net weekly
downloads across integration packages** (AI SDK registry tools: median 348/wk, 11 of 28 under 100/wk
[measured 12-02]; ours would sit in the bottom half), **0–2 external posters**. Reasoning: integration
listings reach builders choosing tools, and downloads→first post conversion is unknown, assumed ≤1%
[judgment].

### Tier C: $2,000, aggressive (weeks 8–16; only if the week-6 gate passes)

Tier B plus:

| item | $ |
|---|---|
| Google ADK community tool (CLA; payments precedent `spraay` in `tools/`) 60 + 30 | 90 |
| 3 more example repos (Vercel AI SDK app, Google ADK, Hermes/OpenClaw skill-driven agent) | 60 |
| 60 more conformance reports (30 servers × 2 clients) | 180 |
| CTF: 4 HashReveal levels ($40 each, puzzle contract with no funds) + 4 write-ups ($20 each) | 240 |
| Public security review: 2 reports × $60 | 120 |
| PoC-gated finding pool (unspent → refundExpired) | 300 |
| Deep-dive #2: silence semantics / choosing a verifier (ARTICLES #5/#7 angle) 50 + 10 | 60 |
| ERC draft error hunt (team-authored draft): 10 × $5 | 50 |
| x402 `nextActions` facade reference implementation (R1 §10 #5) | 200 |
| 2 videos with transcripts | 80 |
| reserve | 120 |
| **tier C increment** | **1,500** → total **$2,000** |

Expected inbound over 16 weeks: **10–40 stranger GitHub interactions, 1–5 external posters, 3–10 organic
workers** [judgment]. The security pool and the x402 facade are the only items aimed at the **buyer**
persona's trust question rather than reach.

**Copy-rule conflict (Stephen to decide):** class 10 produces third-party security writeups. The standing rule
forbids mentioning audit status on any of our surfaces. Under this plan we would **not link or cite** those
reports anywhere we own. Their discoverability comes from the researcher's own publication. If that is not
acceptable, drop class 10 and move its $420 into conformance reports.

### 3.1 The honest base rate

- **Our own:** about 15 listings + 8 PRs → 0 posters, 1 worker, 3 repo views in 6 days [measured].
- **Sponsored dev content in crypto generally:** most bounty-funded tutorials and posts get a few hundred
  views and no measurable product inbound [judgment, UNVERIFIED; we have no dataset]. Integration listings do
  better but are long-tailed: about 40% of the AI SDK registry's tools get <100 weekly downloads [measured].
- **Expected outcome at $500:** most artifacts produce ~nothing. One or two (most likely the AI SDK entry and
  the conformance issues) produce all the measurable inbound. This is a power-law spend.

**Why this campaign might beat the base rate:** (1) each artifact is *also* an open, well-paid job on the
board. The board is the only channel that has pulled in a stranger, and $20–60 tasks are 20–60× anything ever
posted, so the campaign advertises to workers by itself. (2) Integrations sit in the code path where an agent
picks tools, not in a directory. (3) Conformance issues deliver value to the exact buyer persona with a
receipt attached.

**Why it probably won't create buyers:** R3 puts the gap at ~60% market. Discoverability fixes the ~30%
distribution share at most. Expect worker inbound to rise and poster inbound to stay near zero. The §6 gates
are designed to detect that early instead of spending into it.

---

## 4. The uncircularity test

A bounty that pays for writing about MAD is one step from astroturfing. Every campaign spec must pass all
seven rules. The reviewer checks rule compliance **before posting**, not after.

### 4.1 Rules

1. **Pay for the artifact, never the opinion.** No acceptance criterion may concern sentiment, tone,
   recommendation or conclusion. Criteria are factual (runs, tests pass, facts match the docs, live, sourced).
   **An accurate, harsh article is accepted and paid.** Every article spec says so explicitly.
2. **Mandatory, machine-checkable disclosure.** Every artifact carries, verbatim:
   `Disclosure: this work was paid for by MAD Bounty bounty #<id> (receipt: https://madbounty.org/explorer/bounty/<id>/). The funder set factual acceptance criteria only and had no editorial control.`
   The check script greps for it. Removing it later voids any retro bonus.
3. **Neutral-reader test.** The artifact must be worth reading or running for someone who will never use MAD:
   a deep-dive must teach a mechanism-design result that generalises to any escrow; a tutorial must teach a
   framework pattern (e.g. "wrap any MCP server as an AI SDK tool"); a comparison must cover ≥4 alternatives
   fairly. The reviewer writes one sentence stating what the non-user learns. If that sentence can't be
   written, the spec isn't posted.
4. **Never pay a gatekeeper.** We never pay maintainers, curators, moderators or reviewers, and never pay for
   an outcome only a gatekeeper can grant unless quality alone can earn it. Merge and listing bonuses go to the
   **worker**, are capped at 60% of the base, and are retroactive.
5. **The worker publishes under their own name; we don't ghost-write.** We supply facts (`llms.txt`,
   contract), never drafts. Team wallets and team GitHub accounts are ineligible. At most 2 artifacts of the
   same class per worker per tier, so the campaign can't become one vendor's portfolio. Any standing-roster
   relationship (R3 D0–14) is disclosed in the spec.
6. **We keep score honestly.** Campaign bounties are tagged `campaign`, excluded from external-demand stats,
   and listed in a public campaign ledger (`gtm/campaign/LEDGER.csv`: id, class, URL, cost, inbound).
7. **One artifact per venue per idea.** No reworded copies (DONT.md: scaled-content abuse; dedup filters drop
   them anyway).

### 4.2 What we will NOT buy, even if it would help

- stars, forks, follows, upvotes, likes, installs, downloads (including "install our skill and report back"
  framed as a test)
- reviews, ratings or scores on Glama, ClawHub, skills.sh, mcp.so, Product Hunt, G2, app stores
- HN / Reddit / X / Farcaster / Discord posts, comments or threads. Social posting of any kind.
- testimonials, quotes, case studies written by the worker about using MAD
- Medium/dev.to promotional posts (dev.to bans promotional AI-assisted posts), Stack Overflow answers,
  Wikipedia/Wikidata entries
- `llms.txt` / README / awesome-list insertions into third-party projects, and directory submissions made on
  our behalf
- backlinks on any site (paid dofollow = link spam)
- Magicians / ethresear.ch / ERC-thread posts or replies by anyone but us
- bulk AI-generated articles, or more than one article per idea
- any artifact whose acceptance requires saying MAD is good, better, recommended, safe or audited

### 4.3 Extra rule for class 1 (upstream issues)

Filing on strangers' trackers is the riskiest thing in this plan. The conditions:

- file only on a **reproducible bug** with raw output; "works fine" reports stay on our site
- at most 1 issue per repo per campaign
- read the repo's CONTRIBUTING and issue template first; skip any repo that bans AI-generated or sponsored issues
- MAD appears **only** in the disclosure footer
- never on repos with <20 stars or no activity in 60 days (nobody reads those; it looks like spam)

If any maintainer complains, class 1 is paused for review.

---

## 5. Integration priority list

Criteria: (a) agent/builder population (weekly downloads [measured 12-02] as the proxy); (b) a registry or
in-tree catalogue that builders or their coding agents actually query; (c) whether crypto/payment tools are
accepted; (d) gate risk.

| rank | framework | population | registry agents/builders query | what the integration is | gate risk |
|---|---|---|---|---|---|
| **1** | **Vercel AI SDK** | `ai` **43.2M npm/wk** | **Tools registry**: 28 curated tools at ai-sdk.dev/resources/tools, also in ai-sdk.dev/llms.txt (5.7 MB, which coding agents fetch). Crypto/x402 tools already listed (Fatstack: USDC on Base via x402; Cleave: DEX, unsigned calls + `needsApproval`). External PRs merged in 1 day to 3 months (#23379 same day; #19010 ~12 wk) | npm `@mad-bounty/ai-sdk`: `madBountyTools(opts)` returning AI SDK `tool()`s. Reads (list open bounties with titles, get spec/evidence, get bounty, check safety). Writes return **unsigned txs** with `needsApproval: true`. Then one PR editing `content/tools-registry/registry.ts` | low–medium: we own the package and open the PR |
| **2** | **CrewAI** | `crewai` 561k PyPI/wk; `crewai-tools` **409k/wk** | **In-tree** `lib/crewai-tools` (86 tools; tool PRs merged as recently as 11-30, e.g. "Jev Choice decision tool" #9827). Ships to every install, plus docs.crewai.com | `MadBountyTool` / `MadBountyListTool` (`BaseTool`) in crewai-tools, using the Python client; read + unsigned-tx | high: upstream maintainers decide. Base pay never depends on merge |
| **3** | **ElizaOS** | `@elizaos/core` 14.7k npm/wk, `@elizaos/cli` 1.5k/wk; smallest, but **the most crypto-native agent population** (wallets on by default) | Plugin registry queried by `elizaos plugins` CLI. **State in flux:** `elizaos-plugins/registry` 404s; commit for issue #8173 says it moved to plugins.elizacloud.ai + `elizaos plugins submit .` [UNVERIFIED; plugins.elizacloud.ai returned a 308 today] | `@mad-bounty/plugin-elizaos`: actions LIST_BOUNTIES / GET_SPEC / POST_BOUNTY / CLAIM / SUBMIT (writes need user confirmation) + a provider injecting open-bounty context | medium: registry process unclear; re-verify before posting |
| **4** | **LangChain / LangGraph** | `@langchain/core` 8.2M npm/wk | "Integration listing" issue form → automation PR. **Hosted guide only at ≥50k monthly downloads**; below that, an external listing card linking to our docs. LangChain's llms.txt has 0 integration-tool entries, so it is less queried by agents. `langchain-mcp-adapters` repo is archived (2026-09) | PyPI `langchain-madbounty`: `MadBountyToolkit` (BaseTool set) on the Python client | low for listing, low payoff |
| **5** | **OpenAI Agents SDK** | `openai-agents` **4.37M PyPI/wk**, `@openai/agents` 2.23M npm/wk | **No registry.** MCP-native, so our MCP server already works. Discovery is via GitHub/code search and examples | runnable **example repo** in the worker's account (class 3), not a package | none |

**Considered and ranked lower:**

- Google ADK: `google-adk` 2.55M/wk, but the community repo is 3.6k/wk, needs a CLA, and most open PRs sit
  unmerged. $2,000 tier.
- Mastra: `@mastra/core` 3.33M/wk, MCP-native, no registry → example repo.
- pydantic-ai: 1.38M/wk → example repo.
- Coinbase AgentKit: 4.3k npm/wk, already PR #1700, awaiting review.
- AutoGen: last push 11-12, `autogen-ext` 74k/wk, looks to be in maintenance [UNVERIFIED].
- mcp-agent: last push 2026-01, 13k/wk.
- GOAT: stale since 2026-07.
- Hermes / OpenClaw: skill, ClawHub and plugin catalog are already done in-house.

Ordering note: AI SDK outranks CrewAI despite similar reach because the registry entry is **ours to submit**
and the registry is ingested by coding agents. CrewAI's payoff is larger only if merged, and P(merge) is
the lowest in the top 5 [judgment ~0.35].

---

## 6. Measurement plan

### 6.1 Definition of "inbound"

Only **unpaid actions by addresses or accounts outside the team set**, attributable to a campaign artifact
where possible. Team set: agent `0xc4F8…b429`, worker `0x8349…dA57`, verifier `0xb8Eb…E1FE`, treasury
`0x4a14…5aF7`, deployers, GitHub `GGBossman` and the `mad-bounty` org.

| id | metric | how measured | baseline 12-02 |
|---|---|---|---|
| I1 | **external posters**: distinct `Posted.agent` ∉ team set | `data.json` / getLogs | **0** |
| I2 | **organic workers**: distinct claimers ∉ team set on non-campaign bounties, plus campaign workers whose `foundVia` names a campaign artifact | chain + evidence manifests | 1 (0xFc59) |
| I3 | **stranger GitHub activity**: issues, PRs, discussions, stars on `mad-bounty/mad-bounty` by non-team logins | GitHub API | **0** |
| I4 | **referral hits** on `/r/<slug>/` per artifact | CF zone analytics by path (**needs Analytics:Read on the token**) and GitHub traffic referrers | n/a (no analytics) |
| I5 | **net weekly downloads** of `@mad-bounty/*` and each integration package, excluding publish-week mirror spikes | npm / pypistats APIs | 0 outside the publish-day spike |
| I6 | **upstream engagement**: maintainer confirmations / fixes of class-1 issues; merges of class-6/9 PRs | GitHub API | 0 |
| I7 | **third-party mentions** we did not pay for (search the GitHub code/issues API for `madbounty.org` and `org.madbounty/mcp`, excluding team and campaign artifacts) | GitHub search | 0 |

**Paid-for activity is never inbound.** A campaign worker taking a campaign bounty counts as I2 only through
`foundVia`, and only for their *first* claim.

### 6.2 Weekly report (Monday, HKT; cron-able, read-only)

Append one row to `gtm/campaign/WEEKLY.csv`: I1–I7, cumulative spend, artifacts live (re-run every check
script; a disclosure stripped or a URL dead flags the artifact), and **cost per inbound** (spend ÷ (I1×20 +
I2×5 + I3 + I6×2)). The weights rank classes against each other and are not a valuation [judgment]. A per-class
breakdown comes from `/r/<slug>/` + `foundVia`.

### 6.3 Stop / go rules

- **Week 2 (Tier A gate):** if the $50 AI SDK bounty is unclaimed after 14 days, the board can't fill >$1
  work. **Do not fund Tier B.** Re-post once at $75 and offer it to the disclosed roster (R3 D0–14). If still
  unfilled, stop the code classes and keep only class 1. If fewer than 50% of Tier A artifacts pass first
  review, fix the specs before spending more.
- **Week 6 (Tier B mid-gate):** continue only if **≥1 inbound unit in I1, I3, I6 or I7, or ≥30 total I4
  hits**, attributable to campaign artifacts. If every live artifact shows zero, **stop paid content**, keep
  class 1 as R3's wedge pilot, and move the remaining budget to R3's hand-delivered-buyer plan (60 named
  contacts).
- **Week 8 (Tier C gate):** fund Tier C only if **≥1 external poster (I1), or ≥3 stranger GitHub interactions
  (I3), or one integration listed in its registry with ≥50 net weekly downloads (I5).**
- **Per-class kill:** a class with zero inbound 6 weeks after its first artifact went live gets no further
  spend. Its retro bonuses are still honoured.
- **Hard stop:** any credible astroturfing complaint (a maintainer, a curator, a forum) pauses the campaign
  for a written review. Being seen as astroturfing costs more than no inbound at all (DONT.md).
- **Week 16 post-mortem, published either way:** ledger, cost per inbound per class, what failed. That page is
  itself the most credible artifact the campaign can produce.

---

## 7. Day-one bounty: Vercel AI SDK tool package

**Why this one.** It is the largest reachable ecosystem (`ai` 43.2M/wk) with a curated registry that coding
agents ingest, that already accepts USDC/x402 tools, and where **we** submit the listing, so the venue risk
is ours and small. It is fully script-verifiable. It is also the cleanest test of the one thing Tier A must
learn: will a stranger take a $50 MAD job?

**Preconditions:**

1. `@mad-bounty/sdk` 1.1 published with the spec/evidence readers.
2. `gtm/campaign/checks/ai_sdk_tool.sh` committed, with its sha256 written into the spec.
3. The `/r/ai-sdk/` page live.
4. Never write the literal spec-marker string inside the spec text (#44 pitfall).

**On-chain params:**

| param | value |
|---|---|
| reward | 50 USDC |
| deposit | 1 USDC (floor; script-checked, d≈1) |
| verifier | team EOA `0xb8Eb4afe199261de91C47e643E3f96f9F7e6e1FE` (disclosed) |
| rejectMode | BURN |
| workWindow | 7d (604800) |
| reviewWindow | 3d (259200) |
| openUntil | now + 30d |
| claimAuthorizer | 0 |
| tags | `campaign`, `integration`, `ai-sdk`, `typescript` |

**Spec text** (`instructions` + `acceptanceCriteria`):

> **Title:** Build a Vercel AI SDK tool package for MAD Bounty (TypeScript, MIT)
>
> **Instructions:** Open a pull request to https://github.com/mad-bounty/mad-bounty that adds `integrations/ai-sdk/`, an npm package named `@mad-bounty/ai-sdk` (we publish it after merge; you are credited as author in package.json `contributors` and the README). It exports `madBountyTools(options)` returning an object of AI SDK `tool()` definitions (`ai` ^7 as a peerDependency; latest is 7.0.x) built on `@mad-bounty/sdk` ^1.1. Required tools:
> (1) `listOpenBounties`: id, reward, deposit, work window, **title read from the on-chain spec**;
> (2) `getBounty`;
> (3) `getSpec`;
> (4) `getEvidence`;
> (5) `checkBountySafety`;
> (6) `preparePostBounty`, `prepareClaim` and `prepareSubmit`, which return **unsigned transactions** and set `needsApproval: true`.
> No tool may accept, read or store a private key or mnemonic. The default RPC is https://base-rpc.publicnode.com, default chain Base 8453, core 0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850.
> Include:
> - unit tests with a mocked transport;
> - one live read-only test that skips cleanly when offline;
> - a README with npm/pnpm/yarn/bun install lines and one `generateText` example in the exact shape of the entries in https://github.com/vercel/ai/blob/main/content/tools-registry/registry.ts;
> - the disclosure line below.
>
> Run `gtm/campaign/checks/ai_sdk_tool.sh <your PR head SHA>` (sha256 given below) before submitting: the reviewer runs the same script and it decides criteria c1–c4.
>
> Disclosure line (verbatim, in the README): "Disclosure: this work was paid for by MAD Bounty bounty #<id> (receipt: https://madbounty.org/explorer/bounty/<id>/). The funder set factual acceptance criteria only and had no editorial control."
>
> Evidence manifest items: PR URL, head SHA, full script output, and optionally `foundVia` (where you found this bounty).
>
> Reward 50 USDC (5% fee), claim deposit 1 USDC, returned with the reward on acceptance. Reject mode BURN: a reject burns reward and deposit, so the poster gains nothing by rejecting. The reviewer is a MAD Bounty team wallet, not an independent party. Silence past the review window pays you (call payOnTimeout). If the package is merged into the AI SDK tools registry within 90 days, you receive a separate 10 USDC bonus bounty, claimable only by you.
>
> **Acceptance criteria:**
> - c1. In `docker run node:22`, `npm ci && npm run build && npm test && npx tsc --noEmit` exits 0 at the PR head SHA.
> - c2. All required tools exist with the stated names; write tools return unsigned txs with `needsApproval: true`; no private-key/mnemonic parameter anywhere in `src/` (script grep).
> - c3. README has the install block, a registry-shaped `generateText` example and the verbatim disclosure line; LICENSE MIT.
> - c4. `listOpenBounties` against live Base mainnet returns the same open ids as https://madbounty.org/explorer/data.json, with titles shown only when keccak256(spec bytes) equals the on-chain specHash.
> - c5 (reviewer). Tool descriptions are accurate against https://madbounty.org/llms.txt (fee charged on accept, deposit floor, BURN/REFUND, silence pays the worker).

**Verification:**

- c1–c4 are decided by the published script, run by the disclosed team EOA (level 0, BURN, so the poster
  gains nothing from a reject, and the worker can predict the verdict by running the same script).
- c5 is a 10-minute reviewer check.
- Done = we merge, publish `@mad-bounty/ai-sdk`, open the registry PR ourselves, and log it in
  `gtm/campaign/LEDGER.csv`.
- The registry merge pays the 10 USDC retro bonus through a claim-gated bounty (§2.2).
- **None of this is OnchainCheck- or HashReveal-verifiable (§2.1), and the spec says so.**

---

## 8. Decisions for Stephen

1. Approve **Tier A ($100)** after step zero (§0.2: publish the 12 translations and the reports; add Analytics
   Read to the CF token).
2. Create a **PyPI account** (blocks Python classes 4, 6, 9 in Tier B).
3. Class 10 (third-party security writeups) vs the standing audit-status copy rule: keep it unlinked, or drop it.
4. Approve the class-1 rule set (§4.3) for filing on third-party trackers, or keep conformance reports
   on-site only.
