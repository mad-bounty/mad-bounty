# MAD Bounty — NEW MCP/skill listing venues (verified live 2026-11-29)

Auth class: A = no account, B = GitHub PR / GitHub login only, C = other account/login.
All accept a public GitHub repo unless noted. Nothing submitted.

## Tier 1 — web-form directories, no account, GitHub repo accepted

| Name | URL | Steps | Auth | Cost | Notes / reach |
|---|---|---|---|---|---|
| mcpservers.org (wong2 list's site) | https://mcpservers.org/submit | Form: name, category, short description, repo/website URL, optional official-registry name, remote-connections checkbox, contact email. Free plan review ≤2 wks. | A | Free ($39 premium optional) | Also satisfies wong2/awesome-mcp-servers, whose README says "We do not accept PRs. Please submit on mcpservers.org". ~44.7k visits/mo (submitmcp claim) |
| mcp.directory | https://mcp.directory/submit | Form: GitHub repo URL (only required field; npm/PyPI optional, desc ≤100 chars, email). Auto-pulls name/README/tools, generates per-client install configs. Publish ≤24h. Imports from Official Registry too — check if already listed, else claim via hello@mcp.directory | A | Free | ~220 visits/mo (submitmcp claim) |
| MCP Market | https://mcpmarket.com/submit | Form: GitHub repo URL + email ("MCP Server" tab) or direct skill GitHub URL ("Agent Skill" tab — one skill per listing). Free queue ~4–6 wks (submitmcp claim); $29 lists in 24h. | A | Free tier (paid fast-track) | Claims 1M+ monthly visitors, 35k+ servers, 200k+ skills (vendor claim); submitmcp estimates 81k visits/mo. Both MCP + skill listings. |
| MCPMarkets | https://mcpmarkets.com/en/submit | Form: pick MCP Server or Agent Skill, GitHub URL + email + notes. Free, human-reviewed in a few business days, auto-translated into 5 languages. | A | Free | Smaller sibling of mcpmarket.com |
| MCPHubs | https://www.mcphubs.ai/submit | Form: type (server/client), name, short description, logo upload, tags, URLs, detailed description, use cases. Team-reviewed, email notification. | A | Free | ~3.9k agents listed |
| AgenticSkills | https://agenticskills.io/submit (MCP) and /submit?type=skill (skill) | Two forms. MCP: name, "Repository or MCP URL", category, ≤200-char desc, tags, client compatibility, author, email. Skill: name, GitHub repo URL, category, desc, author, email. Security-checked against published criteria, triaged weekly; selective. | A | Free (paid featured placement) | 200 skills / 175 MCP servers indexed; checks "public source, valid format, security" |

## Tier 2 — client marketplaces / IDE catalogs

| Name | URL | Steps | Auth | Cost | Notes |
|---|---|---|---|---|---|
| Cline MCP Marketplace | github.com/cline/mcp-marketplace | Open an issue with the mcp-server-submission template: repo URL (nested links OK), 400×400 PNG logo, reason for addition; confirm Cline can install it from README.md / llms-install.md alone. Maintainer approval process. | B | Free | Repo untouched since Jun 24 2025 — expect a long wait (36 commits total). |
| Cursor official Marketplace | https://cursor.com/marketplace/publish | Sign in → publisher application. Put plugin.json + mcp.json in a public Git repo and submit the link. Plugin must be free, MIT/BSD/Apache. Hand-picked, no status page; expect weeks of silence. Guide: submitmcp.com/guides/cursor | C (Cursor login) | Free | |
| cursor.directory (community) | https://cursor.directory/plugins/new | Sign in with GitHub or Google, submit plugin yourself, manage own listing. | C (GitHub/Google OAuth) | Free | Claims 96.8k developers (vendor claim). |
| Docker MCP Catalog | github.com/docker/mcp-registry → CONTRIBUTING.md | Fork, run `task wizard` to generate servers/<name>/server.yaml, open PR; CI must pass; Docker team reviews; share test credentials via Google form. Local servers REQUIRE a Dockerfile in the source repo (we'd need to add one); remote servers need hosted HTTP endpoint. License must be MIT/Apache (GPL not OK). Option A lets Docker build/maintain the image. | B | Free | Listed in Docker Desktop MCP Toolkit + hub.docker.com/mcp. Repo very active (PR merged Nov 19 2026). Dockerfile needed = the one real prep task. |
| LobeHub Marketplace | https://lobehub.com/mcp | Use `lhm` CLI (`npm i -g @lobehub/market-cli`, Node ≥22): `lhm login` (browser OIDC), connect GitHub for ownership verification, author lhm.plugin.json manifest, publish from your GitHub repo. Official step-by-step skill doc: https://market.lobehub.com/s/publish-mcp (verified live, synced 2026-08-05). | C (LobeHub account, made on first login) | Free | |
| Kiro Registry | https://kiro.dev/registry/submit/ | Web form: resource type "MCP server" or "Power", first/last name, org, email, 3–4 word use case, public GitHub repo URL, optional logo (SVG/EPS), optional domain description. Publish repo publicly first; Kiro contacts you if it's a fit. Publisher T&C apply. | A (form; email) | Free | Curated — no guaranteed listing. Verified in browser past cookie wall. |
| Kilo Marketplace | github.com/Kilo-Org/kilo-marketplace | PR adding an entry; repo holds Skills, MCP Servers, Agents, Plugins. Active (merged PRs Nov 2026). | B | Free | Reaches Kilo Code VS Code extension + Kilo CLI users. |
| GitHub MCP Registry (feeds VS Code + Copilot gallery) | github.com/mcp + onboarding discussion | Be published in the Official MCP Registry first (we are, org.madbounty/mcp v1.0.0), then open an "Onboarding request: <registry-id>" discussion in github.com/github/github-mcp-server using existing examples (#3579, #3594 pattern). Hand-curated; public repo + license required. | B | Free | 922 servers currently on github.com/mcp. |
| Gemini CLI extension gallery | https://geminicli.com/docs/extensions/releasing/ | No form: put gemini-extension.json at repo root, add GitHub topic `gemini-cli-extension`, daily crawler picks it up after validation. | A | Free | NOTE: banner says Gemini CLI replaced by Antigravity CLI for unpaid tier since Jun 18 2026 — still indexed but shrinking audience. |
| Raycast | github.com/raycast/extensions | PR adding server to the Raycast "MCP Registry" extension, or publish a Store extension bundling it. (Steps per submitmcp.com, Oct 27 2026 — primary README not independently re-verified: UNVERIFIED.) | B | Free | Raycast's MCP Registry extension also consumes the official registry, so we may already be discoverable there. |
| ChatGPT/Codex plugin directory | https://developers.openai.com/plugins/deploy/submission | Identity verification, upload plugin ZIP in OpenAI Platform, automated tool scan, human review needing 5 positive + 3 negative test cases, video walkthrough, test account. | C (OpenAI account + identity verification) | Free | RISK: crypto-transfer tooling is banned in ChatGPT apps; our write tools return unsigned txs for USDC escrow — approval is doubtful; treat as low priority. |

## Tier 3 — agent-skill directories (for the SKILL.md)

| Name | URL | Steps | Auth | Cost | Notes |
|---|---|---|---|---|---|
| agentskills.my | https://agentskills.my/submit | Form: GitHub repo URL (must contain SKILL.md), skill name, short desc, category, compatible platforms, GitHub username. Reviewed, live within days. Requirements: valid SKILL.md frontmatter, README, license specified, works on ≥1 listed platform. | A | Free | 20+ skills, 8 platforms. |
| awesomeskills.dev | https://www.awesomeskills.dev/en/submit | Paste GitHub URL (repo root or deep link to skill folder); auto-detects SKILL.md, name, desc, tags, platforms. Instantly live, no moderation queue. | A | Free | Claims 56,330 skills indexed (vendor claim). |
| agentskillz.directory | https://www.agentskillz.directory/submit | Upload SKILL.md file or folder (≤100 files/10MB) + optional source URL. Name must be lowercase-hyphenated. Reviewed before publishing; update category/tags from a dashboard afterward. | A/C (upload form; dashboard implies a session) | Free | Small but proper spec compliance. |

## Tier 4 — GitHub awesome lists (PR-based)

| Name | Steps | Notes |
|---|---|---|
| appcypher/awesome-mcp-servers | PR: one line at bottom of relevant category, alphabetical order, one PR per suggestion, spelling/whitespace clean (CONTRIBUTING.md verified). | B, free. |
| travisvn/awesome-claude-skills | PR after fork/branch. NOTE strict rules (verified): requires "social proof" for new skills; "No SaaS wrappers", no commercial funnels; standalone value required. Our open-source skill should pass if framed as a tool, not marketing. | B, free. |
| wong2/awesome-mcp-servers | Does NOT accept PRs — routes to mcpservers.org/submit (README verified). | Covered by Tier 1. |
| TensorBlock/awesome-mcp-servers, MobinX/awesome-mcp-list, toolsdk-ai/toolsdk-mcp-registry, mcpHQ/awesome-mcp-servers (data/servers.json), stacklok/toolhive-catalog | PR each (steps from submitmcp.com, checked Oct 27 2026 — not re-verified individually: UNVERIFIED). | B, free. |
| awesome-dsh-plugin | PR adding YAML under data/plugins — requires being a DeepSeek Harness plugin. N/A for us. | — |

## Skip / dead / blocked
- Goose extensions — closed to new servers since Jul 30 2026; official guidance is to use the Official MCP Registry.
- Zed MCP extensions — being deprecated in favor of the Official MCP Registry (tracking issue zed-industries/zed#59351); also requires a Rust extension wrapper + npm/binary. Not worth it (we're already in the official registry).
- Windsurf — no public directory submission process found; MCP is user-side config only (docs.windsurf.com/mcp).
- AIBase MCP — remote/hosted servers only. Blocked (stdio).
- mcpfinder.org — submission page now shows only paid plans ($10 instant / $25 premium); no visible free tier. Hard gates: repo returns 200, permissive license, README ≥500 chars.
- mcpserverhub.com, mcpatlas.dev, mcpserverspot.com, mcpserver.space (Google/GitHub login), mcp.pub, mcp.developersdigest.tech (GitHub issue/PR), launchmcp.co, claudemarket.ai (from $10) — listed by submitmcp.com (Oct 27 2026) as live free/paid forms; NOT individually re-verified today: UNVERIFIED. Low traffic (≤240 visits/mo each per submitmcp).
- Microsoft 365 Copilot certification, Gemini Connected Apps, Meta Muse, Slack Marketplace, AWS Marketplace, Perplexity connectors — all require a hosted remote server and/or business accounts; blocked for a stdio server.
- Continue hub / Toolhouse / Composio — no public MCP-server listing submission found; Composio/Toolhouse are their own tool platforms, not open directories.

## Meta-resource (worth knowing)
- submitmcp.com — tracks 49 listing venues with steps, costs, traffic estimates; machine-readable at /directories.json and /llms.txt. Re-checked by them Oct 27 2026.

## Prep needed before submitting (for MAD Bounty specifically)
- A Dockerfile + server.yaml would unlock the Docker MCP Catalog (biggest reachable audience of the client catalogs).
- 400×400 PNG logo needed for Cline.
- For Gemini gallery: add `gemini-cli-extension` topic + root gemini-extension.json manifest.
- GitHub MCP Registry: open an onboarding-request discussion quoting our existing registry id `org.madbounty/mcp`.
