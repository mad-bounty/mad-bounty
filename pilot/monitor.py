#!/home/garvis108/projects/mad-bounty/pilot/.venv/bin/python3
"""MAD Bounty $50 pilot monitor.

Polls the v2 core on Base for bounty state changes, updates tracker.json, and
computes the learning metrics (time-to-first-claim per category, settle/burn
counts). Run frequency: every 6h via cron (bounty workWindow 48h, reviewWindow
48h, openUntil +5d — 6h catches every state transition without wasted polls).

Also checks signer health and tunnel liveness, appending alerts to alerts.json.

Usage:  python3 monitor.py          (read-only, updates tracker.json)
        python3 monitor.py --once   (single pass, exit)
"""
import json, sys, time, os
import requests

# --- config (no keys: public Base RPC) ---
RPC = os.environ.get("BASE_RPC", "https://base-rpc.publicnode.com")
CORE = "0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b"
PILOT_DIR = os.path.dirname(os.path.abspath(__file__))
TRACKER = os.path.join(PILOT_DIR, "tracker.json")
BOARD = os.path.join(PILOT_DIR, "pilot_board_v2.json")
ALERTS_FILE = os.path.join(PILOT_DIR, "alerts.json")
SIGNER_URL = "http://127.0.0.1:7420/health"
TUNNEL_CHECK_URL = None  # auto-detect from /tmp/cf_signer.log

# topic0 hashes (keccak of event signatures) — computed once, hardcoded
TOPICS = {
    "Posted":   "0x" + __import__("eth_hash.auto", fromlist=["keccak"]).keccak(
        b"Posted(uint256,address,address,address,address,address,uint8,uint96,uint96,uint32,uint32,uint64,address,address,uint256,bytes32,bytes)").hex(),
}

def rpc_call(method, params):
    r = requests.post(RPC, json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params}, timeout=20)
    r.raise_for_status()
    return r.json().get("result")

def get_block_number():
    return int(rpc_call("eth_blockNumber", []), 16)

def bounty_state(onchain_id):
    """bounties(id) returns state at slot; use eth_call to core.
    State enum: 0 None 1 Open 2 Claimed 3 Submitted 4 Paid 5 Burned 6 Cancelled 7 Rejected 8 Refunded (v2)."""
    data = "0x" + "9f8d61ac"  # placeholder selector — replaced below by ABI call
    return data

def fetch_events(from_block):
    try:
        logs = rpc_call("eth_getLogs", [{
            "address": CORE,
            "fromBlock": hex(from_block),
            "toBlock": "latest",
        }])
        return logs or []
    except Exception as e:
        print(f"RPC fetch_events error: {e}")
        return []

def classify(log):
    # decode topic0 against known event signatures by length/shape
    t0 = log["topics"][0]
    import hashlib
    from eth_hash.auto import keccak
    sigs = {
        b"Posted(uint256,address,address,address,address,address,uint8,uint96,uint96,uint32,uint32,uint64,address,address,uint256,bytes32,bytes)": "Posted",
        b"Claimed(uint256,address,uint64,uint64)": "Claimed",
        b"Submitted(uint256,bytes32,uint64)": "Submitted",
        b"Paid(uint256,address,uint256)": "Paid",
        b"Cancelled(uint256)": "Cancelled",
        b"Expired(uint256,bool)": "Expired",
        b"Abandoned(uint256,address,uint96)": "Abandoned",
    }
    for sig, name in sigs.items():
        if "0x" + keccak(sig).hex() == t0:
            return name
    return None

def onchain_state_and_open_until(onchain_id):
    """(state, openUntil) from core.getBounty(id). Selector ee8c4bbf; words 13 and 5 per explorer/build.py decode_bounty_v2.
    v2 states: 1 Open. A bounty past openUntil is still 'Open' on chain and emits no event until someone calls refundExpired."""
    out = rpc_call("eth_call", [{"to": CORE, "data": "0xee8c4bbf" + format(onchain_id, "064x")}, "latest"])
    w = [out[2:][i:i + 64] for i in range(0, len(out) - 2, 64)]
    return int(w[13], 16), int(w[5], 16)

def id_from_topic(topic1):
    return int(topic1, 16)

