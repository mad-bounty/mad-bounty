#!/usr/bin/env bash
# Long v2 stateful campaign. The driver pins a 16x200 smoke inline (inline keys beat FOUNDRY_INVARIANT_*),
# so this script runs on a scratch copy of the repo with those two lines removed. The repo is not modified.
# Usage: audit/fuzz/v2/run_campaign.sh [RUNS] [DEPTH]      (default 256 300)
set -euo pipefail
RUNS=${1:-256}; DEPTH=${2:-300}
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
export PATH="$HOME/.foundry/bin:$PATH"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/madb-fuzzv2.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
rsync -a --exclude out --exclude cache --exclude out-slither --exclude node_modules --exclude site "$REPO/" "$WORK/"
sed -i '/forge-config: default.invariant.runs/d; /forge-config: default.invariant.depth/d' \
  "$WORK/test/v2/fuzz/FuzzInvariantV2.t.sol"
LOG="$REPO/audit/fuzz/v2/logs/campaign-${RUNS}x${DEPTH}.log"
mkdir -p "$(dirname "$LOG")"
start=$(date -Is)
set +e
(cd "$WORK" && FOUNDRY_INVARIANT_RUNS=$RUNS FOUNDRY_INVARIANT_DEPTH=$DEPTH \
  forge test --match-path 'test/v2/fuzz/*' -vv) > "$LOG" 2>&1
rc=$?
set -e
echo "start=$start end=$(date -Is) exit=$rc runs=$RUNS depth=$DEPTH" >> "$LOG"
grep -E 'runs:|Suite result|^\s+COV' "$LOG" || true
exit $rc
