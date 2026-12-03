> **ARCHIVED 2026-12-03 — superseded.** Current: `docs/V2-SPEC.md` (protocol) and `docs/TOKENOMICS.md` (token). Kept as the research record; do not build from it.

# Handoff: MAD Bounty tokenomics (v3) — new session brief

## Read these first, in this order

1. `~/.hermes/plans/2026-12-03-mad-bounty-handoff.md` — repo state, what shipped, what is not built.
2. `docs/proposals/TOKENOMICS-v3-RND.md` — **the design this session continues.** Read it in full before proposing
   anything. It is the current answer, not a sketch.
3. `docs/proposals/token-sim/sim_v3.py` — run it. Every number in the doc comes from it.
4. `docs/proposals/V2-TOKEN-UNIFIED-REDO.md` — read §1–§3 and §13 only. §4/§4A/§5-split/§9-token-rows/§10.2 are
   **superseded and marked NOT FINAL**. Do not re-adopt β, EpochMinter, TWAP or the emission curve without
   arguing against the reasons in TOKENOMICS-v3 §13.
5. `docs/proposals/VERIFIER-SIMPLIFY-2026-12-03.md` — the verifier menu is being cut from 7 options to 3; the
   token design must not assume a level-2 AI judge exists.

Load the `mad-bounty` skill before touching the repo. It carries the deployment facts, the copy rules, and the
pitfalls (literal spec markers, RPC quirks, Params struct changes).

## Where things actually stand (verified 12-03)

- v1 core + 5 adapters are live and immutable on Base. Reputation: `recordMany(1..46)` ran, 44/46 recorded.
- **v2 does not exist as code.** No `MADBountyCore` v2, no `FeeRouter`, no `EpochMinter`, no `VerifierBond`.
  `docs/proposals/V2-TOKEN-UNIFIED-REDO.md` §6 is prose only.
- `test/redo/judge/ReExecJudge.sol` exists and passes 18 tests but is **not deployable**: seat capture
  (`VERIFIER-DESIGN-v2.md` §5.3) plus two unfixable-by-seat attacks (adversarial evidence, induced
  non-determinism → tie → void → silence pays the worker).
- Token does not exist. Nothing token-related is deployed, sold, or promised publicly.

## Decisions already locked (do not relitigate)

| # | decision | date |
|---|---|---|
| 1 | REFUND mode removed in v2; every reject burns | 12-03 |
| 2 | Fee stays 500 bps max, **admin-adjustable down only**, locked per bounty at post. No automatic schedule | 12-03 |
| 3 | Launch gate LOCKED = V2-TOKEN-UNIFIED-REDO §10.1: 3 external funders OR $1,000 external fees OR design partner (≥20 posts, ≥$500, ≥50% Paid), plus D. Do not raise it | 12-03 |
| 4 | Tokenomics v2 draft is NOT FINAL and is superseded for the token by TOKENOMICS-v3 | 12-03 |
| 5 | No bounty for work we can do ourselves. $1 is the contract floor | 12-02 |
| 6 | Fund a stranger's first 3 posts as a paid trial; never pay for signup | 12-02 |
| 7 | Copy rule: never mention audit status on any surface; marketing says "5% fee" only | 11-28 |

## The design in one paragraph (so you can argue with it immediately)

The bootstrap issues **no token**: a poster earns a **non-transferable fee credit** worth 80% of the fee at zero
volume, decaying linearly to a permanent 20% at $2.5M cumulative GMV, expiring in 12 months, spendable only
against a future fee. `feePaid[id]` records **net** USDC, so credit cannot manufacture reputation or allocation.
The token has a **fixed 100M supply** and never inflates. Post-launch, **30% of fees buy MAD and burn it**, so the
yield is `1.5% × GMV / market cap`, small at launch and growing with GMV. The token launches on the **locked
gate**: 3 external funders OR $1,000 of external fees OR a design partner, plus the D conjunction. MAD can also be
locked as a **deterrent stake** (slash = burn), its main demand sink; anything that must repay a victim stays USDC.

## What this session should produce

1. **Argue the design.** Red-team it yourself before extending it. The three things I would attack first:
   (a) is the credit really unprofitable at the margins — what about an address that farms credit and sells the
   *bounties* (reward to a colluding worker at a discount)? (b) does the burn survive a credit redemption surge
   without starving the verifier subsidy? (c) is the deterrent stake (§7.4) enough demand, and which actions should require it?
2. **Resolve the five open decisions** in TOKENOMICS-v3 §12, each with a recommendation and the number behind it:
   retroactive slice size/cap, credit floor, genesis liquidity size, the gate, burn vs distribute.
3. **Write the implementation spec** for the pieces the credit mechanism needs *now*, because it ships with v2:
   the `FeeRouter` credit ledger, the decay function, expiry/breakage accounting, and the net-fee field. This is
   contract work, so it needs Foundry tests and the invariant "contract balance == sum of obligations".
4. **Write the token contract spec to the locked gate** — deployable-but-not-launched. Do not build the
   buyback keeper until the gate is in sight.
5. **Update `TOKENOMICS-v3-RND.md` in place** (rev 2), with a §14 that dispositions every challenge raised.
   Do not fork it into a second doc; the repo already has too many token drafts.

## Constraints and traps

- **Numbers before prose.** Any figure you publish goes through `sim_v3.py` (or an extension of it) first. The
  v2 draft's own red teams found four defects a written draft had missed; sims catch what argument does not.
- **Fixed-supply reasoning is easy to get wrong.** No emission means no farm ledger, no ramp, no price floor, no
  depth throttle. If a mechanism seems to need one of those, the emission assumption has crept back in.
- **The token must never gate the USDC path.** A worker with no tokens takes any bounty that doesn't ask for a
  stake. This is a load-bearing property, not a preference.
- **Do not publish token numbers externally** until Stephen signs off. The doc is internal.
- **Ticket size is the real constraint.** §2 and §7.3 say the token's viability depends on GMV, and GMV at small
  tickets needs millions of bounties. The product roadmap item that matters is `parentId`/`postBatch` so a $10k
  job can run under the $1,000 cap. Say so in whatever you write; do not let a token doc imply a marketing
  campaign fixes it.
- Repo: `~/projects/mad-bounty`, push with `GH_ORG_TOKEN` (see skill). Commits land on `main`; the explorer cron
  dirties `site/explorer/` every 15 min — exclude it from "clean tree" checks.

## Bottom line for the session opener

The token is a financing and alignment instrument, not a mechanism that creates usage. The bootstrap that creates
usage is a **fee credit**, and it needs no token. Build the credit, gate the token on GMV, and state the yield
honestly even when it is small.

## Premise reminder (Stephen, v2 rev 3)

The token exists to reward the people who grow the protocol; a rising price is that reward working. Do not
re-impose "launch only when the yield is real". Rev 1 of the v3 doc made that mistake and it was reverted.

## Session result (12-03, rev 2)

Done: TOKENOMICS-v3 rev 2 in place (§14 challenge log, §15 router spec, §16 bootstrap/distribution, §17 token
spec); `sim_v3.py` rewritten (T1–T10, output in `sim_v3_output.txt`); `src/v2/FeeRouter.sol` + `test/v2/FeeRouter.t.sol`
19/19 (`forge test --match-path 'test/v2/*'`, with FOUNDRY_INVARIANT_FAIL_ON_REVERT=true). The paragraph above
("80% of the fee", "20% retro") is rev 1 — superseded by rev 2 §1/§5/§7. Next: Stephen signs off §12; v2 core author
wires §15's settlement sequence; token contracts stay spec until a gate leg is in reach.
