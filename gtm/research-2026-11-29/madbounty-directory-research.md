# MAD Bounty — Directory / Listing Candidates (verified live Nov 29, 2026)

Context: live Base mainnet protocol, 2 days old, zero organic usage. No token. Do NOT submit until noted honest.

## Verified live

### Electric Capital taxonomy (crypto-ecosystems → open-dev-data)
- URL: https://github.com/electric-capital/crypto-ecosystems (redirects to https://github.com/electric-capital/open-dev-data)
- Status: ALIVE and actively maintained (commits Oct 27, 2026; 4,754 commits). Still soliciting additions: "If you're working in open source crypto, submit your repository here to be counted."
- Format CHANGED: no longer TOML files. Now a DSL of keyword migrations: create `migrations/YYYY-MM-DDThhmmss_description` file with lines like `ecoadd <name>`, `repadd <Ecosystem> https://github.com/mad-bounty/mad-bounty #protocol`, `ecocon Base <name>`; validate with `uvx open-dev-data validate`.
- Auth: B (GitHub PR). Reach: very high for LLM/data pipelines (widely cited developer-activity dataset, now with parquet/DuckDB exports). Gating: none stated. Honest now: YES — it only lists open-source repos, which MAD Bounty has (MIT GitHub repo). Best candidate.
- Source: open-dev-data README (fetched Nov 29, 2026).

### DappRadar
- URL: https://dappradar.com/submit-a-project (live form) + guide https://dappradar.com/blog/how-to-list-your-dapps-on-dappradar-for-free
- Steps: create a DappRadar account → submit project with basic info, visuals, descriptions, smart contract addresses; free; ~30 min; includes dapp in DappRadar API. 85+ chains incl. Base.
- Auth: C (account needed). Reach: high (one of the most-cited dapp data sites; crawled by LLMs). Gating: none hard, but rankings need real on-chain activity. Honest now: YES for listing (describe accurately as new); zero-usage metrics page is fine — listing ≠ claiming traction.
- Source: both URLs fetched Nov 29, 2026.

### Alchemy Dapp Store
- URL: https://www.alchemy.com/dapps/submit — live form verified.
- Steps: form with name, email, dapp name, website URL, Twitter URL, preferred slug, category, chains (Base selectable), languages, pricing (open-source option), 1-sentence + 50–100 word descriptions, logo 400×400 PNG URL.
- Auth: A (no account seen on form; only contact info). Reach: medium-high (Alchemy domain heavily indexed). Gating: none stated. Honest now: YES — accurate descriptions only.
- Source: form fetched Nov 29, 2026.

### Blockscout Public Tags
- URL: https://docs.blockscout.com/using-blockscout/my-account/public-tags
- Steps: log in to My Account on the public Blockscout instance → Public tags → "Request to add public tag" → name, email, company, 2 tags max (35 chars, `;` separator), contract 0x address(es), reason/description + color preference. Manual review by instance admin. Tags show in search + address pages.
- Auth: C (Blockscout My Account login). Reach: medium (appears in LLM answers via Blockscout docs/API; docs expose llms.txt + MCP). Gating: none. Honest now: YES — factual address labeling for a deployed contract.
- Source: docs fetched Nov 29, 2026.

