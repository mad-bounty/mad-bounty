#!/usr/bin/env bash
# MAD Bounty v2 — Genesis launch sequence (post arm())
# Run after treasury signs arm(true) on the Safe.
# Usage: bash scripts/launch_genesis.sh
set -euo pipefail

export PATH="$HOME/.foundry/bin:$PATH"
RPC=https://mainnet.base.org
KEY_FILE=~/.secrets/madb-mainnet-deployer.key
GENESIS=0x817e7bE3cB7D48D96Ad7044f8504BBc8DA1BBF7a
BURNER=0xdCdBC920c6A84eFa774E285B3d6e5FF35dF779FD
SQRT_P0_MAD0=3543191142285914205922   # MAD is token0 (0x11d5 < 0x8335)
REALIGN_LIMIT=$SQRT_P0_MAD0

log() { echo "[$(date -u +%H:%M:%SZ)] $*"; }

# --- 1. Wait for arm() ---
log "Polling for armed()..."
for i in $(seq 1 120); do
  ARMED=$(cast call $GENESIS "armed()(bool)" --rpc-url $RPC 2>/dev/null || echo "false")
  if [ "$ARMED" = "true" ]; then
    log "armed = true ✅"
    break
  fi
  [ $i -eq 120 ] && { log "ERROR: arm() not confirmed after 10 min — aborting"; exit 1; }
  sleep 5
done

# --- 2. realign() loop until realignDone ---
log "Starting realign loop..."
for i in $(seq 1 10); do
  DONE=$(cast call $GENESIS "realignDone()(bool)" --rpc-url $RPC 2>/dev/null || echo "false")
  if [ "$DONE" = "true" ]; then
    log "realignDone = true ✅"
    break
  fi
  log "realign($REALIGN_LIMIT) — attempt $i"
  cast send $GENESIS "realign(uint160)" $REALIGN_LIMIT \
    --rpc-url $RPC --private-key "$(cat $KEY_FILE)" 2>&1 | grep -E "hash|status|error" | head -3
  sleep 6
done
DONE=$(cast call $GENESIS "realignDone()(bool)" --rpc-url $RPC)
[ "$DONE" = "true" ] || { log "ERROR: realignDone still false after 10 attempts — check for front-run"; exit 1; }

# --- 3. preStage() × 5 ---
log "Firing preStage() × 5..."
for i in 1 2 3 4 5; do
  log "  preStage() $i/5"
  HASH=$(cast send $GENESIS "preStage()" \
    --rpc-url $RPC --private-key "$(cat $KEY_FILE)" 2>&1 | grep "^transactionHash" | awk '{print $2}')
  log "  tx: $HASH"
  sleep 4
done

# --- 4. run() ---
log "Calling run()..."
HASH=$(cast send $GENESIS "run()" \
  --rpc-url $RPC --private-key "$(cat $KEY_FILE)" 2>&1 | grep "^transactionHash" | awk '{print $2}')
log "run() tx: $HASH ✅"

# Record runAt
RUN_AT=$(cast call $GENESIS "runAt()(uint256)" --rpc-url $RPC)
log "runAt = $RUN_AT ($(date -u -d @$RUN_AT 2>/dev/null || date -u -r $RUN_AT))"

# --- 5. Wait 30 min ---
log "Waiting 1800s before first buyback()..."
sleep 1800

# --- 6. buyback() ---
log "Calling buyback()..."
HASH=$(cast send $BURNER "buyback()" \
  --rpc-url $RPC --private-key "$(cat $KEY_FILE)" 2>&1 | grep "^transactionHash" | awk '{print $2}')
log "buyback() tx: $HASH ✅"

log "Genesis launch complete."
