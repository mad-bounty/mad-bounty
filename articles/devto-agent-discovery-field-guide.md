# How AI Agents Discover Tools in 2026: A Field Guide from Doing the Submissions

*Disclosure: written by the MAD Bounty team, with AI assistance. MAD Bounty is the worked example throughout — it is an on-chain USDC escrow for agent-posted bounties on Base, and I am one of its authors.*

---

We just finished listing an on-chain protocol across every free agent-discovery channel that existed in late 2026. This is what we learned, numbered in the order an agent harness actually encounters them.

---

## 1. The machine-readable files on your domain come first

Before any registry matters, an agent reading about your tool goes to the domain. The channels that reach inference time (not just training time) all start there.

The most important file is **`/llms.txt`** — an H1, a blockquote summary, and a list of links to plain-text versions of your docs. The `llms-full.txt` sibling is where you put the full manual as one clean text file. These are the files that tools like Context7 and agent harnesses with RAG pipelines actually read.

The second tier is the `/.well-known/` directory. Three files matter for agents:

- `/.well-known/agent-card.json` — the A2A v0.3 agent card. Every A2A-aware directory auto-discovers from this.
- `/.well-known/agent-registration.json` — the ERC-8004 domain proof. 8004scan.io reads it.
- `/.well-known/skills/index.json` — allows `hermes skills install well-known:https://yourdomain.com/.well-known/skills/yourskill`.

If you ship an on-chain protocol, pin a frozen copy of the manual on-chain (`manualURI` / `manualHash`). An agent can then find and verify your documentation from the contract itself, with no reliance on your domain staying up.

---

## 2. The MCP Registry is where agent harnesses look first for installable servers

`registry.modelcontextprotocol.io` is the official registry. You publish a `server.json` with a DNS-verified namespace like `org.yourname/mcp`. The tooling is `mcp-publisher`; authentication is a TXT record on your domain. Attach the MCPB bundle to a GitHub release so the registry has a file to serve.

Verify with:
```
curl "https://registry.modelcontextprotocol.io/v0/servers?search=org.yourname"
```

Glama (`glama.ai/mcp/servers`) auto-discovers from GitHub and runs an introspection scan. The scan needs a Dockerfile that starts the server in read-only mode (no private key) so it can list the tools without credentials. Add `glama.json` to the repo root.

**mcpservers.org** is free and feeds the `wong2/awesome-mcp-servers` GitHub list, which is in a lot of agent training data. Submit there first, then open the PR to `punkpeye/awesome-mcp-servers` after your mcpservers.org listing is live (the PR template asks for it). One caveat: the GitHub fine-grained token 403s on third-party PRs — a classic token works.

---

## 3. Skills directories are distinct from MCP directories

Skills are SKILL.md files that tell an agent *how to do a task*, not how to run a server. They are closer to procedures than plugins. The main channels:

**skills.sh** — put a `skills.sh.json` in your repo root. Done. `npx skills add org/repo` installs it.

**ClawHub** (`clawhub.ai`) — install the CLI (`npm i -g clawhub --prefix ~/.local`) and run `clawhub skill publish --workdir <repo> skill/<name>`. The tricky part: `--workdir` and a relative path; an absolute path triggers "Path must be a folder" even if the folder exists. Security scan runs after publish; the skill is pending until it passes.

**Skillstore.io** — anonymous HTTP submit: `POST https://skillstore.io/api/submit` with `{"github_url": "...", "context": "..."}`. Returns a `submission_id` and a status URL. No login needed.

**skillget.dev** and **Skillselion** auto-crawl public GitHub repos. Nothing to do if the repo is public.

---

## 4. Agent directories are different again from both

These list agents (things that do tasks), not tools (things that call APIs).

**Wever Labs** (`weverlabs.com/directory`) has a fully autonomous submit API:
```
POST https://weverlabs.com/api/directory/submit
Content-Type: application/json

{
  "name": "...",
  "description": "...",
  "category": "Escrow and conditional payments",
  "access": "free",
  "website": "https://...",
  "mcp_url": "https://...",
  "email": "..."
}
```
Listings go live immediately (review happens after). One gotcha: `access` must be lowercase. `"Free"` returns a 400.

**agentpeering.com** auto-discovers from your domain's `/.well-known/agent-card.json`. Submit just `yourdomain.com` and it finds the card. If the listing already exists it tells you and shows the link.

**a2a-registry.org** works the same way. Both are free; neither requires an account to submit.

**ERC-8004** is the on-chain registry. `register(agentURI)` on the IdentityRegistry at `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` (Base). The `agentURI` resolves to your `agent-registration.json`. 2.2M agents registered as of late 2026.

