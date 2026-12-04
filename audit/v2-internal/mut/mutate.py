#!/usr/bin/env python3
"""Apply mutation N to a scratch copy of the MAD Bounty v2 sources. Exactly one semantic change each."""
import sys, pathlib

n = sys.argv[1]
root = pathlib.Path(sys.argv[2])


def edit(rel, old, new, count=1):
    p = root / rel
    s = p.read_text()
    if s.count(old) < count:
        raise SystemExit(f"MUTATION TARGET NOT FOUND in {rel}: {old[:70]!r}")
    p.write_text(s.replace(old, new, count))


CORE = "src/v2/MADBountyCoreV2.sol"

if n == "1":
    # M1: fee is never charged (accept pays the worker the full reward, router gets nothing)
    edit(CORE, "uint256 fee = uint256(b.reward) * b.feeBps / BPS;", "uint256 fee = 0;")
elif n == "2":
    # M2: the verifier may settle after the review deadline (silence no longer wins)
    edit(CORE, """        Bounty storage b = _inState(id, State.Submitted);
        if (block.timestamp > b.deadline) revert TooLate();
        if (accept) {""", """        Bounty storage b = _inState(id, State.Submitted);
        if (accept) {""")
elif n == "3":
    # M3: unlimited revision rounds
    edit(CORE, "        if (b.round >= MAX_REVISIONS) revert NotAllowed();\n", "")
elif n == "4":
    # M4: the worker is paid the fee as well (vault over-pays on every accept)
    edit(CORE, "uint256 toWorker = uint256(b.reward) - fee + b.deposit;",
         "uint256 toWorker = uint256(b.reward) + b.deposit;")
elif n == "5":
    # M5: an adapter of this core may be posted WITHOUT verifierInit (unconfigured forever, D-6 regressed)
    edit(CORE, "            if (initLen == 0) revert BadParam();\n", "")
else:
    raise SystemExit("unknown mutant")

print(f"mutant {n} applied to {root}")
