#!/usr/bin/env bash
# MAD Bounty v2 — Genesis launch sequence (post arm())
# Correct order: preStage() until preStageDone → realign() if pool off-price → run() → 30m → buyback()
set -euo pipefail

export PATH="$HOME/.foundry/bin:$PATH"
RPC=https://mainnet.base.org
KEY_FILE=~/.secrets/madb-mainnet-deployer.key
GENESIS=0x817e7bE3cB7D48D96Ad7044f8504BBc8DA1BBF7a
BURNER=0xdCdBC920c6A84eFa774E285B3d6e5FF35dF779FD
SQRT_P0_MAD0=3543191142285914205922   # MAD is token0 (0x11d5 < 0x8335)

log() { echo "[$(date -u +%H:%M:%SZ)] $*"; }

send() {
  local DESC=$1; shift
  log "$DESC"
  local OUT
  OUT=$(cast send "$@" --rpc-url $RPC --private-key "$(cat $KEY_FILE)" 2>&1)
  local HASH
  HASH=$(echo "$OUT" | grep -E "^transactionHash" | awk '{print $2}')
  log "  tx: ${HASH:-FAILED}"
  if echo "$OUT" | grep -qi "error\|revert"; then
    log "ERROR: $DESC reverted — aborting"
    echo "$OUT" | grep -i "error\|revert" | head -3
    exit 1
  fi
}

# --- 1. Confirm armed ---
ARMED=$(cast call $GENESIS "armed()(bool)" --rpc-url $RPC)
[ "$ARMED" = "true" ] || { log "ERROR: not armed"; exit 1; }
log "armed = true ✅"

# --- 2. preStage() loop until preStageDone ---
log "Starting preStage loop..."
for i in $(seq 1 20); do
  DONE=$(cast call $GENESIS "preStageDone()(bool)" --rpc-url $RPC 2>/dev/null || echo "false")
  if [ "$DONE" = "true" ]; then
    log "preStageDone = true ✅ (after $((i-1)) calls)"
    break
  fi
  send "preStage() $i" $GENESIS "preStage()"
  sleep 5
done
DONE=$(cast call $GENESIS "preStageDone()(bool)" --rpc-url $RPC)
[ "$DONE" = "true" ] || { log "ERROR: preStageDone still false after 20 attempts"; exit 1; }

# --- 3. realign() loop — only needed if pool front-run off p0 ---
RDONE=$(cast call $GENESIS "realignDone()(bool)" --rpc-url $RPC 2>/dev/null || echo "false")
if [ "$RDONE" = "true" ]; then
  log "realignDone = true already ✅ (pool at p0)"
else
  log "Pool may be off-price — running realign loop..."
  for i in $(seq 1 10); do
    RDONE=$(cast call $GENESIS "realignDone()(bool)" --rpc-url $RPC 2>/dev/null || echo "false")
    [ "$RDONE" = "true" ] && { log "realignDone = true ✅"; break; }
    log "  realign($SQRT_P0_MAD0) — attempt $i"
    send "realign attempt $i" $GENESIS "realign(uint160)" $SQRT_P0_MAD0
    sleep 6
  done
fi
RDONE=$(cast call $GENESIS "realignDone()(bool)" --rpc-url $RPC 2>/dev/null || echo "false")
[ "$RDONE" = "true" ] || { log "ERROR: realignDone still false — pool hostile, check manually"; exit 1; }

# --- 4. run() ---
send "run()" $GENESIS "run()"
RUN_AT=$(cast call $GENESIS "runAt()(uint256)" --rpc-url $RPC)
log "run() confirmed ✅ — runAt=$RUN_AT"

# --- 5. Wait 30 min (TWAP window) ---
log "Waiting 1800s before first buyback()..."
sleep 1800

# --- 6. buyback() ---
send "buyback()" $BURNER "buyback()"
log "Genesis launch complete ✅"
