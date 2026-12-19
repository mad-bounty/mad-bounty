# Poster review · Base v2

[Start here](https://madbounty.org/verify/) · [Download the kit](https://madbounty.org/verify/poster-kit.zip) · [Contract operations](https://madbounty.org/manual/v2-ops.txt)

## Upgrade and check the clock

Extract the new ZIP into a clean folder. Check its SHA-256 against the guide. Run the tests and one scan before switching your alert process. Older downloads do not update themselves.

Record `chainId` (8453), `core`, `block`, `blockHash` and `timestamp` (Unix seconds). Verify the same height with another Base provider if in doubt. The kit rejects blocks older than 300 seconds or more than 60 seconds ahead of the local clock. A ten-minute missing heartbeat is a separate outage alarm, not permission to use stale data.

`secondsLeft` is `openUntil` for Open or `deadline` for Claimed, Submitted and Rejected, minus the block timestamp. A negative value means that window has passed; zero is the boundary. A one-second overrun can display as `-0.0` in `hoursLeft`. Do not infer a verdict or settlement from the clock. Check the latest state before acting. Test a simulated deadline alert and an interrupted scan with both reviewers before funding.

Use `site/verify/index.html` as the canonical guide. The ZIP is the reviewed source distribution, including README, tests, the scanner and the deployment file. No wallet is required. It does not send alerts by itself, judge quality or stop a timeout. Connect both output streams to a monitored channel and test missed-heartbeat alerts. Use separate deadline reminders.

## Copy this record once per submission round

- Chain, core, ID, posted spec hash and exact terms:
- Worker, verifier, primary, backup and activation time:
- Submission transaction, block/hash, round, review deadline in UTC:
- Delivery channel, exact manifest hash, archived files and digests:
- Each agreed criterion → source, reproduction result, pass/fail/unknown:
- Duplicate check, reviewer differences and unresolved facts:
- Decision, rationale, note text and delivery confirmation:
- Receipt, expected events, resulting state and next owner/deadline:

Keep sensitive records private. Treat worker content as untrusted. Missing bytes may mean separate delivery. Investigate reuse, verify the files and give specific feedback before the deadline. A revision note hash cannot tell the worker what to change. Only the configured verifier can decide. An expired review permits timeout payment; a finalized v2 rejection burns both stakes, not a buyer refund.

## Reproduce the release

From the repository root, inspect the ZIP and run `python3 scripts/check_poster_docs.py` (Python 3.10+). Compare its SHA-256 with the guide. Extract to a fresh directory. From `poster-kit/`, run `python3 -B watch.py 46 51` against Base. Check history: #46 has inline evidence and was paid by timeout; #51 reused a commitment. Live state can change. `--file` compares exact manifest bytes, not linked content. Read the boolean even on exit 0. Use `--loop` only after a successful one-shot check.

For an update, review changes outside the published directory, update the archive and checksum together, run offline and live checks, then download and retest the deployed ZIP. Restore the previous guide and archive together if verification fails. Never edit the hash-pinned v2 manual to change operating guidance.