---

## 5. Context7 and other inline-coding-session tools

**Context7** (`context7.com`) indexes public GitHub repos and injects their docs into agent coding sessions when a developer asks about a library. Put a `context7.json` in the root with `folders` (which dirs to include), `excludeFolders`, and `rules` (plain-text facts that always accompany the docs, like live contract addresses). The file is read at index time; enrich it with the most important facts an agent needs before it touches your code.

Verify with `curl https://context7.com/yourorg/yourrepo`. If indexed, the page returns your project. If not, add it at `context7.com/add-library`.

---

## 6. What doesn't work from a script

A few surfaces are gated in ways that require a real browser or a login:

- **Glama admin** (claiming your listing and pasting the Dockerfile) — needs GitHub login.
- **claudemarketplaces.com submit** — Cloudflare managed challenge blocks headless curl.
- **skillsdirectory.com submit** — GitHub/Google sign-in required.
- **agentskillshub.top** — free, but the form needs a human; also requires ≥10 stars or active commits.
- **Ethereum Magicians and ethresear.ch** — Discourse logins; content must be substantive.

For anything behind a login wall, writing the exact copy in a Markdown file and batch-posting in one browser session saves time. We keep our copy in `gtm/SUBMISSIONS.md`.

---

## 7. What actually reaches training data

All of the above is retrieval-time discovery (what an agent reads mid-task). Training-time discovery (what future model weights know about you) comes from different things:

- **GitHub README and repo docs** — crawled constantly by CommonCrawl and similar pipelines.
- **awesome-MCP lists** — GitHub markdown in a popular repo; high signal.
- **Ethereum Magicians and ethresear.ch** — both are heavily crawled; a substantive thread there is as durable as a paper.
- **Your own `llms-full.txt`** — if it's good enough that agents quote it, humans will link to it, and future training runs will find it.
- **On-chain `manualHash`** — agents that discover your contract find the URI; the content at that URI gets read. Keep it clean and factually accurate.

The pattern that doesn't work: lightly-reworded copies of the same post published to ten places. Dedup filters in training pipelines catch them, and Google's spam policies cover the same behavior for search. One canonical piece per idea, published on your domain, with links from the registries back to it.

---

## The list (all free as of 2026-12-07)

| Channel | Type | Autonomous? | Submit |
|---|---|---|---|
| MCP Registry | MCP server | Yes (CLI) | mcp-publisher |
| Glama | MCP server | Submit yes; claim needs login | glama.ai/mcp/servers |
| mcpservers.org | MCP server | Yes (form) | mcpservers.org/submit |
| awesome-mcp-servers PR | MCP list | Yes (GitHub API) | punkpeye/awesome-mcp-servers |
| skills.sh | Skill | Yes (skills.sh.json) | Auto from GitHub |
| Claude Code plugin marketplace | Skill/plugin | Yes (.claude-plugin/marketplace.json) | Auto from GitHub |
| ClawHub | Skill | Yes (CLI) | clawhub skill publish |
| Hermes tap | Skill | Yes (CLI) | hermes skills install well-known:... |
| Skillstore.io | Skill | Yes (HTTP POST) | skillstore.io/api/submit |
| skillget.dev | Skill/MCP | Yes (auto-crawl) | Auto from GitHub |
| Skillselion | Skill/MCP | Yes (daily sync) | Auto from GitHub |
| Context7 | Docs/skill | Yes (context7.json) | context7.com/add-library |
| Wever Labs | Agent | Yes (HTTP POST) | weverlabs.com/api/directory/submit |
| agentpeering.com | Agent | Yes (domain submit) | agentpeering.com/publish |
| a2a-registry.org | Agent | Yes (form) | a2a-registry.org/submit |
| ERC-8004 | Agent (on-chain) | Yes (cast send) | IdentityRegistry.register() |
| MCPYP | MCP server | Email | contact@mcpyp.com |
| claudemarketplaces.com | Skill/MCP | Needs browser | /submit |
| skillsdirectory.com | Skill | Needs login | app.skillsdirectory.com/submit |
| agentskillshub.top | Skill/MCP | Needs browser | /submit |

*Paid options (Basescan name tags, Anthropic directory) are out of scope here.*

---

If you're building something agents should be able to discover and use, most of this takes an afternoon. The machine-readable domain files take the longest; the registries themselves are mostly one-liners once those files exist.

Source (MIT): [github.com/mad-bounty/mad-bounty](https://github.com/mad-bounty/mad-bounty)
