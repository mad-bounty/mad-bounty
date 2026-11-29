# MAD Bounty — LLM/agent discoverability research (NEW candidates)
Date checked: 2026-11-29. All findings verified via live web search/extract today unless marked UNVERIFIED. Nothing was submitted.

Auth classes: A = no account, B = GitHub login only, C = account/invite/approval needed.

## Ranked by value to LLM discoverability

### Tier 1 — inference-time retrieval for coding agents

1. **Context7 (Upstash)** — https://context7.com/add-library — inference-time retrieval
   - Steps: open context7.com/add-library → GitHub tab → paste https://github.com/mad-bounty/mad-bounty → (optional) set included folders → submit. It indexes `.md/.mdx/.markdown/.rst/.txt/.ipynb` from the repo. Optionally commit a `context7.json` (schema: https://context7.com/schema/context7.json) as owner to control title/description/scanning. Alternative: PR to upstash/context7 repo. API path `POST /api/v2/add/llmstxt` (submit an llms.txt URL directly) requires a dashboard API token (auth C for API, but web add-library form appears open — UNVERIFIED whether login is required on the web form).
   - Auth: A (web form) / C (API). Cost: free. AI-content rules: none stated.
   - Sources: https://context7.com/add-library (via mintlify docs adding-libraries), https://github.com/upstash/context7/blob/master/docs/adding-projects.md, https://context7.com/docs/api-reference/add-library/add-an-llmstxt-file
   - Highest value: Context7 is queried by Cursor/Windsurf/Cline-class agents; our README + docs/ + NatSpec are exactly its format.

2. **DeepWiki / Devin (Cognition)** — https://deepwiki.com — inference-time retrieval
   - Public GitHub repos: DeepWiki auto-indexes popular public repos; a wiki for any public repo can exist at deepwiki.com/owner/repo. UNVERIFIED whether a public repo can be *requested* without a Devin account — the documented "Index a Repository" flow (Settings > DeepWiki > Repositories > Add) requires a logged-in Devin org (auth C). Repo is MIT-licensed and public, so indexing is plausible organically; check deepwiki.com/mad-bounty/mad-bounty directly before doing anything.
   - Cost: free. Sources: https://docs.devin.ai/onboard-devin/index-repo

3. **Bing Webmaster Tools (+ sitemap; IndexNow already done)** — inference-time (Bing powers ChatGPT Search & Copilot)
   - Steps: sign in at bing.com/webmasters (Microsoft/Google/Facebook account — auth C, or import from Google Search Console), verify madbounty.org, submit sitemap.xml. Bing "processes sitemaps at least once every 24 hours". Keep OAI-SearchBot and bingbot unblocked in robots.txt. Verify later with URL Inspection.
   - Cost: free. Source: https://www2.bing.com/webmasters/help/URL-Submission-62f2860b

4. **Google Search Console** — inference-time (Google AI Mode / AI Overviews)
   - Steps: search.google.com/search-console, verify domain via DNS, submit sitemap.xml. Auth C (Google account).
   - Cost: free. Source: Google webmaster FAQ (retrieved above).

### Tier 2 — llms.txt directories (small but agent-facing)

5. **directory.llmstxt.cloud** — https://directory.llmstxt.cloud/submit
   - Steps: form asks site name + URL (auto-appends /llms.txt). "Standard review (1-3 months), Nofollow link. Fast track: $29 one-time, listing within 48h." Auth A. Cost: free (slow) / $29.
   - Note: free listing is a nofollow directory link — low SEO value, only modest agent-discovery value. Paid fast track probably not worth $29.

6. **llmstxthub.com** — https://llmstxthub.com
   - Steps: "Submit Your llms.txt" button on homepage; must already have llms.txt live (we do). Auth A, free. Source: https://llmstxthub.com/faq

7. **llmstxt.site** — https://llmstxt.site
   - Search result showed "No results" table and "Add yours now!" — form-based submission. UNVERIFIED submission mechanics (page likely JS-rendered; the associated GitHub repo krish-adi/llmstxt-site says new submissions go through the form on the site). Auth A. Free.

8. **LLMS.txt Explorer (llms-text.ai)** — https://llms-text.ai/request
   - Steps: open a GitHub issue with site info; team validates llms.txt at domain root, then crawls and adds to database. Auth B (GitHub issue). Free.
   - Rules quoted: "Site must have a valid llms.txt or llms-full.txt file; File must be accessible at domain root; Content should follow the llmstxt.org standard; Site should not already be in our database."

### Tier 3 — training corpora / archival

9. **Software Heritage (Save Code Now)** — training/archival corpus (used in code-LLM datasets and academic research)
   - Steps: go to https://archive.softwareheritage.org/browse/origin/save/, pick `git`, enter https://github.com/mad-bounty/mad-bounty.git, click Submit. **No account, no personal info.** Optional: install the UpdateSWH browser extension or add a GitHub webhook/action to archive on releases. Auth A. Free.
   - Sources: https://www.softwareheritage.org/how-to-archive-reference-code/, https://archive.softwareheritage.org/save/