### RootData
- URL: https://docs.rootdata.com/feedback/get-listed → portal https://www.rootdata.com/Projects/submit?ft=create
- Steps: any user submits; required: name, official website, logo <1MB, description, category (AI/DeFi/etc.), "TGE completed?" flag (we'd answer no-token). Optional fields speed review; priority given to projects with high X following (we have low).
- Auth: C (account). Reach: high — RootData is heavily cited by LLMs and crypto Twitter; docs even ship an MCP server, so listings feed agent answers. Gating: soft quality bar, no token required. Honest now: YES with accurate description; expect slow/low-priority review due to small socials.
- Source: docs fetched Nov 29, 2026 (incl. .md version).

### awesome-web3 (ahmet/awesome-web3)
- URL: https://github.com/ahmet/awesome-web3
- Status: VERY active (merge 11 hours ago; 1,804 commits). Standard awesome-list: PR to README section; has CONTRIBUTING.md + PR guidelines.
- Auth: B. Reach: high (top-ranked web3 awesome list; README content in every LLM crawl). Gating: curation rules only. Honest now: borderline — fits as a tool/protocol entry; acceptable if listed under a relevant category with neutral description.
- Source: repo fetched Nov 29, 2026.

### awesome-solidity (bkrem/awesome-solidity)
- URL: https://github.com/bkrem/awesome-solidity
- Status: active (PR merged Nov 18, 2026). Has CONTRIBUTING.md + PULL_REQUEST_TEMPLATE.md, awesome_bot CI; strict formatting rules (no "A/An" prefixes, no repeating "Solidity", dedupe URLs).
- Auth: B. Reach: medium-high. Gating: curation fit — lists resources/tools/libraries rather than individual dapps; MAD Bounty fits weakly (a smart-contract project, not a library). Honest now: only if a maintainer would consider a notable-contracts section — likely N/A. UNVERIFIED fit.
- Source: repo fetched Nov 29, 2026.

### awesome-foundry (crisgarner/awesome-foundry)
- URL: https://github.com/crisgarner/awesome-foundry/blob/main/CONTRIBUTING.md
- Status: essentially dormant (last real activity 2022). PRs technically possible.
- Auth: B. Reach: low now. Fit: N/A — MAD Bounty isn't a Foundry package/tool. Skip.
- Source: CONTRIBUTING.md fetched Nov 29, 2026.

### awesome-agentic-commerce (sthamann/awesome-agentic-commerce)
- URL: https://github.com/sthamann/awesome-agentic-commerce
- Status: ACTIVE — regenerated daily from agentic-commerce.sh (last commit 15h ago).
- Steps: issues or PRs. Rules: "A protocol needs a public specification and a named publisher. An implementation needs public source code. Shop systems out of scope. Link the primary source." Data regenerated from a single source file, so check how PRs map.
- Auth: B. Reach: medium, growing (agentic-commerce topic is hot with LLMs). Fit: GOOD — MAD Bounty is an onchain escrow for AI-agent commerce with public MIT source.
- Honest now: YES as an implementation with public source.
- Source: README fetched Nov 29, 2026.

### awesome-8004 (erc-8004/awesome-8004)
- URL: https://github.com/erc-8004/awesome-8004
- Status: small (4 commits, last Dec 2025) but accepts PRs (PR #1 merged). Note says "sections for dev tooling, explorers, SDKs coming soon."
- Auth: B. Reach: low-medium. Fit: only if MAD Bounty adopts/uses ERC-8004 (Trustless Agents). Currently N/A unless protocol relevance exists. UNVERIFIED fit.
- Source: repo fetched Nov 29, 2026.

### awesome-base
- wbnns/awesome-base: ARCHIVED Sep 6, 2026, read-only, last real commit 2023 → DEAD. Do not use.
- otherness/awesome-base-info and forks: UNVERIFIED, appear stale. awesome-base-india (somewherelostt): regional scope (India builders), marginal.

### awesome-x402
- Several copies (xpaysh/awesome-x402, x402-index/awesome-x402, sxaidev/awesome-x402) — none canonical. MAD Bounty is not an x402 implementation → N/A unless we integrate x402. UNVERIFIED canonical repo.

### awesome-ai-agents
- e2b-dev/awesome-ai-agents (https://github.com/e2b-dev/awesome-ai-agents) is the live canonical repo (old e2b-devs URL 404s). Very high reach, actively maintained (Aug 2026).
- Fit: N/A — it lists AI agents/products, not smart-contract protocols. UNVERIFIED whether a "tools for agents" section would accept us; probably weak.

### ENS madbounty.eth
- Just a domain registration via app.ens.domains. Auth: C (wallet). Reach: low direct, but improves LLM/agent verifiability (resolvable name → madbounty.org). No gating. Honest: YES. Cost: registration + annual rent. Not a directory per se.

### Dune
- No listing/approval needed — publishing a public dashboard is self-serve (account = C). Zero-usage caveat: dashboard would honestly show 18 self-funded bounties. Already planned by team.

## Likely N/A (confirmed by checking scope)
- CoinGecko / CoinMarketCap / CryptoRank / Token Terminal: token/financial-asset listings; MAD Bounty has no token → N/A. CoinGecko support page confirms listings are cryptocurrencies (fetched via search snippets, Nov 29, 2026). CryptoRank does cover "tokenless protocols" editorially but has no free project-submission path for non-token projects (UNVERIFIED submission channel).
- DefiLlama: already planned/gated on TVL.
- L2BEAT: L2/rollup risk listings only → N/A.
- Farcaster mini app directories (miniapps.farcaster.xyz): require building an actual mini app → N/A until built.
- Talent Protocol / Base Builder Score (base.eco): reward/reputation programs, not directories; eligibility requires real usage metrics → premature, honest = no.
- Zora: N/A (NFT/media protocol).
- Gitcoin/Optimism Retro Funding: grant programs with impact evidence requirements → premature.

## Bonus finds (need follow-up verification)
- serverdex.io already lists the MAD Bounty MCP server (https://serverdex.io/server/org-madbounty-mcp) — no action needed, but it shows MCP directories crawl GitHub.
- Moralis Web3 Wiki (https://moralis.com/web3-wiki/): editorial "top X" pages, heavily indexed by LLMs; no formal submission found → UNVERIFIED.
- CoinsCapture directory (https://coinscapture.com/directory): crypto project directory; submission process UNVERIFIED.
- llms.txt ecosystem (llmstxt.org, directory.llmstxt.cloud): publishing an /llms.txt on madbounty.org is free, self-serve, and directly targets LLM retrieval — recommend adding.

Auth classes: A = no account, B = GitHub PR only, C = account needed.
