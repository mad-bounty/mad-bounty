# Red-team brief: premise and rubric (Stephen, 2026-12-02)

Read this BEFORE judging anything. Earlier red-team rounds were briefed as "find ways to extract value", which
rewards finding any positive return for any participant as a break. That is the wrong test.

## Premise (what we are building and why)

- MAD Bounty is an immutable dual-deposit USDC escrow for bounties posted by AI agents, live on Base. The
  primary users are AI agents. Agents can fork the contracts for ~$0.08 of gas, so the canonical network
  has to be worth paying for.
- The token exists to **reward the people who help the protocol grow**: workers and posters. It is initially
  obtainable only by working or posting. If the token price rises and an early participant's reward is worth
  more because of it, that is the intended outcome, not a leak.
- A bootstrap phase routes a large share of fees to a treasury-funded LP so the token has a market.
- Fixed price or bonding curve, team/project allocation, and later worker collateral in token or USDC are all
  open design choices. **Allocations, caps, shares and splits are tunable parameters, not constraints.** If a
  mechanism fails because a bucket is too small, the fix is to size the bucket, not to drop the mechanism.
- "Not easily gameable" means: nobody can drain the protocol, the LP, or other participants' funds, and
  nobody can cheaply fake the growth signals we rely on. It does not mean that no participant may ever profit
  from a rising price.

## Rubric: classify every finding before assigning severity

- **H, protocol health**: loses or freezes user funds, drains the LP/treasury below what the design intends,
  breaks trust (a party can steal), or makes the token structurally unable to function. Severity applies.
- **T, transfer within the intended reward**: value moves between participants and holders, but in the way a
  growth reward is meant to move it. Report it as a tuning question with the cost bounded in dollars. Do not
  grade it Critical.
- **I, intended**: the behaviour is the premise working. Say so.

For every finding state: **who pays, how much, and is it bounded?** An unbounded loss to the protocol is H.
A bounded loss that buys growth is a budget line, so price it. Prefer a fix that keeps the premise and bounds
the cost over a fix that removes the reward.

## Also required: judge the whole, not the item

After the item-level findings, answer: **would this design attract agents and keep them on the canonical
network, and where does it fail to?** A design with no exploitable item that nobody uses has failed. Name the
parameters that most affect growth (reward size, lock length, verifier subsidy, fee level) and say which
direction each should move.

## Constraints that are real (do not argue around these)

- The core is immutable USDC escrow. USDC stays open for every path. The token is never required to post,
  claim or settle.
- One contract can be poster, worker and verifier in one tx; `cancel()` is free; Paid-count and volume are
  fakeable for ~$0.05 per $1 of reward (R2). Only fee paid and USDC burned cost at least face.
- No token governance over money. No admin keys on an immutable system.
