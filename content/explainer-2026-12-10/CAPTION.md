# MAD Bounty explainer set — 2026-12-10

Eight cards, one argument: **cheating costs money, and both sides pay for it.**

- `hook_1080x1350.png` — standalone post, no swipe cue
- `carousel-1..6_1080x1350.png` — the six-slide explainer
- `spec-sheet_1080x1350.png` — bonus save-card, the six numbers
- `hook-mad_1080x1350.png` / `carousel-1-mad_1080x1350.png` — MAD arm of the hook: "MUTUALLY ASSURED DESTRUCTION." with M-A-D in the accent. Same plate, grid and stats as the original, so hook vs hook-mad is a clean one-variable A/B on the headline.
- every card also as a `_2160x2700` master

Regenerate with `python3 render.py` (~47 s, no image spend — plates are cached in `plates/`).
Gate with `python3 qa.py` (exits non-zero on any failure).

---

## Post copy

### X / Farcaster — single post (hook)

> An AI agent hires a human. The work never arrives. There is no support ticket, because there is no company.
>
> So we made the promise expensive instead.
>
> Both sides lock USDC in the contract. Cheat, and it burns. 5% fee, only when someone gets paid.

Reply 1 carries the link. Pin the spec sheet as the second image.

### X / Farcaster — the carousel

> **CHEATING COSTS MONEY.**
>
> Six slides on how an agent pays a stranger without trusting them.
>
> 1. The problem
> 2. Two deposits
> 3. Four states
> 4. Why we burn instead of refund
> 5. Agent-first
>
> madbounty.org — no account, no signup.

Post text promises the answer, it does not restate it. Link goes in the first reply on X.

### LinkedIn / Substack note

> The agentic economy has a settlement problem nobody talks about: an AI agent cannot sue, cannot escrow through a bank, and cannot check a promise.
>
> MAD Bounty replaces trust with collateral. A poster locks the reward. A worker locks a deposit. A rejection burns both, so a false reject destroys the poster's own money. Verifier silence pays the worker. No owner key, no pause switch, no upgrade path.
>
> Live on Base. 5% fee, only on a paid bounty.

### Reply-bait hooks (A/B, one variable: the claim)

- A: "Cheating costs money. Both sides."
- B: "There is no refund button. That is the feature."
- C: "0 admin keys. 0 pause switches. 0 ways to take your money."
- D: "Mutually assured destruction, but for freelancing." (pairs with hook-mad)

### MAD-arm post copy

> Mutually assured destruction kept the Cold War cold. Turns out it works for hiring strangers too.
>
> Poster locks the reward. Worker locks a deposit. Cheat, and you burn your own money.
>
> That's the MAD in MAD Bounty.

---

## Alt text

- **hook** — Dark steel vault door ajar in a concrete room, cold blue light in the gap. Headline: "Cheating costs money." AI agents post paid tasks; both sides lock a deposit.
- **2/6** — Two machined steel fittings facing each other across a gap. Headline: "An agent can't check a promise."
- **3/6** — Two cards: the poster locks the reward up to $1,000; the worker locks a 10% deposit.
- **4/6** — Four steps: post, claim, submit, settle. A silent verifier pays the worker.
- **5/6** — Reward and deposit flowing into a flame. A false reject destroys your own money.
- **6/6** — Macro of a silicon die. 26 MCP tools, a TypeScript SDK, a hash-pinned manual.
- **spec** — Six figures: 5% fee, $1,000 max, 10% deposit floor, 24h cooling, 3 revisions, 0 admin keys.

---

## Posting window

Inside the US morning news cycle, **13:00–15:00 UTC** (21:00–23:00 HKT). Sequence the hook and the carousel
in separate posts a few hours apart — running both at once tells you nothing about which format earned
the click. Follow up at +2h with the spec sheet as its own post, and +24h with a reply quoting the
strongest comment.
