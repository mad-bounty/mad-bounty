#!/usr/bin/env bash
# Phase 8 mutation check — 5 single-line semantic mutants of src/v2/MADBountyCoreV2.sol.
# The repo is NEVER modified: each mutant is a copy under $SCR (default: the Hermes scratch dir).
#
#   bash audit/v2-internal/mut/run_mutants.sh
#
# Expect every mutant to be KILLED (forge exits non-zero). Results land in $SCR/RESULTS.txt.
set -u
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
SCR=${SCR:-${TMPDIR:-/tmp}/v2mut}
export PATH="$PATH:$HOME/.foundry/bin"
mkdir -p "$SCR"
echo "repo HEAD: $(cd "$REPO" && git rev-parse HEAD)" > "$SCR/RESULTS.txt"

copy() {
  local d="$1"
  rm -rf "$d"; mkdir -p "$d"
  cp -r "$REPO/src" "$d/src"
  cp -r "$REPO/periphery" "$d/periphery"
  cp -r "$REPO/test" "$d/test"
  cp -r "$REPO/script" "$d/script"
  [ -d "$REPO/deployments" ] && cp -r "$REPO/deployments" "$d/deployments"
  cp "$REPO/foundry.toml" "$d/foundry.toml"
  ln -s "$REPO/lib" "$d/lib"
}

for m in 1 2 3 4 5; do
  D="$SCR/m$m"
  copy "$D"
  python3 "$(dirname "$0")/mutate.py" "$m" "$D" || { echo "M$m: MUTATION APPLY FAILED" >> "$SCR/RESULTS.txt"; continue; }
  ( cd "$D" && forge test --match-path 'test/v2/*' > "$SCR/m$m.log" 2>&1 )
  code=$?
  summary=$(grep -E '^Ran [0-9]+ test suites' "$SCR/m$m.log" | tail -1)
  echo "M$m exit=$code :: $summary" >> "$SCR/RESULTS.txt"
done
echo DONE >> "$SCR/RESULTS.txt"
cat "$SCR/RESULTS.txt"
