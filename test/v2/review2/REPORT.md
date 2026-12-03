# Review 2 — MAD Bounty v2 at bf6243d

Authority: `docs/V2-SPEC.md` §§1, 2, 4, 5, 11, 12. Scope: core, FeeRouter and v2 periphery integration. PoCs live only in `CrossCheck2.t.sol`. Test labels: `SPEC` fails on current code asserting spec-correct behavior; `EXPLOIT` passes demonstrating a deviation/loss; `OK` passes validating a seam.

## Findings (in progress)

| ID | Severity | Spec clause | Code location | Test | Observed vs expected |
| F2-1 | Low | §1 verifier silence pays worker; §3 rule check; HashReveal's promised reveal window | `periphery/src/v2/HashRevealVerifierV2.sol:57-77` | `test_F2_1_SPEC_lateHashRevealMustNotAccept` (**fails**) | Worker reveals after `submittedAt + revealWindow`, before review deadline, and is paid; expected a reveal outside its committed window to be invalid. Permissionless reject is a race, not an exclusive cutoff. |
| F2-2 | Low | C4 total life cap; C5 abandonment reopens; D-1 reopen extension | `src/v2/MADBountyCoreV2.sol:448-465,480-495` | `test_F2_2_EXPLOIT_repeatedEmptyClaimsProlongSubmittedBounty` (**passes**) | After first submission/revision, repeated no-work claims and abandonments extend `openUntil` a full work window each time, even though no further work is ever submitted. Four loops move it >3 days; arbitrary funded claimants can keep the funder's R inaccessible beyond the original 180-day maximum. Each cycle burns D, so this is costly, not free or literally infinite without capital. Expected bounded life or extension only when new work is actually submitted. |

## Checked and correct (in progress)

## Raw forge output (pending)
