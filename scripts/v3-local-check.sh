#!/usr/bin/env bash
# One-command, reproducible local validation of the protocol v3 preview.
#
#   bash scripts/v3-local-check.sh
#
# From a clean checkout this does, in order:
#   1. fresh offline `npm ci` in sdk/, mcp/, integrations/ai-sdk/ and app/
#   2. full offline `forge build`
#   3. scoped v3 Forge tests (test/v3/*)
#   4. generated ABI drift check (sdk/scripts/gen-abi-v3.mjs --check)
#   5. SDK v3 tests (client, replay, replay CLI) on loopback Anvil
#   6. local SDK links + opt-in MCP stdio v3 test
#   7. opt-in AI SDK v3 unit + Anvil tests
#   8. app v3 model/pinned/route/Anvil tests (browser preview code)
#   9. v3 discovery and channel/link drift checks
#
# Any failure, and any skipped/pending case in a required v3 suite, exits non-zero.
# Local only: loopback Anvil with Foundry's public test keys, no network, no real keys.
# Logs and machine-readable reports are written to out/v3-local-check/ (gitignored).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.foundry/bin:$PATH"
OUT="$ROOT/out/v3-local-check"
mkdir -p "$OUT"

# Required case counts observed on the reference run. A suite that silently stops running
# cases (e.g. a skipIf that now skips) fails here even if it exits zero.
MIN_FORGE=58
MIN_SDK=25
MIN_MCP=2
MIN_AI_SDK=10
MIN_APP=38

step() { printf '\n== %s\n' "$*"; }
die() { printf 'v3-local-check: FAIL: %s\n' "$*" >&2; exit 1; }

node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
[ "$node_major" = "22" ] || die "Node 22 is required (found: $(node -v 2>/dev/null || echo none))"
for bin in forge anvil npm python3; do
  command -v "$bin" >/dev/null 2>&1 || die "missing $bin (Foundry tools are expected in ~/.foundry/bin)"
done

check_vitest() { # label report.json minimum
  python3 - "$1" "$2" "$3" <<'PY'
import json, sys
label, path, minimum = sys.argv[1], sys.argv[2], int(sys.argv[3])
try:
    d = json.load(open(path, encoding='utf-8'))
except Exception as e:
    sys.exit(f"{label}: cannot read vitest report {path}: {e}")
total = d.get("numTotalTests", 0)
passed = d.get("numPassedTests", 0)
failed = d.get("numFailedTests", 0)
skipped = d.get("numPendingTests", 0) + d.get("numTodoTests", 0)
bad = [f"{a.get('fullName')} [{a.get('status')}]"
       for r in d.get("testResults", []) for a in r.get("assertionResults", [])
       if a.get("status") != "passed"]
if failed or skipped or bad or not d.get("success") or passed != total:
    sys.exit(f"{label}: failed={failed} skipped={skipped} passed={passed}/{total}"
             + (f"; non-passing: {bad[:5]}" if bad else ""))
if total < minimum:
    sys.exit(f"{label}: only {total} cases ran, expected at least {minimum}")
print(f"{label}: {passed}/{total} passed, 0 failed, 0 skipped")
PY
}

check_forge() { # log minimum
  python3 - "$1" "$2" <<'PY'
import re, sys
log, minimum = sys.argv[1], int(sys.argv[2])
text = open(log, encoding='utf-8', errors='replace').read()
m = re.search(r'Ran (\d+) test suites?.*?: (\d+) tests passed, (\d+) failed, (\d+) skipped', text)
if not m:
    sys.exit("forge v3: no test summary in log")
suites, passed, failed, skipped = map(int, m.groups())
if failed or skipped:
    sys.exit(f"forge v3: {failed} failed, {skipped} skipped")
if passed < minimum:
    sys.exit(f"forge v3: only {passed} cases passed, expected at least {minimum}")
print(f"forge v3: {passed} passed, 0 failed, 0 skipped across {suites} suites")
PY
}

check_tap() { # log minimum
  python3 - "$1" "$2" <<'PY'
import re, sys
log, minimum = sys.argv[1], int(sys.argv[2])
text = open(log, encoding='utf-8', errors='replace').read()
def count(key):
    m = re.search(r'^# %s (\d+)$' % key, text, re.M)
    return int(m.group(1)) if m else -1
tests, passed, failed, skipped = (count(k) for k in ('tests', 'pass', 'fail', 'skipped'))
if min(tests, passed, failed, skipped) < 0:
    sys.exit("app v3: no TAP summary in log")
if failed or skipped or passed != tests:
    sys.exit(f"app v3: failed={failed} skipped={skipped} passed={passed}/{tests}")
if passed < minimum:
    sys.exit(f"app v3: only {passed} cases passed, expected at least {minimum}")
print(f"app v3: {passed}/{tests} passed, 0 failed, 0 skipped")
PY
}

