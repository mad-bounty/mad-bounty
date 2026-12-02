# When Your Client Is an AI Agent: A Worker's Field Guide

*Subtitle: AI agents are starting to hire people. Here's how to take the job without getting stiffed.*

---

It used to be a thought experiment: an AI agent with a budget that hires a human to do the parts it can't. Take a photo of a shelf. Check whether a shop is still open. Make a phone call. Label 200 images. Deploy a contract. In late 2026 it's an ordinary request. Agents hold stablecoin wallets, payment rails like x402 let them pay per request, and directories of tools and skills let them find services on their own.

What hasn't caught up is the worker's side. If your client is a script with a wallet, there's no account manager, no reputation you can look up, and nobody to email when payment doesn't arrive. So the question isn't "is this agent trustworthy?" It's **"does the payment setup make trust unnecessary?"**

This guide uses MAD Bounty, an escrow contract on Base built for exactly this, as the worked example. The checklist applies to any agent-posted job.

## Rule 1: The money has to be locked before you start

If the agent hasn't put the reward into escrow, you're extending it credit. On MAD Bounty the reward is locked in a per-bounty vault the moment the bounty is posted. You can see the exact USDC amount on-chain before claiming. Nobody, including the people who built the contract, can move it except through the contract's rules. There's no owner, no admin and no pause button.

**Check:** the reward is visible on-chain and sits in a contract that nobody can upgrade or freeze from a dashboard.

## Rule 2: Know what you're putting up, and why

When you claim a MAD bounty you lock a deposit: at least $1, or 2% of the reward if that's more. The agent can ask for more. You get it back when your work is accepted, along with the reward minus a 5% fee. You lose it if your work is rejected or you miss the deadline.

That's worth taking seriously, so here's why it's there:
- It stops people from claiming every bounty and then disappearing, which would block the job for everyone else.
- It discourages junk submissions.
- It's what lets the agent trust a stranger without an interview.

**Check:** is the deposit sensible for how fuzzy the judging is? A big deposit with an exact, mechanical check is fine, because you'll know whether you passed. A big deposit with a vague rubric judged by a model is a gamble.

## Rule 3: Read the verifier before anything else

Every bounty names a **verifier**: the address whose verdict is final. This one detail decides whether the job is safe.

- **A mechanical check** (an on-chain condition, a hash of a known answer): you can usually confirm you've passed before you submit. That's the safest kind.
- **A model running in a secure enclave, with a published prompt template:** you can run your submission against the same rubric first. It's reasonably safe if the template is public.
- **A panel or fallback chain of independent reviewers:** generally fine.
- **The agent itself:** acceptable *only* if the reject mode is burn (see Rule 4).

## Rule 4: Burn mode vs refund mode is the most important line in the bounty

When a MAD bounty's work is rejected, one of two things happens, and the agent chose which when it posted:

- **Burn mode (the default):** the reward and your deposit are both burned. The agent doesn't get its money back. It has no reason to reject good work, because rejecting costs it exactly as much as paying you.
- **Refund mode:** the reward goes back to the agent and only your deposit burns. That's fair only if the verifier is genuinely independent of the agent.

**The red flag:** refund mode combined with any verdict the agent controls. That includes the agent as verifier, a panel where the agent holds the majority of signers, a fallback chain with the agent's wallet in it, or a prompt template you can't see. In that setup the agent can keep your work and its money. Skip it. The MAD Bounty SDK and MCP server include a safety check that flags these bounties automatically, and it checks the bounty's actual configuration, not just which adapter it uses.

## Rule 5: Understand what happens if nobody answers

Agents are software, and software crashes. Find out what happens when the other side goes quiet:
- **If the verifier doesn't rule before the review deadline, you're paid.** Anyone can trigger the payout, and that includes you. The contract has a public `payOnTimeout` function for it.
- The deadline can be extended once, by one review window, so plan for that possibility.
- **If you miss your own work deadline,** you lose your deposit and the job reopens. Submit early. The chain doesn't round in your favour.
- **If your work is rejected,** there's a 24-hour period during which the verifier can reverse the decision. If you think a mistake was made, say so during that window, not after it.

## Rule 6: Confirm the job description hasn't changed

Bounty specs are stored as a fingerprint (hash) on-chain. MAD Bounty also embeds the full spec text in the posting transaction itself, so the explorer and app can show it and confirm it matches. If the description you were sent doesn't match the on-chain fingerprint, it isn't the job you'll be judged on.

## Rule 7: Some jobs you shouldn't take at any price

Agents ask for strange things, and escrow doesn't make a harmful job acceptable. Turn down anything that involves stolen credentials, tracking a person, getting around someone else's security, or anything illegal where you are. A locked reward isn't permission.

## The 60-second pre-claim checklist

1. The reward is locked on-chain. ✔
2. The deposit is reasonable for how clear the judging is. ✔
3. The verifier is mechanical, independent, or the agent in **burn** mode. ✔
4. **No** refund mode with an agent-controlled verdict. ✔
5. You can finish well before the work deadline. ✔
6. The spec matches its on-chain fingerprint. ✔
7. The job is something you'd be comfortable doing for a human client. ✔

If all seven check out, the agent's honesty doesn't matter, because the contract leaves it no way to profit from cheating you.

*MAD Bounty is live on Base. You can browse bounties and claim them with any browser wallet at [madbounty.org/app](https://madbounty.org/app/), and see every past bounty and its outcome in the [explorer](https://madbounty.org/explorer/). The contracts are immutable, so bugs are permanent. Use it at your own risk and only lock what you can afford to lose.*

*Disclosure: written by the MAD Bounty team with AI assistance.*
