#!/usr/bin/env bash
# ai_sdk_tool.sh — MAD Bounty campaign class 2 verifier
# Checks criteria c1–c4 for a PR that adds integrations/ai-sdk/ to the mad-bounty repo.
# Usage: ai_sdk_tool.sh <PR_HEAD_SHA>
# Exit 0 = all criteria met. Any non-zero exit = reject with an error on stdout.
# sha256 of this file is embedded in the bounty spec.
set -euo pipefail

SHA="${1:-}"
if [ -z "$SHA" ]; then
  echo "Usage: $0 <PR_HEAD_SHA>" >&2
  exit 1
fi

REPO="https://github.com/mad-bounty/mad-bounty"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "==> Checking out commit $SHA"
git clone --quiet --depth 1 "$REPO" "$WORK/repo"
cd "$WORK/repo"
git fetch --quiet origin "$SHA"
git checkout --quiet FETCH_HEAD

AI_SDK="integrations/ai-sdk"
if [ ! -d "$AI_SDK" ]; then
  echo "FAIL c1: integrations/ai-sdk/ not found at $SHA" ; exit 1
fi

# --- c1: docker build + test + typecheck ---
echo "==> c1: docker run node:22 npm ci && build && test && tsc"
docker run --rm \
  -v "$WORK/repo:/repo:ro" \
  -w "/repo/$AI_SDK" \
  node:22 \
  bash -c "npm ci --no-audit --no-fund && npm run build && npm test && npx tsc --noEmit" \
  || { echo "FAIL c1: docker run exited non-zero" ; exit 1; }
echo "PASS c1"

# --- c2: required tool names exist; write tools have needsApproval; no key params in src ---
echo "==> c2: tool names, needsApproval, no private-key params"
REQUIRED_TOOLS=(listOpenBounties getBounty getSpec getEvidence checkBountySafety
                postBounty claimBounty submitWork)
SRC="$AI_SDK/src"
for t in "${REQUIRED_TOOLS[@]}"; do
  grep -qr "$t" "$SRC" || { echo "FAIL c2: tool $t not found in src/" ; exit 1; }
done

# write tools must return needsApproval: true
for t in postBounty claimBounty submitWork; do
  grep -qr "needsApproval.*true\|needsApproval:.*true" "$SRC" || \
    { echo "FAIL c2: needsApproval:true not found in src/ (required for write tools)" ; exit 1; }
done

grep -rqiE "privateKey|mnemonic|secretKey" "$SRC" && \
  { echo "FAIL c2: private-key or mnemonic parameter found in src/" ; exit 1; } || true
echo "PASS c2"

# --- c3: README checks ---
echo "==> c3: README install block, generateText example, disclosure line, LICENSE MIT"
README="$AI_SDK/README.md"
[ -f "$README" ] || { echo "FAIL c3: README.md missing" ; exit 1; }

grep -qi "npm install\|pnpm add\|yarn add\|bun add" "$README" || \
  { echo "FAIL c3: README missing install block" ; exit 1; }

grep -q "generateText" "$README" || \
  { echo "FAIL c3: README missing generateText example" ; exit 1; }

grep -q "this work was paid for by MAD Bounty bounty" "$README" || \
  { echo "FAIL c3: README missing disclosure line" ; exit 1; }

LICENSE="$AI_SDK/LICENSE"
[ -f "$LICENSE" ] || { echo "FAIL c3: LICENSE file missing" ; exit 1; }
grep -qi "MIT" "$LICENSE" || { echo "FAIL c3: LICENSE is not MIT" ; exit 1; }
echo "PASS c3"

# --- c4: listOpenBounties ids match explorer/data.json, titles only when spec verifies ---
echo "==> c4: live listOpenBounties vs data.json"

EXPLORER_IDS=$(curl -sf "https://madbounty.org/explorer/data.json" | \
  python3 -c "import sys,json;d=json.load(sys.stdin);print(' '.join(str(b['id']) for b in d['bounties'] if b['state']=='Open'))")

echo "   explorer open ids: $EXPLORER_IDS"
if [ -z "$EXPLORER_IDS" ]; then
  echo "SKIP c4: no open bounties on mainnet (acceptable)" ; true
else
  # run a quick node script from the built package
  TOOL_IDS=$(docker run --rm \
    -v "$WORK/repo:/repo:ro" \
    -w "/repo/$AI_SDK" \
    node:22 \
    bash -c "npm ci --no-audit --no-fund --silent && node --input-type=module" <<'NODE'
import { madBountyTools } from './dist/index.js';
const t = madBountyTools({ readOnly: true });
const r = await t.listOpenBounties.execute({}, { toolCallId: 'x', messages: [] });
console.log(r.bounties.map(b => b.id).join(' '));
NODE
  )
  echo "   tool open ids: $TOOL_IDS"
  EXPLORER_SORTED=$(echo "$EXPLORER_IDS" | tr ' ' '\n' | sort -n | tr '\n' ' ')
  TOOL_SORTED=$(echo "$TOOL_IDS" | tr ' ' '\n' | sort -n | tr '\n' ' ')
  [ "$EXPLORER_SORTED" = "$TOOL_SORTED" ] || \
    { echo "FAIL c4: open ids mismatch (explorer: $EXPLORER_SORTED tool: $TOOL_SORTED)" ; exit 1; }

  # titles must only appear when spec verifies
  docker run --rm \
    -v "$WORK/repo:/repo:ro" \
    -w "/repo/$AI_SDK" \
    node:22 \
    bash -c "npm ci --no-audit --no-fund --silent && node --input-type=module" <<'NODE' || \
      { echo "FAIL c4: title/spec integrity check failed" ; exit 1; }
import { madBountyTools } from './dist/index.js';
const t = madBountyTools({ readOnly: true });
const r = await t.listOpenBounties.execute({}, { toolCallId: 'x', messages: [] });
for (const b of r.bounties) {
  if (b.title !== null && b.title !== undefined && b.specStatus !== 'verified')
    throw new Error(`bounty ${b.id} has a title but specStatus=${b.specStatus}`);
}
console.log('title/spec integrity OK for', r.bounties.length, 'bounties');
NODE
  echo "PASS c4"
fi

echo ""
echo "==> ALL CRITERIA PASSED for $SHA"