run_logged() { # logfile command...
  local log="$1"; shift
  if ! "$@" >"$log" 2>&1; then
    tail -40 "$log" >&2 || true
    die "$* (see $log)"
  fi
}

step "1/9 fresh offline npm ci (sdk, mcp, integrations/ai-sdk, app)"
for pkg in sdk mcp integrations/ai-sdk app; do
  name="${pkg//\//-}"
  run_logged "$OUT/npm-ci-$name.log" npm ci --offline --no-audit --no-fund --prefix "$pkg"
  echo "  npm ci --offline: $pkg"
done

step "2/9 full offline forge build"
run_logged "$OUT/forge-build.log" forge build --offline
echo "  forge build --offline: ok"

step "3/9 scoped v3 Forge tests (test/v3/*)"
if ! forge test --offline --match-path 'test/v3/*' >"$OUT/forge-v3.log" 2>&1; then
  tail -40 "$OUT/forge-v3.log" >&2
  die "forge test --match-path 'test/v3/*' failed (see $OUT/forge-v3.log)"
fi
check_forge "$OUT/forge-v3.log" "$MIN_FORGE"

step "4/9 generated ABI check"
run_logged "$OUT/abi-check.log" node sdk/scripts/gen-abi-v3.mjs --check
echo "  abiV3.ts matches the compiled MADBountyCoreV3 ABI"

step "5/9 SDK v3 tests (client, replay, replay CLI) on loopback Anvil"
run_logged "$OUT/sdk-build.log" npm --prefix sdk run build
if ! (cd sdk && node_modules/.bin/vitest run test/clientV3.anvil.test.ts test/v3Replay.anvil.test.ts test/v3ReplayCli.test.ts \
        --reporter=default --reporter=json --outputFile="$OUT/sdk-v3.json") >"$OUT/sdk-v3.log" 2>&1; then
  tail -40 "$OUT/sdk-v3.log" >&2
  die "sdk v3 tests failed (see $OUT/sdk-v3.log)"
fi
check_vitest "sdk v3" "$OUT/sdk-v3.json" "$MIN_SDK"

step "6/9 local SDK link + opt-in MCP stdio v3 test"
run_logged "$OUT/mcp-link.log" npm --prefix mcp run link:sdk
run_logged "$OUT/mcp-build.log" npm --prefix mcp run build
if ! (cd mcp && node_modules/.bin/vitest run test/stdioV3.test.ts \
        --reporter=default --reporter=json --outputFile="$OUT/mcp-v3.json") >"$OUT/mcp-v3.log" 2>&1; then
  tail -40 "$OUT/mcp-v3.log" >&2
  die "mcp stdio v3 test failed (see $OUT/mcp-v3.log)"
fi
check_vitest "mcp v3 stdio" "$OUT/mcp-v3.json" "$MIN_MCP"

step "7/9 local SDK link + opt-in AI SDK v3 tests on loopback Anvil"
run_logged "$OUT/ai-sdk-link.log" npm --prefix integrations/ai-sdk run link:sdk
run_logged "$OUT/ai-sdk-build.log" npm --prefix integrations/ai-sdk run build
if ! (cd integrations/ai-sdk && node_modules/.bin/vitest run test/v3.test.ts test/v3-anvil.test.ts \
        --reporter=default --reporter=json --outputFile="$OUT/ai-sdk-v3.json") >"$OUT/ai-sdk-v3.log" 2>&1; then
  tail -40 "$OUT/ai-sdk-v3.log" >&2
  die "ai-sdk v3 tests failed (see $OUT/ai-sdk-v3.log)"
fi
check_vitest "ai-sdk v3" "$OUT/ai-sdk-v3.json" "$MIN_AI_SDK"

step "8/9 app v3 tests (model, pinned config, route, Anvil 8681)"
if ! (cd app && node --test --import tsx --test-reporter=tap \
        test/v3-model.test.ts test/v3-pinned.test.ts test/v3-route.test.ts test/v3-anvil.test.ts) \
        >"$OUT/app-v3.tap" 2>&1; then
  tail -40 "$OUT/app-v3.tap" >&2
  die "app v3 tests failed (see $OUT/app-v3.tap)"
fi
check_tap "$OUT/app-v3.tap" "$MIN_APP"

step "9/9 v3 discovery and channel/link checks"
run_logged "$OUT/discovery.log" python3 scripts/check_v3_discovery.py
cat "$OUT/discovery.log"
run_logged "$OUT/channels.log" python3 scripts/check_v3_channels.py
cat "$OUT/channels.log"

printf '\nv3-local-check: PASS\n'
printf '  logs and reports: %s\n' "$OUT"
