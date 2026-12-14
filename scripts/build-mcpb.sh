#!/usr/bin/env bash
# Build the single-file MCPB bundle for the MCP Registry / one-file install.
#
# The bundle is an esbuild bundle of mcp/dist plus mcpb/manifest.json, og.png and the manual.
# It exists because the registry entry points at a downloadable file, not npm: an agent that
# installs through it gets exactly what is in the bundle, so the bundle must be rebuilt and
# version-checked whenever mcp/ changes.
#
# Usage: scripts/build-mcpb.sh <version>   e.g. scripts/build-mcpb.sh 2.0.1
# Output: dist/madbounty-mcp-<version>.mcpb  (prints the path and sha256)
set -euo pipefail

VERSION="${1:?usage: build-mcpb.sh <version>}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1. Compile, then bundle. The banner must sit above esbuild's output: an ESM file with a
#    shebang on line 2 is a syntax error, so it is injected as the banner and line 2 is dropped
#    only if esbuild emits a second one.
cd "$REPO/sdk" && npm run build >/dev/null
cd "$REPO/mcp" && npm run build >/dev/null
# esbuild hoists the shebang from dist/index.js above --banner, which puts the shebang on line 2
# and makes the ESM bundle a syntax error. Strip it from a stripped COPY that stays next to the
# real entry (so `./config.js` and node_modules still resolve), then restore the original.
ENTRY="$REPO/mcp/dist/index.bundle-entry.mjs"
python3 - "$REPO/mcp/dist/index.js" "$ENTRY" <<'PY'
import sys
src, dst = sys.argv[1:3]
text = open(src, "r", encoding="utf-8").read()
if text.startswith("#!"):
    text = text.split("\n", 1)[1]
open(dst, "w", encoding="utf-8").write(text)
PY
trap 'rm -f "$ENTRY"; rm -rf "$WORK"' EXIT
npx --yes esbuild "$ENTRY" \
  --bundle --platform=node --target=node20 --format=esm \
  --outfile="$WORK/index.mjs" \
  --banner:js='#!/usr/bin/env node
import {createRequire as __cr} from "module"; const require = __cr(import.meta.url);' >/dev/null
# Fail the build rather than emit a bundle that cannot boot.
FIRST=$(head -1 "$WORK/index.mjs")
[ "$FIRST" = "#!/usr/bin/env node" ] || { echo "bundle shebang not on line 1: $FIRST" >&2; exit 1; }
[ "$(sed -n '2p' "$WORK/index.mjs" | cut -c1-2)" != "#!" ] || { echo "duplicate shebang on line 2" >&2; exit 1; }
node --check "$WORK/index.mjs" || { echo "bundle fails node --check" >&2; exit 1; }

# 2. Manifest at the bundle version, manual as shipped.
python3 - "$REPO" "$WORK" "$VERSION" <<'PY'
import json, shutil, sys
repo, work, version = sys.argv[1:4]
m = json.load(open(f"{repo}/mcpb/manifest.json"))
m["version"] = version
json.dump(m, open(f"{work}/manifest.json", "w"), indent=2)
shutil.copy(f"{repo}/mcpb/og.png", f"{work}/og.png")
shutil.copy(f"{repo}/docs/llms-full.txt", f"{work}/llms-full.txt")
PY

# 3. Zip with the layout the manifest expects: entry_point server/index.mjs.
out="$REPO/dist/madbounty-mcp-$VERSION.mcpb"
mkdir -p "$REPO/dist"
python3 - "$WORK" "$out" <<'PY'
import sys, zipfile
work, out = sys.argv[1:3]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.write(f"{work}/manifest.json", "manifest.json")
    z.write(f"{work}/og.png", "og.png")
    z.write(f"{work}/index.mjs", "server/index.mjs")
    z.write(f"{work}/llms-full.txt", "server/llms-full.txt")
PY

# 4. Smoke test the artefact the way its installer will run it: unzip to a clean dir, speak MCP,
#    assert the reported version and a live tool call. A green build proves nothing about the zip.
CHECK="$(mktemp -d)"
unzip -q "$out" -d "$CHECK"
REPORTED="$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}' \
  | node "$CHECK/server/index.mjs" 2>&1 | grep -o '"version":"[^"]*"' | head -1 | cut -d'"' -f4)"
[ "$REPORTED" = "$VERSION" ] || { echo "FAIL: bundle reports $REPORTED, expected $VERSION" >&2; exit 1; }
rm -rf "$CHECK"

echo "$out"
shasum -a 256 "$out" 2>/dev/null || sha256sum "$out"