10. **Zenodo DOI via GitHub integration** — citable, crawled by scholarly indexes
    - Steps: log in to zenodo.org with GitHub (auth B), Account → Settings → Applications → GitHub → enable the mad-bounty/mad-bounty repo, then create a GitHub release (tag e.g. v1.0.0 with release notes). Zenodo archives each release and mints a version DOI + concept DOI; add DOI to CITATION.cff/README. Free (CC0/public-domain-friendly; we're MIT).
    - Source: https://help.zenodo.org/docs/github/archive-software/github-upload/

11. **Internet Archive Save Page Now** — Wayback snapshots are used in datasets (e.g., historical web corpora)
    - Steps: paste URL at https://web.archive.org/save, click Save. Anonymous, single page per save; logged-in gets outlinks/screenshot options (150 captures/day anonymous limit). Also email savepagenow@archive.org with a URL list. Auth A. Free.
    - Source: https://help.archive.org/help/save-pages-in-the-wayback-machine/ , https://blog.archive.org/2025/03/13/want-to-help-preserve-the-web-save-page-now/

12. **Common Crawl** — training corpus. Nothing to submit: CCBot honors robots.txt and uses sitemaps announced in robots.txt (we already have both — no action beyond what's done). FAQ quote: "Our crawler supports the Sitemap Protocol and utilizes any Sitemap announced in the robots.txt file." Inclusion not guaranteed (harmonic-centrality-based sample). Auth n/a. Source: https://www.commoncrawl.org/faq

13. **GitHub topics + CITATION.cff** — discovery inside GitHub & agents that read repos
    - Steps: add topics (e.g. base, usdc, escrow, ai-agents, solidity, bounty) in repo settings (auth B, we own the repo); add CITATION.cff so GitHub's "Cite this repository" panel renders. Free. UNVERIFIED that any specific agent reads topics, but harmless and standard.

### Tier 4 — AI search with no self-service path (record-only)

14. **Brave Search** — feeds some AI assistants. No webmaster tools. Submit URL at https://search.brave.com/submit-url (crawled "1-3 days" per community posts); main index comes from the Web Discovery Project. Auth A. Source: Brave Community threads + whywontai.com. Note: search.brave.com/submit-url existence UNVERIFIED first-hand (cited by two community posts).
15. **Perplexity** — no URL/sitemap submission tool (as of Oct 2026 per freshlycited.com audit). Publishers' Program is a partnership/revenue-share for established media (email publishers@perplexity.ai) — poor fit for a dev protocol. Being in Bing's index helps. No action available.
16. **OpenAI OAI-SearchBot** — no submission tool; inclusion via Bing index + allowing OAI-SearchBot in robots.txt (already our setup). Nothing actionable beyond Bing/GSC.

## Human discovery (lower priority, with AI-content/self-promo constraints)

17. **Hacker News Show HN** — https://news.ycombinator.com/showhn.html — auth C (account; new accounts temporarily restricted from Show HN). Free. Rules (quoted): "Show HN is for something you've made that other people can play with"; blog posts/landing pages/newsletters can't be Show HNs; maker must be around to discuss. A live bounty protocol (usable, MIT, open source) qualifies. Any AI assistance in writing the post should be disclosed per our DONT.md.
18. **Lobsters** — https://lobste.rs — invite-only (auth C+invite). Computing-only topics; "self-promotion should stay under a quarter of your stories and comments"; new users (<70 days) can't submit new domains. Poor ROI; skip unless invited.
19. **Product Hunt** — auth C (personal account ≥1 week old; company accounts prohibited). Free. Rules (quoted): "you cannot ask people directly to upvote your product"; paid votes/upvote groups → removal + ban; relaunch needs 6-month gap or significant update. No crypto-specific ban found (UNVERIFIED that no crypto restrictions exist; general rules only). Live product required — fits.
20. **Kagi Small Web** — https://github.com/kagisearch/smallweb — personal blogs only, English, no LLM-generated content, and submitting your own site requires adding 2 other sites in the same commit. Substack publications are multi-author/commercial — likely ineligible. Skip.
21. **Ben's Bites** — free community board at news.bensbites.co (auth C) where users vote on posts, newsletter picks top-voted; also sells paid placements (~$2k). Dev-tool pitch, AI-builder audience. No AI-content rules found.
22. **TLDR AI** — TLDR sells sponsorships (~$5k listing sites); not a free submission path. Skip.
23. **Week in Ethereum News / Base / MCP newsletters** — submit via editor email; UNVERIFIED mechanics (not checked live this pass). WiE has a submission form at weekinethereumnews.com (UNVERIFIED).
24. **Farcaster /base, /dev channels; Discord showcase channels; Paragraph/Mirror cross-posts; HackerNoon; daily.dev; Hashnode** — not verified live this pass; treat as UNVERIFIED leads. daily.dev accepts RSS sources via submit form (UNVERIFIED).

## Dead / changed
- **Papers with Code** — SHUT DOWN July 24-25, 2025; redirects to Hugging Face Trending Papers. Not a candidate. (Zenodo DOI + HuggingFace dataset remain the citable-archive path.)

## Recommended order of execution (for parent to decide; nothing submitted)
1. Context7 add-library (A/B, free, biggest agent-reach win)
2. Software Heritage Save Code Now (A, free, permanent)
3. Zenodo GitHub integration + v1.0.0 release → DOI → CITATION.cff (B, free)
4. Bing Webmaster Tools + GSC sitemap submit (C, free)
5. llmstxthub / llmstxt.site / llms-text.ai GitHub issue / directory.llmstxt.cloud free tier (A/B, free)
6. Wayback Save Page Now on key pages (A, free)
7. Check deepwiki.com/mad-bounty/mad-bounty exists; if not, investigate public-repo request (UNVERIFIED)