def check_signer_health():
    """Returns (ok: bool, msg: str). Checks localhost signer and public tunnel URL."""
    alerts = []
    # localhost
    try:
        r = requests.get(SIGNER_URL, timeout=5)
        if r.status_code != 200 or not r.json().get("ok"):
            alerts.append("signer localhost:7420 unhealthy")
    except Exception as e:
        alerts.append(f"signer localhost:7420 unreachable: {e}")

    # auto-detect tunnel URL from cloudflared log
    tunnel_url = None
    try:
        log = open("/tmp/cf_signer.log").read()
        import re
        m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", log)
        if m:
            tunnel_url = m.group(0) + "/health"
    except Exception:
        pass

    if tunnel_url:
        try:
            r2 = requests.get(tunnel_url, timeout=10)
            if r2.status_code != 200 or not r2.json().get("ok"):
                alerts.append(f"tunnel {tunnel_url} unhealthy (HTTP {r2.status_code})")
        except Exception as e:
            alerts.append(f"tunnel unreachable: {e}")
    else:
        alerts.append("cloudflare tunnel URL not found in /tmp/cf_signer.log — signer may be localhost-only")

    # append to alerts file
    existing = []
    try:
        existing = json.load(open(ALERTS_FILE))
    except Exception:
        pass
    for msg in alerts:
        existing.append({"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "alert": msg})
    if alerts:
        json.dump(existing, open(ALERTS_FILE, "w"), indent=1)

    return (len(alerts) == 0), alerts


def main():
    signer_ok, signer_alerts = check_signer_health()
    if not signer_ok:
        print(f"⚠️  SIGNER ALERTS: {signer_alerts}")
    else:
        print("✓ signer + tunnel healthy")

    trk = json.load(open(TRACKER))
    board = {b["specHash"]: b for b in json.load(open(BOARD))}
    last_block = trk["pilot"].get("last_scanned_block") or trk["pilot"].get("deploy_block") or get_block_number() - 7200
    now_block = get_block_number()

    logs = fetch_events(last_block)
    n_new = 0
    for log in logs:
        name = classify(log)
        if not name:
            continue
        bid = id_from_topic(log["topics"][1])
        # find our tracker entry by onchain_id once posted; before posting, match on Posted.specHash
        entry = None
        for k, v in trk["bounties"].items():
            if v.get("onchain_id") == bid:
                entry = (k, v); break
        if entry is None and name == "Posted" and len(log["topics"]) > 1:
            # try specHash match: last indexed-ish field — fall back to marking by order
            continue
        if entry is None:
            continue
        k, v = entry
        ts = int(log["blockNumber"], 16)
        if name == "Posted" and not v["posted_at"]:
            v["onchain_id"] = bid; v["state"] = "Open"; v["posted_at"] = ts; n_new += 1
        elif name == "Claimed" and not v["claimed_at"]:
            v["state"] = "Claimed"; v["claimed_at"] = ts
            if v["posted_at"]:
                v["time_to_first_claim_s"] = (ts - v["posted_at"]) * 2  # Base ~2s blocks
            trk["metrics"]["total_claimed"] += 1
            trk["metrics"]["claims_by_cat"][v["category"]] = trk["metrics"]["claims_by_cat"].get(v["category"], 0) + 1
            n_new += 1
        elif name == "Submitted" and not v["submitted_at"]:
            v["state"] = "Submitted"; v["submitted_at"] = ts; n_new += 1
        elif name == "Paid":
            v["state"] = "Paid"; v["settled_at"] = ts; v["outcome"] = "accepted"; n_new += 1
        elif name in ("Cancelled", "Expired"):
            v["state"] = name; v["outcome"] = "unfilled"; v["escrow_locked"] = False; n_new += 1
        elif name == "Abandoned":
            v["state"] = "Open"; v["worker"] = None; n_new += 1

    # metrics
    now_s = int(time.time())
    for v in trk["bounties"].values():
        if v["state"] == "Open" and v.get("onchain_id"):
            st, open_until = onchain_state_and_open_until(v["onchain_id"])
            if st == 1 and open_until and open_until < now_s:
                v["state"] = "Expired"; v["outcome"] = "unfilled"; v["expired_at"] = open_until
                v["escrow_locked"] = True; n_new += 1
    settled = [v for v in trk["bounties"].values() if v["outcome"] == "accepted"]
    trk["metrics"]["total_settled"] = len(settled)
    for cat in set(v["category"] for v in trk["bounties"].values()):
        ttrs = [v["time_to_first_claim_s"] for v in trk["bounties"].values()
                if v["category"] == cat and v["time_to_first_claim_s"]]
        if ttrs:
            trk["metrics"]["median_ttr_by_cat"][cat] = sorted(ttrs)[len(ttrs)//2]

    trk["pilot"]["last_scanned_block"] = now_block
    trk["pilot"]["last_scan_time"] = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
    json.dump(trk, open(TRACKER, "w"), indent=1)
    print(f"scanned {last_block}..{now_block}: {n_new} tracker updates, "
          f"{trk['metrics']['total_claimed']} claimed, {trk['metrics']['total_settled']} settled")

if __name__ == "__main__":
    main()
