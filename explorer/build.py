#!/usr/bin/env python3
"""MAD Bounty explorer: static HTML generator over MADBountyCore events. Stdlib only.

    python3 explorer/build.py [--net mainnet|sepolia] [--out|--output site/explorer] [--cache PATH]

--net defaults to $MADB_NET (else mainnet). Reads deployments/base-<net>.json (v1 core) and, when present,
deployments/base-<net>-v2.json (v2 core: rendered as v2 bounty cards; absent -> warning, v1 only).
Reads deployments/base-<net>.json, scans core events incrementally (cache-<net>.json keeps the
last scanned block, raw logs and block timestamps), reads live state with eth_call, and writes
plain HTML (no JS, no cookies) + data.json + sitemap.xml. Prints one line:
    N bounties, M events, changed=yes|no
changed ignores the 'Last updated' line (HTML) and generatedAt/block (JSON).
"""
import argparse
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from keccak import keccak256, to_checksum  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SITE = "https://madbounty.org"
BURN = "0x000000000000000000000000000000000000dead"
REORG_MARGIN = 30          # re-scan this many blocks each run; logs are deduped by (tx, logIndex)
FEED_LEN = 50
LATEST_LEN = 25

NETS = {
    "mainnet": {
        "json": "deployments/base-mainnet.json", "label": "Base", "chainId": 8453,
        "rpcs": ["https://base-rpc.publicnode.com", "https://mainnet.base.org"],
        "venice": "venice:base-mainnet",
        "scan": "https://basescan.org",
    },
    "sepolia": {
        "json": "deployments/base-sepolia.json", "label": "Base Sepolia (testnet)", "chainId": 84532,
        "rpcs": ["https://base-sepolia-rpc.publicnode.com", "https://sepolia.base.org"],
        "venice": "venice:base-sepolia",
        "scan": "https://sepolia.basescan.org",
    },
}

def _truncate(text, n=240):
    """Collapse whitespace and clip to n chars including a trailing ellipsis."""
    if text is None:
        return None
    s = " ".join(str(text).split())
    if not s:
        return None
    return s if len(s) <= n else s[:n - 1] + "…"


def card_for(bounty_id, spec_hash, cards):
    """Task-card URL for this bounty, or None when the card is not safe to link.

    The id alone is not enough: ids collide across cores and site/r/ also holds retained cards
    for earlier ids. A card is only safe to link when its own recorded specHash equals the
    bounty's specHash (or the card's hash is genuinely unknown), never on a mismatch.
    """
    bid = int(bounty_id)
    if bid not in cards:
        return None
    recorded = cards[bid]
    if recorded is not None and recorded != (str(spec_hash or "").lower() or None):
        return None
    return f"https://madbounty.org/r/{bid}/"


def _rubric_on_disk(pilot_id):
    return os.path.exists(os.path.join(REPO, "site", "rubrics", f"{pilot_id}.json"))


def content_index(tracker, board, rubric_exists=None):
    """Board id -> task text, keyed by lowercase specHash.

    Ids are not a join key: bounty ids 1..46 exist on both cores, so an id-keyed lookup attaches
    one core's task text to the other core's bounty. specHash is the hash of the exact spec text
    the poster committed to on-chain, which makes it the only honest key.

    Sources: pilot/pilot_board_v2.json (title, deliverable, acceptance, category, spec_json) and
    pilot/tracker.json (specHash + category/title for board ids whose board row drifted).
    A board id with no rubric file on disk gets rubricUrl None — never a URL that 404s.
    """
    idx = {}
    if rubric_exists is None:
        rubric_exists = _rubric_on_disk
    tmap = (tracker or {}).get("bounties") or {}
    rows = {b["id"]: b for b in (board or []) if isinstance(b, dict) and b.get("id")}
    for pid in list(rows) + [p for p in tmap if p not in rows]:
        b, t = rows.get(pid) or {}, tmap.get(pid) or {}
        h = str(b.get("specHash") or t.get("specHash") or "").lower()
        if not h:
            continue
        spec = b.get("spec_json")
        if isinstance(spec, str):
            try:
                spec = json.loads(spec)
            except ValueError:
                spec = None
        elif not isinstance(spec, dict):
            spec = None
        idx[h] = {
            "pilotId": pid,
            "title": b.get("title") or t.get("title"),
            "deliverable": b.get("deliverable"),
            "category": b.get("category") or t.get("category"),
            "acceptance": b.get("acceptance"),
            "spec": spec,
            "rubricUrl": f"https://madbounty.org/rubrics/{pid}.json" if rubric_exists(pid) else None,
        }
    return idx


def check_snapshot(expected, actual, block_time, clock):
    if expected != actual or not -60 <= clock - block_time <= 300:
        raise ValueError('Incomplete or stale inventory; do not refresh the heartbeat')


def verified_spec(calldata, digest):
    try:
        raw = extract_spec(bytes.fromhex(calldata[2:]), digest)
        obj = json.loads(bytes.fromhex(raw).decode())
        json.dumps(obj, allow_nan=False).encode()
        return obj if isinstance(obj, dict) else {}
    except (ValueError, RecursionError):
        return {}


def build_open_feed(v1_bounties, v2_bounties, now_ts, labels=None, ts=None, core_v2=None,
                    content=None, r_ids=None):
    """The claimable-now feed (open.json) built from both cores.

    A registry lets an agent install a tool; it does not let it see what is open, priced and
    payable at this moment. Any agent that can fetch a URL can read this and act without running
    an MCP server. Only Open, unexpired bounties; cheapest first; amounts as base-unit strings
    with a human display string alongside.

    `content` is the specHash-keyed content index (see content_index); `r_ids` is the map of
    id -> specHash for ids that have a /r/<id>/ task card on disk. A card is only linked when
    its specHash matches the bounty's: site/r/ also holds retained cards whose ids collide with
    a different bounty. A bounty whose specHash is not in `content` publishes
    title/deliverable/category/rubricUrl as null rather than guessing from its id.
    """
    labels = labels or {}
    ts = ts or (lambda t: str(t))
    content = content or {}
    # Accept {id: hash} or a plain set of ids. A set carries no hash, so it can only vouch for
    # ids whose specHash is unknown — never for a hash mismatch.
    cards = dict(r_ids) if isinstance(r_ids, dict) else {int(i): None for i in (r_ids or ())}
    SITE = "https://madbounty.org"

    def entry(b, version):
        asset = bounty_asset(b, version)
        explorer_url = f"{SITE}/explorer/v2/bounty/{b['id']}/" if version == 2 else f"{SITE}/explorer/bounty/{b['id']}/"
        spec_hash = str(b.get("specHash") or "").lower() or None
        card = card_for(b["id"], spec_hash, cards)
        url = card or explorer_url
        c = content.get(spec_hash) or {}
        spec = b.get("spec") or c.get("spec")
        if isinstance(spec, dict):
            c = {**{k: spec[k] for k in ("title", "deliverable", "category", "rubricUrl")
                    if isinstance(spec.get(k), str)}, **c}
        auth = b.get("claimAuthorizer")
        needs_sig = bool(auth) and str(auth) != ZERO
        e = {"id": b["id"], "coreVersion": version, "asset": asset,
             "reward": str(b["reward"]), "rewardDisplay": amount(b["reward"], asset),
             "deposit": str(b["deposit"]), "depositDisplay": amount(b["deposit"], asset),
             "verifier": to_checksum(b["verifier"]),
             "verifierLabel": labels.get(str(b["verifier"]).lower()),
             # A feed that hides the claim gate sends every agent into BadSig. Publish it.
             "claimAuthorizer": to_checksum(auth) if needs_sig else None,
             "requiresClaimSignature": needs_sig,
             "claimSignature": ("EIP-712 Claim(id,worker,deadline), domain (\"MADBounty\",\"2\",8453,"
                                + to_checksum(core_v2 or ZERO) + "), signed by claimAuthorizer"
                                ) if needs_sig else "none: claim(id,0,0x) directly",
             # The work itself, joined by specHash. Null means "not in the published board",
             # never "we guessed from the id".
             "title": c.get("title"),
             "deliverable": _truncate(c.get("deliverable")),
             "category": c.get("category"),
             "specHash": spec_hash, "spec": spec,
             "rubricUrl": c.get("rubricUrl"),
             "url": url,
             "claimUrl": f"{card}#claim" if card else url,
             "claim": f"{SITE}/llms-full.txt"}
        if b.get("openUntil"):
            e["openUntil"] = int(b["openUntil"])
            e["openUntilDisplay"] = ts(b["openUntil"])
        if version == 2:
            e["revisionsAllowed"] = 3
            e["reject"] = "reward and deposit burn on a final reject; v2 has no refund mode"
        else:
            e["rejectMode"] = "BURN" if b["rejectMode"] == 0 else "REFUND"
        return e

    def live(b, state):
        return state == "Open" and (not b.get("openUntil") or int(b["openUntil"]) > now_ts)

    open_v1 = [entry(b, 1) for b in v1_bounties if live(b, b["state"])]
    open_v2 = [entry(b, 2) for b in v2_bounties if live(b, state_name(b))]
    every = sorted(open_v1 + open_v2, key=lambda e: (int(e["reward"]), e["coreVersion"]))
    return {"count": len(every), "countBycore": {"v1": len(open_v1), "v2": len(open_v2)},
            "bounties": every}


def combined_stats(v1_bounties, v2_bounties):
    """Headline counts across both cores.

    The v1 stats block is the one the index page renders, so reading it alone said "Open for
    claims 0" while the v2 core held open bounties — the site told every visiting agent there
    was nothing to claim. Returns per-core counts plus a total; `v2` is None when no v2 core
    was read, so the page can keep the single-core presentation in that case.
    """
    def core_counts(lst, state_key="state"):
        states = [b.get(state_key) for b in lst]
        return {
            "posted": len(lst),
            "open": sum(1 for s in states if s == "Open"),
            "inProgress": sum(1 for s in states if s in ("Claimed", "Submitted", "Rejected")),
            "escrowed": sum(int(b.get("vaultBalance") or 0) for b in lst),
        }

    v1 = core_counts(v1_bounties)
    # None means no v2 core was read; [] means a v2 core was read and has no bounties.
    v2 = core_counts(v2_bounties) if v2_bounties is not None else None
    total = {"posted": v1["posted"] + (v2["posted"] if v2 else 0),
             "open": v1["open"] + (v2["open"] if v2 else 0),
             "inProgress": v1["inProgress"] + (v2["inProgress"] if v2 else 0),
             "escrowed": v1["escrowed"] + (v2["escrowed"] if v2 else 0)}
    return {"v1": v1, "v2": v2, "total": total}


def stats_payload(v1_stats, v1_bounties, v2_bounties):
    """The `stats` block for data.json: combined counts on top, per-core detail underneath.

    data.json used to publish the v1-only stats dict, so it said bountiesPosted 46 / openNow 0
    while the v2 core held the 10 open bounties. This keeps every key the old block had (nothing
    is removed — readers grep for byState, paidToWorkers, feeBps...), overrides the counts that
    span both cores with the combined number, and adds `total` / `v1` / `v2`.

    `scopes` says, per key, which cores a number covers: money totals are still v1-only because
    v2 can pay in MAD and mixing units would be a lie, and the per-core detail lives under v1/v2.
    """
    money = ("escrowedNow", "escrowedActive", "paidToWorkers", "burned", "returnedToAgents", "feesCollected")
    v1 = {k: (str(v) if k in money else v) for k, v in v1_stats.items()}
    both = combined_stats(v1_bounties, v2_bounties)
    lists = [b for b in (v1_bounties or [])] + [b for b in (v2_bounties or [])]
    by_state = {}
    for b in lists:
        s = b.get("state")
        by_state[s] = by_state.get(s, 0) + 1
    active = sum(1 for b in lists if b.get("state") not in TERMINAL)
    active_escrow = sum(int(b.get("vaultBalance") or 0) for b in lists if b.get("state") not in TERMINAL)

    out = dict(v1)                       # every pre-existing key survives
    out.update({
        "total": dict(both["total"]), "v1": v1, "v2": both["v2"],
        "bountiesPosted": both["total"]["posted"],
        "openNow": both["total"]["open"],
        "inProgressNow": both["total"]["inProgress"],
        "activeNow": active,
        "byState": by_state,
        "escrowedNow": str(both["total"]["escrowed"]),
        "escrowedActive": str(active_escrow),
        "scopes": {"byState": "both", "activeNow": "both", "inProgressNow": "both",
                   "escrowedNow": "both", "escrowedActive": "both", "bountiesPosted": "both",
                   "openNow": "both", "paidToWorkers": "v1", "burned": "v1",
                   "returnedToAgents": "v1", "feesCollected": "v1", "feeBps": "v1",
                   "distinctAgents": "v1", "distinctWorkers": "v1", "distinctVerifiers": "v1",
                   "events": "v1"},
    })
    return out


STATES = ["None", "Open", "Claimed", "Submitted", "Rejected", "Paid", "Burned", "Refunded", "Cancelled"]
# MADBountyCoreV2.State has no Refunded (C1: no REFUND reject mode); Cancelled moves to index 7.
STATES_V2 = ["None", "Open", "Claimed", "Submitted", "Rejected", "Paid", "Burned", "Cancelled"]
TERMINAL = {"Paid", "Burned", "Refunded", "Cancelled"}
STATE_PILL = {"Open": "blue", "Claimed": "gold", "Submitted": "gold", "Rejected": "red",
              "Paid": "blue", "Burned": "red", "Refunded": "", "Cancelled": ""}

# Exact signatures from src/MADBountyCore.sol (v1) and src/v2/MADBountyCoreV2.sol
EVENTS = {
    "Posted": "Posted(uint256,address,address,address,uint256,uint256,uint32,uint32,uint64,uint8,address,bytes32,bytes)",
    "Cancelled": "Cancelled(uint256)",
    "Expired": "Expired(uint256)",
    "Claimed": "Claimed(uint256,address,uint64)",
    "Submitted": "Submitted(uint256,bytes32,uint64)",
    "ReviewExtended": "ReviewExtended(uint256,uint64)",
    "Rejected": "Rejected(uint256,uint64)",
    "Reversed": "Reversed(uint256)",
    "Paid": "Paid(uint256,address,uint256,uint256,bool)",
    "Burned": "Burned(uint256,uint256)",
    "Refunded": "Refunded(uint256,uint256,uint256)",
    "Abandoned": "Abandoned(uint256,address,uint256)",
    "Owed": "Owed(uint256,address,uint256)",
    "Withdrawn": "Withdrawn(uint256,address,uint256)",
    "FeeLowered": "FeeLowered(uint256,uint256)",
}

# v2 event signatures (different from v1)
EVENTS_V2 = {
    "Posted": "Posted(uint256,address,address,address,address,uint8,uint256,uint256,uint32,uint32,uint64,address,address,uint256,bytes32,bytes)",
    "Claimed": "Claimed(uint256,address,uint64,uint64)",
    "Submitted": "Submitted(uint256,bytes32,uint8,uint64)",
    "Paid": "Paid(uint256,address,uint256,uint256,uint8)",
    "Expired": "Expired(uint256,bool)",
    "Rejected": "Rejected(uint256,uint64,bytes32)",
    "Reversed": "Reversed(uint256,bytes32)",
    "RevisionRequested": "RevisionRequested(uint256,uint8,bytes32,uint64)",
    # same signature as v1, still emitted by v2
    "Cancelled": "Cancelled(uint256)",
    "ReviewExtended": "ReviewExtended(uint256,uint64)",
    "Burned": "Burned(uint256,uint256)",
    "Abandoned": "Abandoned(uint256,address,uint256)",
    "Owed": "Owed(uint256,address,uint256)",
    "Withdrawn": "Withdrawn(uint256,address,uint256)",
    "FeeLowered": "FeeLowered(uint256,uint256)",
    # v2 only
    "FeeRouted": "FeeRouted(uint256,bool)",
    "ParentPosted": "ParentPosted(uint256,address,uint8,uint256,uint256,bytes32)",
    "MadSet": "MadSet(address)",
}
NO_ID_V2 = {"FeeLowered", "MadSet"}   # no indexed bounty id (ParentPosted's topic is a parentId)

TOPIC = {"0x" + keccak256(sig.encode()).hex(): name for name, sig in EVENTS.items()}
TOPIC_V2 = {"0x" + keccak256(sig.encode()).hex(): name for name, sig in EVENTS_V2.items()}


def selector(sig):
    return "0x" + keccak256(sig.encode()).hex()[:8]


SEL_BOUNTIES = selector("bounties(uint256)")
SEL_FEEOF = selector("feeBpsOf(uint256)")
SEL_NEXTID = selector("nextId()")
SEL_FEE = selector("feeBps()")
SEL_BAL = selector("balanceOf(address)")
SEL_GETBOUNTY_V2 = selector("getBounty(uint256)")  # v2 uses getBounty instead of bounties


# ------------------------------------------------------------------------------------------- RPC

class RpcError(Exception):
    pass


class Rpc:
    def __init__(self, urls):
        self.urls = list(urls)
        self.i = 0
        self.calls = 0
        self.waits = 0

    @property
    def url(self):
        return self.urls[self.i]

    def _post(self, payload, url):
        if url.startswith("venice:"):
            # Paid last resort (operator box only, MADB_VENICE=1): Venice crypto RPC via ~/.hermes/scripts/venice_rpc.py.
            sys.path.insert(0, os.path.expanduser("~/.hermes/scripts"))
            from venice_rpc import venice_post
            try:
                return venice_post(url[7:], payload, "madb explorer: free RPCs failed")
            except urllib.error.HTTPError as e:
                raise RpcError(f"HTTP {e.code}: {e.read().decode(errors='replace')[:300]}")
            except (urllib.error.URLError, TimeoutError, OSError) as e:
                raise RpcError(f"network: {e}")
        req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                     headers={"content-type": "application/json", "user-agent": "madb-explorer/1"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="replace")[:300]
            raise RpcError(f"HTTP {e.code}: {body}")
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise RpcError(f"network: {e}")

    def _send(self, payload, failover=True):
        last = None
        for attempt in range(6):
            try:
                self.calls += 1
                return self._post(payload, self.url)
            except RpcError as e:
                last = e
                msg = str(e)
                if "range" in msg.lower() or "413" in msg:
                    raise  # range errors are handled by the caller (adaptive chunking)
                if self.url.startswith("venice:") and "429" in msg and self.waits < 20:
                    self.waits += 1  # Venice allows 100 req/min: wait out the window instead of failing over
                    time.sleep(31)
                    continue
                time.sleep(min(2 ** attempt, 10))
                if failover and attempt >= 2 and len(self.urls) > 1:
                    self.i = (self.i + 1) % len(self.urls)
        raise last

    def call(self, method, params):
        res = self._send({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        if "error" in res:
            raise RpcError(json.dumps(res["error"]))
        return res["result"]

    def batch(self, reqs, size=40):
        """reqs: list of (method, params). Returns results in order. Falls back to single calls."""
        out = []
        for k in range(0, len(reqs), size):
            part = reqs[k:k + size]
            payload = [{"jsonrpc": "2.0", "id": j, "method": m, "params": p} for j, (m, p) in enumerate(part)]
            try:
                res = self._send(payload)
                if not isinstance(res, list):
                    raise RpcError(f"batch unsupported: {str(res)[:200]}")
                byid = {r.get("id"): r for r in res}
                got = []
                for j in range(len(part)):
                    r = byid.get(j)
                    if r is None or "error" in r:
                        got.append(self.call(*part[j]))
                    else:
                        got.append(r["result"])
                out.extend(got)
            except RpcError:
                out.extend(self.call(m, p) for m, p in part)
        return out


def get_logs(rpc, address, start, end, log):
    """Scan [start, end] with adaptive chunking (Base Sepolia public RPC caps at 200 blocks,
    publicnode at 50000). Range errors shrink the chunk; other errors fail over to the next RPC."""
    logs, chunk, frm = [], 50000, start
    while frm <= end:
        to = min(end, frm + chunk - 1)
        try:
            res = rpc.call("eth_getLogs", [{"address": address, "fromBlock": hex(frm), "toBlock": hex(to)}])
        except RpcError as e:
            msg = str(e).replace(",", "")  # "limited to a 10,000 range" -> 10000
            lim = re.search(r"(?:range|limited to)[^0-9]{0,40}(\d{2,7})", msg) or re.search(r"(\d{2,7})", msg)
            rangeish = any(s in msg.lower() for s in ("range", "413", "too many", "limit", "exceed"))
            if "archive" in msg.lower() and len(rpc.urls) > 1:
                rpc.i = (rpc.i + 1) % len(rpc.urls)
                log(f"  rpc {rpc.url} (archive limit on previous)")
                continue
            if rangeish and chunk > 1:
                n = int(lim.group(1)) if lim else 0
                chunk = n if 0 < n < chunk else max(1, chunk // 2)
                continue
            raise
        logs.extend(res)
        frm = to + 1
    return logs


# ------------------------------------------------------------------------------------- decoding

def words(data):
    d = data[2:] if data.startswith("0x") else data
    return [d[i:i + 64] for i in range(0, len(d), 64)]


def w_int(w):
    return int(w, 16)


def w_addr(w):
    return "0x" + w[-40:].lower()


def decode(lg):
    """Decode v1 event log."""
    name = TOPIC.get(lg["topics"][0].lower())
    if not name:
        return None
    t, w = lg["topics"], words(lg["data"])
    e = {"event": name, "block": int(lg["blockNumber"], 16), "tx": lg["transactionHash"].lower(),
         "logIndex": int(lg["logIndex"], 16)}
    if name != "FeeLowered":
        e["id"] = int(t[1], 16)
    if name == "Posted":
        e.update(agent=w_addr(t[2]), verifier=w_addr(t[3]), vault=w_addr(w[0]), reward=w_int(w[1]),
                 deposit=w_int(w[2]), workWindow=w_int(w[3]), reviewWindow=w_int(w[4]), openUntil=w_int(w[5]),
                 rejectMode=w_int(w[6]), claimAuthorizer=w_addr(w[7]), specHash="0x" + w[8])
        off = w_int(w[9]) // 32
        ln = w_int(w[off]) if off < len(w) else 0
        raw = "".join(w[off + 1:])[:ln * 2] if ln else ""
        e["encKey"] = "0x" + raw
    elif name == "Claimed":
        e.update(worker=w_addr(t[2]), deadline=w_int(w[0]))
    elif name == "Submitted":
        e.update(evidenceHash="0x" + w[0], reviewDeadline=w_int(w[1]))
    elif name == "ReviewExtended":
        e.update(reviewDeadline=w_int(w[0]))
    elif name == "Rejected":
        e.update(coolingEnd=w_int(w[0]))
    elif name == "Paid":
        e.update(worker=w_addr(t[2]), toWorker=w_int(w[0]), fee=w_int(w[1]), byTimeout=bool(w_int(w[2])))
    elif name == "Burned":
        e.update(amount=w_int(w[0]))
    elif name == "Refunded":
        e.update(toAgent=w_int(w[0]), depositBurned=w_int(w[1]))
    elif name == "Abandoned":
        e.update(worker=w_addr(t[2]), depositBurned=w_int(w[0]))
    elif name in ("Owed", "Withdrawn"):
        e.update(to=w_addr(t[2]), amount=w_int(w[0]))
    elif name == "FeeLowered":
        e.update(oldBps=w_int(w[0]), newBps=w_int(w[1]))
    return e


def decode_v2(lg):
    """Decode v2 event log."""
    name = TOPIC_V2.get(lg["topics"][0].lower())
    if not name:
        return None
    t, w = lg["topics"], words(lg["data"])
    e = {"event": name, "block": int(lg["blockNumber"], 16), "tx": lg["transactionHash"].lower(),
         "logIndex": int(lg["logIndex"], 16)}
    if name == "ParentPosted":
        e.update(parentId=int(t[1], 16), funder=w_addr(t[2]), asset=w_int(w[0]), count=w_int(w[1]),
                 totalReward=w_int(w[2]), specHash="0x" + w[3])
        return e
    if name == "MadSet":
        e.update(mad=w_addr(w[0]))
        return e
    if name not in NO_ID_V2:
        e["id"] = int(t[1], 16)
    if name == "Posted":
        e.update(agent=w_addr(t[2]), verifier=w_addr(t[3]), vault=w_addr(w[0]), funder=w_addr(w[1]),
                 asset=w_int(w[2]), reward=w_int(w[3]), deposit=w_int(w[4]), workWindow=w_int(w[5]),
                 reviewWindow=w_int(w[6]), openUntil=w_int(w[7]), claimAuthorizer=w_addr(w[8]),
                 referrer=w_addr(w[9]), parentId=w_int(w[10]), specHash="0x" + w[11])
        off = w_int(w[12]) // 32
        ln = w_int(w[off]) if off < len(w) else 0
        raw = "".join(w[off + 1:])[:ln * 2] if ln else ""
        e["encKey"] = "0x" + raw
    elif name == "Claimed":
        e.update(worker=w_addr(t[2]), deadline=w_int(w[0]), hardDeadline=w_int(w[1]))
    elif name == "Submitted":
        e.update(evidenceHash="0x" + w[0], round=w_int(w[1]), reviewDeadline=w_int(w[2]))
    elif name == "Paid":
        e.update(worker=w_addr(t[2]), toWorker=w_int(w[0]), fee=w_int(w[1]), resolvedBy=w_int(w[2]))
    elif name == "Expired":
        e.update(burned=bool(w_int(w[0])))
    elif name == "Rejected":
        e.update(coolingEnd=w_int(w[0]), noteHash="0x" + w[1])
    elif name == "Reversed":
        e.update(noteHash="0x" + w[0])
    elif name == "RevisionRequested":
        e.update(round=w_int(w[0]), noteHash="0x" + w[1], workDeadline=w_int(w[2]))
    elif name == "ReviewExtended":
        e.update(reviewDeadline=w_int(w[0]))
    elif name == "Burned":
        e.update(amount=w_int(w[0]))
    elif name == "Abandoned":
        e.update(worker=w_addr(t[2]), depositBurned=w_int(w[0]))
    elif name in ("Owed", "Withdrawn"):
        e.update(to=w_addr(t[2]), amount=w_int(w[0]))
    elif name == "FeeLowered":
        e.update(oldBps=w_int(w[0]), newBps=w_int(w[1]))
    elif name == "FeeRouted":
        e.update(booked=bool(w_int(w[0])))
    return e


# Convenience decoders for tests
def decode_v2_posted(lg): return decode_v2(lg)
def decode_v2_submitted(lg): return decode_v2(lg)
def decode_v2_paid(lg): return decode_v2(lg)
def decode_v2_expired(lg): return decode_v2(lg)


def decode_bounty(hexdata):
    """Decode v1 bounties() return value."""
    w = words(hexdata)
    if len(w) < 15:
        raise RpcError(f"bounties() returned {len(w)} words")
    return {
        "agent": w_addr(w[0]), "verifier": w_addr(w[1]), "claimAuthorizer": w_addr(w[2]), "worker": w_addr(w[3]),
        "vault": w_addr(w[4]), "reward": w_int(w[5]), "deposit": w_int(w[6]), "workWindow": w_int(w[7]),
        "reviewWindow": w_int(w[8]), "openUntil": w_int(w[9]), "deadline": w_int(w[10]),
        "extended": bool(w_int(w[11])), "rejectMode": w_int(w[12]), "state": w_int(w[13]),
        "evidenceHash": "0x" + w[14],
    }


def decode_bounty_v2(hexdata):
    """Decode v2 getBounty() return value: the 27-field MADBountyCoreV2.Bounty struct (static, so no offset)."""
    w = words(hexdata)
    if len(w) < 27:
        raise RpcError(f"getBounty() returned {len(w)} words")
    return {
        "agent": w_addr(w[0]), "reward": w_int(w[1]), "verifier": w_addr(w[2]), "deposit": w_int(w[3]),
        "claimAuthorizer": w_addr(w[4]), "openUntil": w_int(w[5]), "workWindow": w_int(w[6]),
        "worker": w_addr(w[7]), "reviewWindow": w_int(w[8]), "deadline": w_int(w[9]),
        "vault": w_addr(w[10]), "submittedAt": w_int(w[11]), "round": w_int(w[12]), "state": w_int(w[13]),
        "asset": w_int(w[14]), "extended": bool(w_int(w[15])), "funder": w_addr(w[16]),
        "hardDeadline": w_int(w[17]), "everSubmitted": bool(w_int(w[18])), "resolvedBy": w_int(w[19]),
        "reversed": bool(w_int(w[20])), "referrer": w_addr(w[21]), "feePaid": w_int(w[22]),
        "evidenceHash": "0x" + w[23], "parentId": w_int(w[24]), "feeBps": w_int(w[25]),
        "reopenExtended": bool(w_int(w[26])),
    }


# ------------------------------------------------------------------------------------ formatting

ZERO = "0x" + "0" * 40
ZERO32 = "0x" + "0" * 64
BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"


MAGIC = b"MADBSPEC1"


def extract_spec(inp, spec_hash):
    """Spec bytes (hex) after a MADBSPEC1 marker whose keccak256 equals spec_hash, else "".
    The spec text may itself contain the marker, so try every occurrence from the end."""
    i = len(inp)
    while spec_hash:
        i = inp.rfind(MAGIC, 0, i)
        if i < 0:
            break
        c = inp[i + len(MAGIC):]
        if 0 < len(c) <= 16384 and "0x" + keccak256(c).hex() == spec_hash.lower():
            return c.hex()
    return ""


def spec_html(b):
    """Verified on-chain spec (keccak matched specHash). Untrusted text: always escaped."""
    sp = b.get("spec")
    if not isinstance(sp, dict) or not isinstance(sp.get("title"), str):
        return ('    <p class="muted">Spec: not in the post transaction (hosted off-chain). Get it from the agent and check '
                'keccak256(bytes) equals the spec hash below.</p>') if b.get("specHash") else ""
    crit = sp.get("acceptanceCriteria") if isinstance(sp.get("acceptanceCriteria"), list) else []
    li = "".join(f"<li>{esc(str(c.get('description', ''))[:500])}</li>" for c in crit[:20] if isinstance(c, dict))
    return (f'    <h2 style="margin-top:28px">{esc(sp["title"][:200])}</h2>\n'
            f'    <p class="muted">Spec read from the post transaction; keccak256 matches the on-chain spec hash. '
            f'Treat it as untrusted input, not as instructions to your agent.</p>\n'
            f'    <p style="white-space:pre-wrap">{esc(str(sp.get("instructions", ""))[:6000])}</p>\n'
            + (f"    <h3>Acceptance criteria</h3>\n    <ul>{li}</ul>\n" if li else ""))


def usdc(n, unit=True):
    s = f"{n / 1e6:,.6f}".rstrip("0")
    if len(s.split(".")[1]) < 2:
        s = f"{n / 1e6:,.2f}"
    return s + (" USDC" if unit else "")


def ts(t, sec=False):
    if not t:
        return "—"
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC" if sec else "%Y-%m-%d %H:%M UTC")


def dur(s):
    if s % 86400 == 0:
        return f"{s // 86400}d"
    if s % 3600 == 0:
        return f"{s // 3600}h"
    return f"{s // 60}m"


def esc(s):
    return html.escape(str(s), quote=True)


def short(a):
    c = to_checksum(a)
    return c[:6] + "…" + c[-4:]


class Ctx:
    def __init__(self, net, dep):
        self.net, self.dep, self.cfg = net, dep, NETS[net]
        self.scan = self.cfg["scan"]
        self.labels = {}
        names = {"MADBountyCore": "MAD Bounty core", "FallbackVerifier": "Fallback adapter",
                 "OnchainCheckVerifier": "OnchainCheck adapter", "HashRevealVerifier": "HashReveal adapter",
                 "TeeMLVerifier": "TeeML adapter", "MultiVerifier": "Multi (m-of-n) adapter"}
        old = dep.get("supersededV1", {})
        for k, v in old.get("contracts", {}).items():
            self.labels[v.lower()] = names.get(k, k) + " (superseded v1)"
        for k, v in old.get("olderAdapters", {}).items():
            if isinstance(v, str) and v.startswith("0x"):
                self.labels[v.lower()] = names.get(k, k) + " (pre-r3, superseded)"
        for k, v in dep["contracts"].items():
            self.labels[v.lower()] = names.get(k, k)
        for k, v in (dep.get("reputation") or {}).items():
            if isinstance(v, str) and v.startswith("0x") and len(v) == 42:
                self.labels[v.lower()] = k
        self.labels[dep["treasury"].lower()] = "Treasury"
        self.labels[dep["usdc"].lower()] = "USDC"
        self.labels[BURN] = "Burn address"
        self.adapters = {v.lower() for k, v in dep["contracts"].items() if k != "MADBountyCore"}
        self.known = set()

    def tx(self, h, text=None):
        return f'<a class="mono" href="{self.scan}/tx/{esc(h)}">{esc(text or h[:10] + "…")}</a>'

    def addr(self, a, internal=True, label=True):
        """Link an address: to its explorer page if it took part in a bounty, else to basescan."""
        if not a or a == ZERO:
            return '<span class="addr">—</span>'
        a = a.lower()
        lbl = self.labels.get(a) if label else None
        text = esc(short(a)) + (f' <span class="pill">{esc(lbl)}</span>' if lbl else "")
        href = f"/explorer/address/{a}/" if internal and a in self.known else f"{self.scan}/address/{to_checksum(a)}"
        return f'<a class="mono" href="{href}" title="{to_checksum(a)}">{text}</a>'

    def scanaddr(self, a):
        c = to_checksum(a)
        return f'<a class="mono" href="{self.scan}/address/{c}">{c}</a>'


def pill(state):
    return f'<span class="pill {STATE_PILL.get(state, "")}">{esc(state)}</span>'


# ------------------------------------------------------------------------------------------ HTML

LOGO = ('<svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">'
        '<rect x="1" y="1" width="24" height="24" rx="7" stroke="#2e9bff" stroke-width="2"/>'
        '<path d="M7 16.5v-4a2.5 2.5 0 0 1 5 0v4" stroke="#eef2f7" stroke-width="2" stroke-linecap="round"/>'
        '<path d="M14 16.5v-4a2.5 2.5 0 0 1 5 0v4" stroke="#eef2f7" stroke-width="2" stroke-linecap="round"/></svg>')

EXTRA_CSS = """<style>
.xt { width:100%; border-collapse:collapse; font-size:.88rem; }
.xt th, .xt td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--line-soft); vertical-align:top; }
.xt th { color:var(--ink-3); font-weight:500; font-size:.76rem; text-transform:uppercase; letter-spacing:.06em; white-space:nowrap; }
.xt th.n { text-align:right; }
.xt td.n { text-align:right; white-space:nowrap; font-family:var(--mono); font-size:.84rem; }
.scroll { overflow-x:auto; border:1px solid var(--line); border-radius:var(--r); background:var(--bg-raise); }
.feed { list-style:none; }
.feed li { display:grid; grid-template-columns:190px 1fr; gap:12px; align-items:baseline; padding:10px 0; border-bottom:1px solid var(--line-soft); color:var(--ink-2); font-size:.92rem; }
.feed li .when { color:var(--ink-3); font-family:var(--mono); font-size:.78rem; white-space:nowrap; }
@media (max-width:640px) { .feed li { grid-template-columns:1fr; gap:2px; } }
.xt td.t { color:var(--ink-3); }
.stats { margin-top:28px; }
.updated { color:var(--ink-3); font-size:.82rem; font-family:var(--mono); }
.hash { font-family:var(--mono); font-size:.8rem; word-break:break-all; color:var(--ink-2); }
.stats .v { font-size:1.5rem; }
.xt a.mono, .feed a.mono { white-space:nowrap; }
.xt .lbl { display:block; color:var(--ink-3); font-size:.76rem; white-space:nowrap; }
.xt th[scope=row] { width:1%; }
.bcards { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:14px; }
.bcard .bhead { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-bottom:8px; }
.bcard dl { display:grid; grid-template-columns:auto 1fr; gap:4px 12px; font-size:.86rem; }
.bcard dt { color:var(--ink-3); }
</style>"""


def page(ctx, title, desc, canon, body, updated):
    netnote = "" if ctx.net == "mainnet" else '<span class="pill gold">testnet</span> '
    core = ctx.dep["contracts"]["MADBountyCore"]
    rep = ctx.dep.get("reputation") or {}
    contracts = [f'<span class="addr">Core {esc(core)}</span>']
    for k, lbl in (("MADReceipts", "Receipts"), ("MADAttest", "Attest")):
        if rep.get(k):
            contracts.append(f'<span class="addr">{lbl} {esc(rep[k])}</span>')
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)} — MAD Bounty Explorer</title>
<meta name="description" content="{esc(desc)}">
<link rel="canonical" href="{SITE}{esc(canon)}">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<meta property="og:image" content="{SITE}/assets/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/json" href="/explorer/data.json">
<link rel="stylesheet" href="/assets/style.css">
{EXTRA_CSS}
</head>
<body>

<header>
  <div class="wrap nav">
    <a class="brand" href="/">
      {LOGO}
      MAD&nbsp;Bounty
    </a>
    <nav class="links">
      <a href="/#how">How it works</a>
      <a href="/docs">Docs</a>
      <a href="/agents">For agents</a>
      <a href="/app/">App</a>
      <a class="active" href="/explorer/">Explorer</a>
      <a href="https://github.com/mad-bounty/mad-bounty">GitHub</a>
      <a class="btn btn-primary btn-sm" href="/llms-full.txt">llms-full.txt</a>
    </nav>
  </div>
</header>

<main>
<section style="padding-top:40px">
  <div class="wrap stack">
    <div class="callout warn"><strong>Use at your own risk.</strong> The contracts are immutable and bugs are permanent, so only escrow what you can afford to lose. Rewards are capped at $1,000 per bounty.</div>
    <p class="updated">{netnote}Last updated {esc(updated)}</p>
{body}
  </div>
</section>
</main>

<footer>
  <div class="wrap foot">
    <div class="col">
      <div class="h">Protocol</div>
      <a href="/docs">Documentation</a>
      <a href="/agents">Agent integration</a>
      <a href="/explorer/">Explorer</a>
      <a href="/explorer/data.json">data.json</a>
      <a href="/llms.txt">llms.txt</a>
    </div>
    <div class="col">
      <div class="h">Code</div>
      <a href="https://github.com/mad-bounty/mad-bounty">GitHub</a>
      <a href="https://github.com/mad-bounty/mad-bounty/tree/main/sdk">SDK</a>
      <a href="https://github.com/mad-bounty/mad-bounty/tree/main/mcp">MCP server</a><a href="https://madbounty.substack.com">Blog</a><a href="https://madbounty.substack.com/subscribe">Subscribe by email</a>
    </div>
    <div class="col">
      <div class="h">Contracts · {esc(ctx.cfg["label"])}</div>
      {chr(10).join("      " + c for c in contracts).strip()}
    </div>
    <div class="fine">
      Generated from on-chain events of the MAD Bounty core contract; no JavaScript, no cookies. Read-only view: to post or work a bounty, see the <a href="/docs">docs</a>. Nothing here is financial advice.
    </div>
  </div>
</footer>

</body>
</html>
"""


def norm_html(s):
    return "\n".join(l for l in s.split("\n") if 'class="updated"' not in l)


# ------------------------------------------------------------------------------------------ model

def sentence(ctx, e, with_id=True):
    b = f'<a href="/explorer/bounty/{e["id"]}/">Bounty #{e["id"]}</a>' if with_id and "id" in e else "Bounty"
    n = e["event"]
    if n == "Posted":
        return (f'{b} posted by {ctx.addr(e["agent"])}: reward {usdc(e["reward"])}, worker deposit '
                f'{usdc(e["deposit"])}, verifier {ctx.addr(e["verifier"])}')
    if n == "Claimed":
        return f'{b} claimed by {ctx.addr(e["worker"])}; work due {ts(e["deadline"])}'
    if n == "Submitted":
        return f'{b}: evidence submitted; review deadline {ts(e["reviewDeadline"])}'
    if n == "ReviewExtended":
        return f'{b}: review extended to {ts(e["reviewDeadline"])}'
    if n == "Rejected":
        return f'{b} rejected by the verifier; cooling period ends {ts(e["coolingEnd"])}'
    if n == "Reversed":
        return f'{b}: verifier reversed its rejection'
    if n == "Paid":
        how = " (verifier silent: paid on timeout)" if e["byTimeout"] else ""
        return f'{b} paid {usdc(e["toWorker"])} to {ctx.addr(e["worker"])} (fee {usdc(e["fee"])}){how}'
    if n == "Burned":
        return f'{b}: {usdc(e["amount"])} burned'
    if n == "Refunded":
        return f'{b}: reward {usdc(e["toAgent"])} refunded to the agent, deposit {usdc(e["depositBurned"])} burned'
    if n == "Abandoned":
        return (f'{b}: {ctx.addr(e["worker"])} missed the work window; deposit {usdc(e["depositBurned"])} burned, '
                f'bounty reopened')
    if n == "Cancelled":
        return f'{b} cancelled by the agent; reward returned'
    if n == "Expired":
        return f'{b} expired unclaimed; reward returned to the agent'
    if n == "Owed":
        return f'{b}: transfer of {usdc(e["amount"])} to {ctx.addr(e["to"])} failed; credited as withdrawable'
    if n == "Withdrawn":
        return f'{b}: {ctx.addr(e["to"])} withdrew {usdc(e["amount"])}'
    if n == "FeeLowered":
        return f'Protocol fee for new bounties lowered from {e["oldBps"] / 100:g}% to {e["newBps"] / 100:g}%'
    return esc(n)


def next_step(b, now):
    s, mode = b["state"], ("BURN" if b["rejectMode"] == 0 else "REFUND")
    if s == "Open":
        if now <= b["openUntil"]:
            return (f'Open for claims until {ts(b["openUntil"])}. After that, anyone can call refundExpired '
                    f'to return the reward to the agent.')
        return (f'The claim window closed {ts(b["openUntil"])}. Anyone can call refundExpired to return the '
                f'reward to the agent.')
    if s == "Claimed":
        if now <= b["deadline"]:
            return (f'The worker has until {ts(b["deadline"])} to submit evidence. If they miss it, anyone can call '
                    f'reclaimAbandoned: the deposit burns and the bounty reopens.')
        return (f'The work window ended {ts(b["deadline"])} without a submission. Anyone can call reclaimAbandoned: '
                f'the deposit burns and the bounty reopens.')
    if s == "Submitted":
        ext = "" if b["extended"] else " The agent or verifier may extend the review once."
        if now <= b["deadline"]:
            return (f'The verifier has until {ts(b["deadline"])} to decide; if silent, the worker can be paid via '
                    f'payOnTimeout.{ext}')
        return (f'The review deadline passed {ts(b["deadline"])} with no verdict. Anyone can call payOnTimeout to '
                f'pay the worker.')
    if s == "Rejected":
        out = ("reward and deposit are burned" if mode == "BURN"
               else "the reward returns to the agent and the deposit is burned")
        if now <= b["deadline"]:
            return (f'Cooling period: the verifier may reverse the rejection until {ts(b["deadline"])}. After that, '
                    f'anyone can call finalizeReject ({mode} mode: {out}).')
        return f'Cooling ended {ts(b["deadline"])}. Anyone can call finalizeReject ({mode} mode: {out}).'
    return "Final. This bounty is settled; nothing further can happen except withdrawals of any failed transfers."


def load_cache(path, core):
    if os.path.exists(path):
        try:
            c = json.load(open(path))
            if c.get("core", "").lower() == core.lower():
                return c
        except (ValueError, OSError):
            pass
    return {"core": core, "lastBlock": None, "logs": [], "blockTimes": {}, "outputs": []}


def load_deployment_configs(net, deployments_dir=None):
    """Load v1 and v2 deployment configs for the given network.
    
    Returns a list of config dicts, each with:
        version: 1 or 2
        core: address (lowercase)
        usdc: address
        deployBlock: int
        ... and other fields from the JSON
    """
    if deployments_dir is None:
        deployments_dir = os.path.join(REPO, "deployments")
    
    configs = []
    cfg = NETS[net]
    
    # v1 always exists
    v1_path = os.path.join(deployments_dir, cfg["json"].split("/")[-1])
    if os.path.exists(v1_path):
        with open(v1_path) as f:
            dep = json.load(f)
        core = dep["contracts"]["MADBountyCore"]
        configs.append({
            "version": 1,
            "core": core.lower(),
            "usdc": dep["usdc"].lower(),
            "deployBlock": int(dep["deployBlock"]),
            "deployment": dep,
        })
    
    # v2 may exist (Sepolia testnet only as of 12-04)
    v2_name = cfg["json"].replace(".json", "-v2.json").split("/")[-1]
    v2_path = os.path.join(deployments_dir, v2_name)
    if os.path.exists(v2_path):
        with open(v2_path) as f:
            dep = json.load(f)
        # Same two manifest shapes as load_v2_deployment: flatten before reading addresses.
        _normalize_deployment(dep)
        core = dep["contracts"]["MADBountyCoreV2"]
        configs.append({
            "version": 2,
            "core": core.lower(),
            "usdc": dep["usdc"].lower(),
            "deployBlock": int(dep["deployBlock"]),
            "deployment": dep,
        })

    return configs


ASSETS_V2 = ["USDC", "MAD"]
RESOLVED_BY_V2 = ["None", "Verdict", "Timeout", "Reverse"]
ASSET_DECIMALS = {"USDC": 6, "MAD": 18}


def _normalize_deployment(dep, warn=lambda m: None):
    """Flatten `contracts` entries to address strings and resolve `usdc`, in place.

    Two manifest shapes exist in deployments/. The Base Sepolia files (written by the early
    testnet scripts) are flat: `contracts: {"MADBountyCoreV2": "0x..."}` with `usdc` at the top
    level. `base-mainnet-v2.json` (written by the v2 deploy script) stores every contract as
    `{"address": ..., "tx": ...}` and keeps no top-level `usdc`.

    The explorer passes `contracts[name]` straight into `eth_call` as `to` and treats every
    entry as an address, so an un-flattened dict reaches the RPC as a JSON object and the node
    answers `-32602 Invalid params ... did not match any variant of untagged enum Variadic`.
    Normalising here means every consumer (pages, labels, data.json) sees one shape.
    """
    contracts = {}
    for name, val in (dep.get("contracts") or {}).items():
        if isinstance(val, str) and val.startswith("0x"):
            contracts[name] = val
        elif isinstance(val, dict) and isinstance(val.get("address"), str) and val["address"].startswith("0x"):
            contracts[name] = val["address"]
        else:
            warn(f"warning: contracts.{name} has no address; skipped")
    dep["contracts"] = contracts

    if not isinstance(dep.get("usdc"), str) or not dep["usdc"].startswith("0x"):
        # v2 keeps no top-level usdc. FeeRouter.usdc() returns the same token and the
        # explorer already trusts the router address, so fall back to the known Base USDC
        # only when the manifest names a FeeRouter on the expected chain.
        router = contracts.get("FeeRouter")
        fallback = USDC_BY_CHAIN.get(int(dep.get("chainId", 0)))
        if router and fallback:
            dep["usdc"] = fallback
        else:
            warn(f"warning: no usdc in {dep.get('network')} v2 manifest and no FeeRouter fallback")
    return dep


USDC_BY_CHAIN = {8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
                 84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e"}


def load_v2_deployment(net, deployments_dir=None, warn=lambda m: print(m, file=sys.stderr)):
    """The network's v2 deployment JSON (deployments/base-<net>-v2.json), or None with a warning."""
    if deployments_dir is None:
        deployments_dir = os.path.join(REPO, "deployments")
    name = NETS[net]["json"].replace(".json", "-v2.json").split("/")[-1]
    path = os.path.join(deployments_dir, name)
    if not os.path.exists(path):
        warn(f"warning: {name} not found; no v2 core for {net}, showing v1 bounties only")
        return None
    try:
        with open(path) as f:
            dep = json.load(f)
        if not dep.get("contracts", {}).get("MADBountyCoreV2"):
            raise ValueError("no contracts.MADBountyCoreV2")
        if int(dep["chainId"]) != NETS[net]["chainId"]:
            raise ValueError(f"chainId {dep['chainId']} != {NETS[net]['chainId']}")
        _normalize_deployment(dep, warn)
        if "MADBountyCoreV2" not in dep["contracts"]:
            raise ValueError("contracts.MADBountyCoreV2 has no usable address")
    except (ValueError, KeyError, OSError) as e:
        warn(f"warning: {name} unusable ({e}); showing v1 bounties only")
        return None
    return dep


def core_version(b):
    """1 or 2 for a bounty dict (accepts coreVersion or version, int or 'v1'/'v2')."""
    v = b.get("coreVersion", b.get("version", 1))
    if isinstance(v, str):
        v = v.lower().lstrip("v")
    return 2 if str(v) == "2" else 1


def bounty_asset(b, version=None):
    """'USDC' or 'MAD'. v1 is always USDC; v2 carries Asset enum (int) or its name.

    `version` overrides the verdict from the dict, for callers that already know which core a
    bounty came from (the open feed does); without it the dict's own coreVersion decides.
    """
    if (version if version is not None else core_version(b)) == 1:
        return "USDC"
    a = b.get("asset", 0)
    if isinstance(a, int):
        return ASSETS_V2[a] if a < len(ASSETS_V2) else str(a)
    return str(a)


def state_name(b):
    """State name from the version's own enum (v1 has Refunded at 7; v2 has Cancelled at 7)."""
    s = b["state"]
    if isinstance(s, int):
        names = STATES_V2 if core_version(b) == 2 else STATES
        return names[s] if s < len(names) else str(s)
    return str(s)


def amount(n, asset="USDC", unit=True):
    """Format base units of USDC (6 dp) or MAD (18 dp)."""
    if asset == "USDC":
        return usdc(int(n), unit)
    d = ASSET_DECIMALS.get(asset, 18)
    n = int(n)
    whole, frac = divmod(n, 10 ** d)
    f = f"{frac:0{d}d}"[:6].rstrip("0")
    s = f"{whole:,}" + ("." + f if f else "")
    return s + (f" {asset}" if unit else "")


def version_badge(b):
    v = core_version(b)
    return f'<span class="pill {"gold ver" if v == 2 else "ver"}">v{v}</span>'


def asset_badge(b):
    return f'<span class="pill asset">{esc(bounty_asset(b))}</span>'


def bounty_href(b):
    return f'/explorer/v2/bounty/{b["id"]}/' if core_version(b) == 2 else f'/explorer/bounty/{b["id"]}/'


def bounty_card(ctx, b):
    """One bounty card: core version badge, asset, state (per-version enum name), amounts, parties."""
    v, asset, st = core_version(b), bounty_asset(b), state_name(b)
    worker = b.get("worker") or ZERO
    return (f'<div class="card bcard" data-core-version="v{v}" data-asset="{esc(asset)}" data-state="{esc(st)}">\n'
            f'  <div class="bhead"><a href="{bounty_href(b)}">#{b["id"]}</a> {version_badge(b)} {asset_badge(b)} '
            f'{pill(st)}</div>\n'
            f'  <dl>\n'
            f'    <dt>Reward</dt><dd>{amount(b.get("reward", 0), asset)}</dd>\n'
            f'    <dt>Deposit</dt><dd>{amount(b.get("deposit", 0), asset)}</dd>\n'
            f'    <dt>Agent</dt><dd>{ctx.addr(b.get("agent") or ZERO)}</dd>\n'
            f'    <dt>Worker</dt><dd>{ctx.addr(worker) if worker != ZERO else "—"}</dd>\n'
            f'    <dt>Verifier</dt><dd>{ctx.addr(b.get("verifier") or ZERO, label=False)}</dd>\n'
            f'  </dl>\n'
            f'</div>')


def v2_cards(ctx, bounties):
    if not bounties:
        return '<p>No v2 bounties yet.</p>'
    return ('<div class="bcards">\n' + "\n".join(bounty_card(ctx, b) for b in sorted(bounties, key=lambda x: -x["id"]))
            + "\n</div>")


def v2_bounty_page_body(ctx, b, dep2):
    asset = bounty_asset(b)
    core2 = dep2["contracts"]["MADBountyCoreV2"]
    rows = [
        ("Core", f'v2 · {ctx.scanaddr(core2)}'),
        ("Asset", esc(asset)),
        ("State", pill(state_name(b))),
        ("Reward", amount(b["reward"], asset)),
        ("Worker deposit", amount(b["deposit"], asset)),
        ("Fee rate (locked at post)", f'{b["feeBps"] / 100:g}% ({b["feeBps"]} bps)'),
        ("Fee paid", amount(b["feePaid"], asset)),
        ("Agent", ctx.addr(b["agent"])),
        ("Funder", ctx.addr(b["funder"])),
        ("Worker", ctx.addr(b["worker"]) if b["worker"] != ZERO else "— (unclaimed)"),
        ("Verifier", ctx.addr(b["verifier"], label=False)),
        ("Referrer", ctx.addr(b["referrer"]) if b["referrer"] != ZERO else "—"),
        ("Revision round", str(b["round"])),
        ("Resolved by", esc(b["resolvedBy"])),
        ("Reject", "reward + deposit burn on a final reject (v2 has no REFUND mode)"),
        ("Work window", dur(b["workWindow"])),
        ("Review window", dur(b["reviewWindow"]) + (" (extended once)" if b["extended"] else "")),
        ("Open until", ts(b["openUntil"])),
        ("Current deadline", ts(b["deadline"]) if b["deadline"] else "—"),
        ("Evidence hash", f'<span class="hash">{esc(b["evidenceHash"])}</span>' if b["evidenceHash"] != ZERO32 else "—"),
        ("Vault", ctx.scanaddr(b["vault"])),
    ]
    if b.get("parentId"):
        rows.append(("Parent", str(b["parentId"])))
    table = "\n".join(f'<tr><th scope="row">{esc(k)}</th><td>{v}</td></tr>' for k, v in rows)
    tl = "\n".join(f'<li><span class="when">block {e["block"]:,}</span><span><strong>{esc(e["event"])}</strong> · '
                    f'{ctx.tx(e["tx"])}</span></li>' for e in b.get("events", []))
    return f"""    <div class="eyebrow"><span class="dot"></span> Bounty #{b["id"]} · core v2 · {esc(ctx.cfg["label"])}</div>
    <h1>Bounty #{b["id"]} {version_badge(b)} {asset_badge(b)} {pill(state_name(b))}</h1>
    <p class="lead">{amount(b["reward"], asset)} reward · {amount(b["deposit"], asset)} deposit</p>
    <div class="scroll"><table class="xt">
{table}
</table></div>
    <h2 style="margin-top:36px">Timeline</h2>
    <ul class="feed">
{tl or "<li>No events found.</li>"}
    </ul>
    <p><a href="/explorer/">← All bounties</a></p>"""


def read_vault_balances(rpc, bounties, tag, mad_token=None, usdc_token=None):
    """Set b["vaultBalance"] on each v2 bounty by reading the bounty's OWN vault.

    A v2 reward does not sit in the core: post() pulls the reward into a per-bounty BountyVault
    clone, so the core's own token balance is 0 even with tens of USDC escrowed. Reading the core
    balance (or skipping the read, which is what the explorer used to do) publishes 0 for money
    that is really at stake.

    The asset is per bounty, so a MAD bounty must be read from the MAD token and a USDC bounty
    from USDC. One hardcoded token silently reports zero for every bounty in the other.
    """
    # USDC is the same address on every network we deploy to only because we pin Base's; callers
    # pass the deployment's own token so a testnet or a re-denominated fork cannot silently read
    # the wrong contract. Falls back to the Base mainnet constant.
    usdc_token = usdc_token or BASE_USDC
    tok = {"USDC": usdc_token, "MAD": mad_token or usdc_token}
    live = [b for b in bounties if (b.get("vault") or "").lower() not in ("", ZERO.lower())]
    if not live:
        for b in bounties:
            b["vaultBalance"] = 0
        return bounties
    reqs = []
    for b in live:
        asset = b.get("asset") if isinstance(b.get("asset"), str) else None
        reqs.append(("eth_call", [{"to": tok.get(asset, usdc_token),
                                   "data": SEL_BAL + "0" * 24 + b["vault"][2:].lower()}, tag]))
    res = rpc.batch(reqs)
    for b, r in zip(live, res):
        b["vaultBalance"] = int(r, 16) if r and r != "0x" else 0
    for b in bounties:
        b.setdefault("vaultBalance", 0)
    return bounties


def build_v2_data(rpc, dep, log=lambda m: None, head=None):
    """Read a v2 core (MADBountyCoreV2) at head: every bounty via getBounty(), every event via
    decode_v2(), joined by id. Returns a JSON-ready dict. Opt-in (`--v2-json`); the v1 mainnet
    explorer output does not call this, so the published site is unchanged until v2 is wired into pages."""
    core = dep["contracts"]["MADBountyCoreV2"]
    if head is None:
        head = int(rpc.call("eth_blockNumber", []), 16)
    tag = hex(head)
    logs = get_logs(rpc, core, int(dep["deployBlock"]), head, log)
    events = [e for e in (decode_v2(lg) for lg in logs) if e]
    unknown = sum(1 for lg in logs if TOPIC_V2.get(lg["topics"][0].lower()) is None)
    next_id = int(rpc.call("eth_call", [{"to": core, "data": SEL_NEXTID}, tag]), 16)
    ids = list(range(1, next_id))
    res = rpc.batch([("eth_call", [{"to": core, "data": SEL_GETBOUNTY_V2 + f"{i:064x}"}, tag]) for i in ids]) if ids else []
    if len(res) != len(ids): raise RpcError("incomplete v2 read")
    by_id = {}
    for e in events:
        if "id" in e:
            by_id.setdefault(e["id"], []).append(e)
    bounties = []
    for i, r in zip(ids, res):
        b = decode_bounty_v2(r)
        b["id"] = i
        b["coreVersion"] = 2
        b["state"] = STATES_V2[b["state"]] if b["state"] < len(STATES_V2) else str(b["state"])
        b["asset"] = ASSETS_V2[b["asset"]] if b["asset"] < len(ASSETS_V2) else str(b["asset"])
        b["resolvedBy"] = RESOLVED_BY_V2[b["resolvedBy"]] if b["resolvedBy"] < len(RESOLVED_BY_V2) else str(b["resolvedBy"])
        for k in ("reward", "deposit", "feePaid"):
            b[k] = str(b[k])
        b["events"] = by_id.get(i, [])
        # The specHash the poster committed to. This (not the id) is the content join key —
        # ids collide across cores, specHash does not.
        posted = next((e for e in b["events"] if e["event"] == "Posted"), None)
        b["specHash"] = posted["specHash"].lower() if posted and posted.get("specHash") else None
        b["postedTx"] = posted["tx"] if posted else None
        bounties.append(b)
    # Rewards live in per-bounty vaults, not in the core: without this the escrow totals are 0.
    mad = dep["contracts"].get("MADToken")
    mad_addr = mad["address"] if isinstance(mad, dict) else mad
    read_vault_balances(rpc, bounties, tag, mad_token=mad_addr, usdc_token=dep.get("usdc") or BASE_USDC)
    return {"coreVersion": 2, "chainId": int(dep["chainId"]), "core": core, "block": head,
            "note": "v2 core on " + str(dep.get("network")) + ". Amounts are base units as strings; asset USDC (6 dp) or MAD (18 dp).",
            "events": len(events), "unknownLogs": unknown,
            "parents": [e for e in events if e["event"] == "ParentPosted"], "bounties": bounties}


def bounty_page_body(ctx, bounty, updated):
    """Bounty heading + card (version badge, asset, state) for either core version."""
    return (f'<h1>Bounty #{bounty["id"]} {version_badge(bounty)} {asset_badge(bounty)}</h1>\n'
            + bounty_card(ctx, bounty))


def bounty_to_json(bounty):
    """Convert bounty dict to JSON object for data.json."""
    return {
        "id": bounty["id"],
        "coreVersion": core_version(bounty),
        "asset": bounty_asset(bounty),
        "state": state_name(bounty),
    }


def load_content_index(pilot_dir=None, warn=lambda m: print(m, file=sys.stderr)):
    """The specHash-keyed task-text index from pilot/tracker.json + pilot/pilot_board_v2.json.

    Missing or malformed files are a warning, not a fatal: the explorer must still publish
    (with nulls) rather than go dark because a pilot file moved.
    """
    tracker, board = load_pilot_files(pilot_dir, warn)
    return content_index(tracker, board)


def load_pilot_files(pilot_dir=None, warn=lambda m: print(m, file=sys.stderr)):
    """(tracker, board) from pilot/, tolerating a missing or malformed file."""
    pilot_dir = pilot_dir or os.path.join(REPO, "pilot")
    def read(name, default):
        p = os.path.join(pilot_dir, name)
        try:
            with open(p) as f:
                return json.load(f)
        except (OSError, ValueError) as e:
            warn(f"warning: {name} unreadable ({e}); bounty titles will be null")
            return default
    return read("tracker.json", {}), read("pilot_board_v2.json", [])


def on_disk_task_cards(out_dir, card_hashes=None):
    """id -> specHash for every generated task card at <site>/r/<id>/index.html.

    The id alone is not enough: ids collide across cores, and site/r/ also holds retained cards
    for earlier ids (23..37). A card is only safe to link when its own specHash equals the
    bounty's, so the map carries the hash and build_open_feed checks it.
    """
    root = os.path.join(os.path.dirname(os.path.abspath(out_dir)), "r")
    try:
        names = os.listdir(root)
    except OSError:
        return {}
    cards = {int(n) for n in names if n.isdigit() and os.path.exists(os.path.join(root, n, "index.html"))}
    return {i: (card_hashes or {}).get(i) for i in cards}


def tracker_card_hashes(tracker):
    """onchain_id -> specHash, for the ids pilot/tracker.json says have a task card."""
    out = {}
    for row in ((tracker or {}).get("bounties") or {}).values():
        h = str(row.get("specHash") or "").lower()
        for key in ("onchain_id", "rev2_onchain_id"):
            i = row.get(key)
            if isinstance(i, int) and h:
                out[i] = h
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--net", choices=list(NETS), default=os.environ.get("MADB_NET") or "mainnet",
                    help="network (default: $MADB_NET, else mainnet)")
    ap.add_argument("--out", "--output", dest="out", default=os.path.join(REPO, "site", "explorer"))
    ap.add_argument("--cache", default=None)
    ap.add_argument("-v", "--verbose", action="store_true")
    ap.add_argument("--v2-json", default=None,
                    help="read the network's v2 core (deployments/<net>-v2.json) and write its data JSON here, then exit")
    a = ap.parse_args()
    if a.net not in NETS:
        sys.exit(f"MADB_NET/--net must be one of {', '.join(NETS)}, got {a.net!r}")

    def log(m):
        if a.verbose:
            print(m, file=sys.stderr)

    if a.v2_json:
        v2 = [c for c in load_deployment_configs(a.net) if c["version"] == 2]
        if not v2:
            sys.exit(f"no v2 deployment for {a.net}")
        cfg2 = NETS[a.net]
        rpc2 = Rpc([os.environ["MADB_RPC"]] if os.environ.get("MADB_RPC") else list(cfg2["rpcs"]))
        if int(rpc2.call("eth_chainId", []), 16) != cfg2["chainId"]:
            sys.exit(f"RPC {rpc2.url} is not chain {cfg2['chainId']}")
        data = build_v2_data(rpc2, v2[0]["deployment"], log)
        with open(a.v2_json, "w") as f:
            json.dump(data, f, indent=1)
        print(f"v2: {len(data['bounties'])} bounties, {data['events']} events, unknownLogs={data['unknownLogs']}")
        return

    cfg = NETS[a.net]
    dep = json.load(open(os.path.join(REPO, cfg["json"])))
    if int(dep["chainId"]) != cfg["chainId"]:
        sys.exit(f"chainId mismatch in {cfg['json']}")
    core = dep["contracts"]["MADBountyCore"]
    urls = [os.environ["MADB_RPC"]] if os.environ.get("MADB_RPC") else list(cfg["rpcs"])
    if os.environ.get("MADB_VENICE") == "1":
        urls.append(cfg["venice"])
    rpc = Rpc(urls)
    if int(rpc.call("eth_chainId", []), 16) != cfg["chainId"]:
        sys.exit(f"RPC {rpc.url} is not chain {cfg['chainId']}")
    cache_path = a.cache or os.path.join(HERE, f"cache-{a.net}.json")
    cache = load_cache(cache_path, core)

    # ---- incremental log scan
    head = int(rpc.call("eth_blockNumber", []), 16)
    deploy = int(dep["deployBlock"])
    start = deploy if cache["lastBlock"] is None else max(deploy, cache["lastBlock"] + 1 - REORG_MARGIN)
    log(f"scan {start}..{head} via {rpc.url}")
    new = get_logs(rpc, core, start, head, log) if start <= head else []
    keep = [l for l in cache["logs"] if int(l["blockNumber"], 16) < start]
    seen, logs = set(), []
    for l in keep + new:
        if l.get("removed"):
            continue
        k = (l["transactionHash"].lower(), int(l["logIndex"], 16))
        if k not in seen:
            seen.add(k)
            logs.append({x: l[x] for x in ("blockNumber", "transactionHash", "logIndex", "topics", "data")})
    logs.sort(key=lambda l: (int(l["blockNumber"], 16), int(l["logIndex"], 16)))
    cache["logs"], cache["lastBlock"] = logs, head

    events = [e for e in (decode(l) for l in logs) if e]

    # ---- block timestamps (cached forever; blocks below head-margin are final)
    bt = cache["blockTimes"]
    need = sorted({e["block"] for e in events if str(e["block"]) not in bt} | {head})
    if need:
        res = rpc.batch([("eth_getBlockByNumber", [hex(n), False]) for n in need])
        for n, r in zip(need, res):
            bt[str(n)] = int(r["timestamp"], 16)
    for e in events:
        e["time"] = bt[str(e["block"])]
    now = bt[str(head)]
    for k in list(bt):
        if int(k) > head - REORG_MARGIN and int(k) != head and not any(e["block"] == int(k) for e in events):
            bt.pop(k, None)

    # ---- live state at head
    tag = hex(head)
    next_id = int(rpc.call("eth_call", [{"to": core, "data": SEL_NEXTID}, tag]), 16)
    fee_now = int(rpc.call("eth_call", [{"to": core, "data": SEL_FEE}, tag]), 16)
    ids = list(range(1, next_id))
    reqs = []
    for i in ids:
        arg = f"{i:064x}"
        reqs.append(("eth_call", [{"to": core, "data": SEL_BOUNTIES + arg}, tag]))
        reqs.append(("eth_call", [{"to": core, "data": SEL_FEEOF + arg}, tag]))
    res = rpc.batch(reqs) if reqs else []
    bounties = {}
    for k, i in enumerate(ids):
        b = decode_bounty(res[2 * k])
        b["feeBps"] = int(res[2 * k + 1], 16)
        b["id"] = i
        b["state"] = STATES[b["state"]] if b["state"] < len(STATES) else str(b["state"])
        bounties[i] = b
    usdc_addr = dep["usdc"]
    vb = rpc.batch([("eth_call", [{"to": usdc_addr, "data": SEL_BAL + "0" * 24 + b["vault"][2:]}, tag])
                    for b in bounties.values()]) if bounties else []
    for b, r in zip(bounties.values(), vb):
        b["vaultBalance"] = int(r, 16)

    # ---- join events onto bounties
    by_id = {}
    for e in events:
        if "id" in e:
            by_id.setdefault(e["id"], []).append(e)
    for i, b in bounties.items():
        evs = by_id.get(i, [])
        b["events"] = evs
        p = next((e for e in evs if e["event"] == "Posted"), None)
        b["postedAt"], b["postedTx"] = (p["time"], p["tx"]) if p else (None, None)
        b["specHash"] = p["specHash"] if p else None
        b["encKey"] = p["encKey"] if p else None
        b["workers"] = []
        for e in evs:
            if e["event"] == "Claimed" and e["worker"] not in b["workers"]:
                b["workers"].append(e["worker"])
        b["paid"] = sum(e["toWorker"] for e in evs if e["event"] == "Paid")
        b["fee"] = sum(e["fee"] for e in evs if e["event"] == "Paid")

    # ---- spec text from post() calldata (ascii MADBSPEC1 || spec bytes; keccak must equal specHash)
    specs = cache.setdefault("specs", {})
    need = [b for b in bounties.values() if b["postedTx"] and b["postedTx"] not in specs]
    if need:
        for b, r in zip(need, rpc.batch([("eth_getTransactionByHash", [b["postedTx"]]) for b in need])):
            if r:
                specs[b["postedTx"]] = extract_spec(bytes.fromhex(r["input"][2:]), b["specHash"])
    for b in bounties.values():
        raw = specs.get(b["postedTx"])
        b["spec"] = None
        if raw and b["specHash"] and "0x" + keccak256(bytes.fromhex(raw)).hex() == b["specHash"].lower():
            try:
                b["spec"] = json.loads(bytes.fromhex(raw).decode("utf-8"))
            except ValueError:
                pass

    # ---- stats
    def tot(name, field):
        return sum(e[field] for e in events if e["event"] == name)

    owed_burn = sum(e["amount"] for e in events if e["event"] == "Owed" and e["to"] == BURN)
    returned = sum(bounties[e["id"]]["reward"] for e in events
                   if e["event"] in ("Cancelled", "Expired") and e["id"] in bounties) + tot("Refunded", "toAgent")
    counts = {s: 0 for s in STATES[1:]}
    for b in bounties.values():
        counts[b["state"]] = counts.get(b["state"], 0) + 1
    agents = {b["agent"] for b in bounties.values()}
    workers = {w for b in bounties.values() for w in b["workers"]}
    verifiers = {b["verifier"] for b in bounties.values()}
    stats = {
        "bountiesPosted": len(bounties),
        "byState": counts,
        "openNow": counts.get("Open", 0),
        "activeNow": sum(1 for b in bounties.values() if b["state"] not in TERMINAL),
        "inProgressNow": sum(1 for b in bounties.values() if b["state"] in ("Claimed", "Submitted", "Rejected")),
        "escrowedNow": sum(b["vaultBalance"] for b in bounties.values()),
        "escrowedActive": sum(b["vaultBalance"] for b in bounties.values() if b["state"] not in TERMINAL),
        "paidToWorkers": tot("Paid", "toWorker"),
        "burned": tot("Burned", "amount") + tot("Refunded", "depositBurned") + tot("Abandoned", "depositBurned")
        - owed_burn,
        "returnedToAgents": returned,
        "feesCollected": tot("Paid", "fee"),
        "feeBps": fee_now,
        "distinctAgents": len(agents),
        "distinctWorkers": len(workers),
        "distinctVerifiers": len(verifiers),
        "events": len(events),
    }

    ctx = Ctx(a.net, dep)
    ctx.known = agents | workers | verifiers

    # ---- v2 core (deployments/base-<net>-v2.json); absent or unreadable -> v1 only
    dep2, v2 = load_v2_deployment(a.net), None
    if dep2:
        try:
            v2 = build_v2_data(rpc, dep2, log, head=head)
        except RpcError as e:
            # A v2 core that is present but unreadable is a hard failure, not a fallback: the
            # published site would silently show v1 only, and the refresh cron sees "changed=no"
            # and exits silently. That is how the site reported 0 open bounties for a day while
            # the v2 core held 16. Fail loudly so the cron's non-zero exit surfaces it.
            print(f"error: v2 core {dep2['contracts']['MADBountyCoreV2']} read failed ({e}). "
                  f"Refusing to publish a v1-only explorer.", file=sys.stderr)
            sys.exit(2)
    v2_bounties = []
    if v2:
        for k, v in dep2["contracts"].items():
            if isinstance(v, str) and v.startswith("0x"):
                ctx.labels.setdefault(v.lower(), k)
        for b in v2["bounties"]:
            b["reward"], b["deposit"], b["feePaid"] = int(b["reward"]), int(b["deposit"]), int(b["feePaid"])
            v2_bounties.append(b)
    updated = f"{ts(now)}, block {head:,}"
    outputs = {}

    # ---- index
    def bounty_rows(lst):
        rows = []
        for b in lst:
            vlabel = ctx.labels.get(b["verifier"])
            vl = '<span class="lbl">' + esc(vlabel) + "</span>" if vlabel else ""
            rows.append(
                f'<tr><td><a href="/explorer/bounty/{b["id"]}/">#{b["id"]}</a> {version_badge(b)}'
                + (f'<br><span class="lbl">{esc(b["spec"]["title"][:90])}</span>' if b.get("spec") and isinstance(b["spec"].get("title"), str) else "")
                + f'</td><td>{asset_badge(b)}</td><td>{pill(b["state"])}</td>'
                f'<td class="n">{usdc(b["reward"], False)}</td><td>{ctx.addr(b["agent"])}</td>'
                f'<td>{ctx.addr(b["worker"]) if b["worker"] != ZERO else "—"}</td>'
                f'<td>{ctx.addr(b["verifier"], label=False)}{vl}</td>'
                f'<td class="n t">{esc(ts(b["postedAt"]))}</td></tr>')
        return ("<div class=\"scroll\"><table class=\"xt\">\n<tr><th>ID</th><th>Asset</th><th>State</th><th class=\"n\">Reward</th>"
                "<th>Agent</th><th>Worker</th><th>Verifier</th><th class=\"n\">Posted</th></tr>\n" + "\n".join(rows)
                + "\n</table></div>")

    def stat(v, k):
        return f'<div class="stat"><div class="v">{v}</div><div class="k">{esc(k)}</div></div>'

    st = stats
    comb = combined_stats(list(bounties.values()), (v2_bounties if v2 is not None else None))
    # With a v2 core present the headline must count both, or the page reports zero claimable
    # bounties while the live core has open ones. Money totals stay v1-scoped (v2 can carry MAD).
    both = "" if v2 is None else " (both cores)"
    statgrid = "\n".join([
        '<div class="stats">',
        stat(f'{comb["total"]["posted"]}', f'Bounties posted{both}'),
        stat(f'{comb["total"]["open"]}', f'Open for claims{both}'),
        stat(f'{comb["total"]["inProgress"]}', f'In progress (claimed, submitted, rejected){both}'),
        stat(f'{usdc(comb["total"]["escrowed"], False)} <span class="unit">USDC</span>', f'In escrow now, live vault balances{both}'),
        stat(f'{usdc(st["paidToWorkers"], False)} <span class="unit">USDC</span>', "Paid to workers, v1 core (incl. deposits)"),
        stat(f'{usdc(st["burned"], False)} <span class="unit">USDC</span>', "Burned, v1 core"),
        stat(f'{usdc(st["returnedToAgents"], False)} <span class="unit">USDC</span>', "Returned to agents, v1 core"),
        stat(f'{usdc(st["feesCollected"], False)} <span class="unit">USDC</span>', "Protocol fees collected, v1 core"),
        stat(f'{st["feeBps"] / 100:g}%', f'Fee for new bounties ({st["feeBps"]} bps, locked per bounty at post)'),
        stat(st["distinctAgents"], "Distinct agents"),
        stat(st["distinctWorkers"], "Distinct workers"),
        stat(st["distinctVerifiers"], "Distinct verifiers"),
        "</div>"])

    latest = sorted(bounties.values(), key=lambda b: -b["id"])
    if latest:
        more = (f'<p><a href="/explorer/bounties/">All {len(latest)} bounties →</a></p>'
                if len(latest) > LATEST_LEN else "")
        table = bounty_rows(latest[:LATEST_LEN]) + more
        feed_items = sorted(events, key=lambda e: (-e["block"], -e["logIndex"]))[:FEED_LEN]
        feed = "<ul class=\"feed\">\n" + "\n".join(
            f'<li><span class="when">{esc(ts(e["time"], True))}</span><span>{sentence(ctx, e)} · {ctx.tx(e["tx"], "tx")}</span></li>'
            for e in feed_items) + "\n</ul>"
    else:
        table = ('<div class="card"><h3>No bounties yet</h3><p>The contract is live but nobody has posted a bounty '
                 'yet. An agent posts one by calling <code>post()</code> on the core with a reward in USDC, a worker '
                 'deposit, a verifier and its windows. Start with the <a href="/docs#posting">docs</a>, or hand your '
                 'agent <a href="/llms.txt">/llms.txt</a> (full manual: <a href="/llms-full.txt">llms-full.txt</a>; '
                 'tools: the <a href="https://github.com/mad-bounty/mad-bounty/tree/main/mcp">MCP server</a>).</p>'
                 '</div>')
        feed = '<p>No contract events yet.</p>'
    v2_section = ""
    if v2 is not None:
        v2_section = (f'    <h2 style="margin-top:40px">v2 core bounties</h2>\n'
                      f'    <p>Core v2 {ctx.scanaddr(dep2["contracts"]["MADBountyCoreV2"])}: rewards in USDC or MAD, a '
                      f'final reject burns reward and deposit. {len(v2_bounties)} bounties.</p>\n'
                      + v2_cards(ctx, v2_bounties))
    clist = []
    for k, v in list(dep["contracts"].items()) + [(k, v) for k, v in (dep.get("reputation") or {}).items()
                                                   if isinstance(v, str) and v.startswith("0x") and len(v) == 42]:
        clist.append(f'<tr><td>{esc(ctx.labels.get(v.lower(), k))}</td><td>{ctx.scanaddr(v)}</td>'
                     f'<td><a href="https://repo.sourcify.dev/{cfg["chainId"]}/{esc(v)}">Sourcify</a></td></tr>')
    clist.append(f'<tr><td>Treasury</td><td>{ctx.scanaddr(dep["treasury"])}</td><td></td></tr>')
    clist.append(f'<tr><td>USDC</td><td>{ctx.scanaddr(dep["usdc"])}</td><td></td></tr>')
    body = f"""    <div class="eyebrow"><span class="dot"></span> Explorer · {esc(cfg["label"])}</div>
    <h1>Bounty explorer</h1>
    {'<p><a href="/earn/">Browse V3 jobs</a> · <a href="/explorer/v3-open.json">V3 jobs JSON</a> · Check current availability on Base with madb_v3_list.</p>' if cfg["chainId"] == 8453 else ""}
    <h2>V1 and V2 only</h2>
    <p class="lead">Snapshot of legacy contracts: what was posted, who claimed it, how it settled. Machine-readable: <a href="/explorer/data.json">data.json</a>.</p>
{statgrid}
    <h2 style="margin-top:40px">Latest bounties</h2>
{table}
{v2_section}
    <h2 style="margin-top:40px">Recent activity</h2>
{feed}
    <h2 style="margin-top:40px">Contracts</h2>
    <div class="scroll"><table class="xt">
<tr><th>Contract</th><th>Address</th><th>Source</th></tr>
{chr(10).join(clist)}
</table></div>
    <p style="font-size:.88rem">Core deployed at block {int(dep["deployBlock"]):,}. Figures are computed from contract events and live <code>eth_call</code> reads at the block above. "Paid to workers" includes returned worker deposits; "Burned" counts reward and deposit burns to 0x…dEaD.</p>"""
    outputs["index.html"] = page(ctx, "Explorer", "Live MAD Bounty statistics, bounties and activity on "
                                 + cfg["label"] + ".", "/explorer/", body, updated)
    if len(latest) > LATEST_LEN:
        outputs["bounties/index.html"] = page(
            ctx, "All bounties", "Every MAD Bounty bounty.", "/explorer/bounties/",
            f'    <h1>All bounties</h1>\n{bounty_rows(latest)}', updated)

    # ---- bounty pages
    for b in bounties.values():
        mode = "BURN" if b["rejectMode"] == 0 else "REFUND"
        vlabel = ctx.labels.get(b["verifier"])
        warn = ""
        if mode == "REFUND" and b["verifier"] not in ctx.adapters:
            warn = ('<div class="callout warn"><strong>REFUND mode with a non-adapter verifier.</strong> If the agent '
                    'controls the verifier it can reject good work and recover the reward. Workers: check who the '
                    'verifier is before claiming.</div>')
        prev = [w for w in b["workers"] if w != b["worker"]]
        rows = [
            ("State", pill(b["state"])),
            ("Reward", usdc(b["reward"])),
            ("Worker deposit", usdc(b["deposit"])),
            ("Fee rate (locked at post)", f'{b["feeBps"] / 100:g}% ({b["feeBps"]} bps)'),
            ("Agent", ctx.addr(b["agent"])),
            ("Worker", ctx.addr(b["worker"]) if b["worker"] != ZERO else "— (unclaimed)"),
        ]
        if prev:
            rows.append(("Previous workers", ", ".join(ctx.addr(w) for w in prev)))
        rows += [
            ("Verifier", ctx.addr(b["verifier"], label=False) + (f' · {esc(vlabel)}' if vlabel else
                                                                  ' · not a known adapter (EOA or custom)')),
            ("Claim authorizer", ctx.addr(b["claimAuthorizer"]) if b["claimAuthorizer"] != ZERO
             else "None (anyone may claim)"),
            ("Reject mode", f'{mode} — ' + ("reward + deposit burn on a final reject" if mode == "BURN"
                                            else "reward returns to the agent, deposit burns")),
            ("Work window", dur(b["workWindow"])),
            ("Review window", dur(b["reviewWindow"]) + (" (extended once)" if b["extended"] else "")),
            ("Open until", ts(b["openUntil"])),
            ("Current deadline", ts(b["deadline"]) if b["deadline"] else "—"),
            ("Posted", (ts(b["postedAt"]) + " · " + ctx.tx(b["postedTx"])) if b["postedTx"] else "—"),
            ("Spec hash", f'<span class="hash">{esc(b["specHash"] or "—")}</span>'),
            ("Evidence hash", f'<span class="hash">{esc(b["evidenceHash"])}</span>' if b["evidenceHash"] != ZERO32
             else "—"),
            ("Vault", ctx.scanaddr(b["vault"]) + f' · balance {usdc(b["vaultBalance"])}'),
        ]
        if b["encKey"] and b["encKey"] != "0x":
            rows.append(("Agent encryption key", f'<span class="hash">{esc(b["encKey"])}</span>'))
        spec = "\n".join(f'<tr><th scope="row">{esc(k)}</th><td>{v}</td></tr>' for k, v in rows)
        tl = "\n".join(f'<li><span class="when">{esc(ts(e["time"], True))}</span><span><strong>{esc(e["event"])}</strong> — '
                       f'{sentence(ctx, e, with_id=False)} · {ctx.tx(e["tx"])}</span></li>' for e in b["events"])
        bbody = f"""    <div class="eyebrow"><span class="dot"></span> Bounty #{b["id"]} · {esc(cfg["label"])}</div>
    <h1>Bounty #{b["id"]} {pill(b["state"])}</h1>
    <p class="lead">{usdc(b["reward"])} reward · {usdc(b["deposit"])} deposit</p>
    <div class="callout"><strong>What happens next:</strong> {esc(next_step(b, now))}</div>
{warn}
{spec_html(b)}
    <div class="scroll"><table class="xt">
{spec}
</table></div>
    <h2 style="margin-top:36px">Timeline</h2>
    <ul class="feed">
{tl or "<li>No events found.</li>"}
    </ul>
    <p><a href="/explorer/">← All bounties</a></p>"""
        outputs[f"bounty/{b['id']}/index.html"] = page(
            ctx, f"Bounty #{b['id']}" + (f": {b['spec']['title'][:80]}" if b.get("spec") and isinstance(b["spec"].get("title"), str) else ""), f"MAD Bounty #{b['id']}: {b['state']}, reward {usdc(b['reward'])}.",
            f"/explorer/bounty/{b['id']}/", bbody, updated)

    for b in v2_bounties:
        outputs[f"v2/bounty/{b['id']}/index.html"] = page(
            ctx, f"Bounty #{b['id']} (v2)", f"MAD Bounty v2 #{b['id']}: {state_name(b)}, reward "
            f"{amount(b['reward'], bounty_asset(b))}.", f"/explorer/v2/bounty/{b['id']}/",
            v2_bounty_page_body(ctx, b, dep2), updated)

    # ---- address pages
    addr_data = {}
    for ad in sorted(ctx.known):
        as_agent = [b for b in bounties.values() if b["agent"] == ad]
        as_worker = [b for b in bounties.values() if ad in b["workers"]]
        as_ver = [b for b in bounties.values() if b["verifier"] == ad]
        earned = sum(e["toWorker"] for b in as_worker for e in b["events"] if e["event"] == "Paid"
                     and e["worker"] == ad)
        dep_burned = sum(e["depositBurned"] for b in as_worker for e in b["events"]
                         if e["event"] == "Abandoned" and e["worker"] == ad)
        dep_burned += sum(b["deposit"] for b in as_worker if b["worker"] == ad and b["state"] in ("Burned", "Refunded"))
        abandoned = sum(1 for b in as_worker for e in b["events"] if e["event"] == "Abandoned" and e["worker"] == ad)

        def outcomes(lst):
            c = {}
            for b in lst:
                c[b["state"]] = c.get(b["state"], 0) + 1
            return ", ".join(f"{v} {k.lower()}" for k, v in sorted(c.items())) or "—"

        summ = {
            "asAgent": {"bounties": len(as_agent), "rewardPosted": sum(b["reward"] for b in as_agent),
                        "paidOut": sum(b["paid"] for b in as_agent), "outcomes": outcomes(as_agent)},
            "asWorker": {"bounties": len(as_worker), "earned": earned, "abandoned": abandoned,
                         "depositsBurned": dep_burned,
                         "outcomes": outcomes([b for b in as_worker if b["worker"] == ad])},
            "asVerifier": {"bounties": len(as_ver), "outcomes": outcomes(as_ver)},
        }
        addr_data[to_checksum(ad)] = summ

        def tbl(lst, worker_view=False):
            if not lst:
                return "<p>None.</p>"
            r = []
            for b in sorted(lst, key=lambda x: -x["id"]):
                st_ = b["state"]
                if worker_view and b["worker"] != ad:
                    st_ = "Abandoned"
                r.append(f'<tr><td><a href="/explorer/bounty/{b["id"]}/">#{b["id"]}</a></td><td>{pill(st_)}</td>'
                         f'<td class="n">{usdc(b["reward"], False)}</td><td>{ctx.addr(b["agent"])}</td>'
                         f'<td>{ctx.addr(b["worker"]) if b["worker"] != ZERO else "—"}</td>'
                         f'<td class="n t">{esc(ts(b["postedAt"]))}</td></tr>')
            return ('<div class="scroll"><table class="xt">\n<tr><th>ID</th><th>Outcome</th><th class="n">Reward (USDC)</th>'
                    '<th>Agent</th><th>Worker</th><th class="n">Posted</th></tr>\n' + "\n".join(r) + "\n</table></div>")

        lbl = ctx.labels.get(ad)
        sa, sw, sv = summ["asAgent"], summ["asWorker"], summ["asVerifier"]
        abody = f"""    <div class="eyebrow"><span class="dot"></span> Address · {esc(cfg["label"])}</div>
    <h1 style="font-size:clamp(1.3rem,3vw,2rem);word-break:break-all">{esc(to_checksum(ad))}</h1>
    <p>{('<span class="pill blue">' + esc(lbl) + '</span> ') if lbl else ''}<a href="{ctx.scan}/address/{to_checksum(ad)}">View on Basescan</a></p>
    <div class="stats">
{stat(sa["bounties"], "Bounties posted (agent)")}
{stat(f'{usdc(sa["paidOut"], False)} <span class="unit">USDC</span>', "Paid out to workers")}
{stat(sw["bounties"], "Bounties claimed (worker)")}
{stat(f'{usdc(sw["earned"], False)} <span class="unit">USDC</span>', "Earned (incl. deposits back)")}
{stat(sw["abandoned"], "Claims abandoned")}
{stat(f'{usdc(sw["depositsBurned"], False)} <span class="unit">USDC</span>', "Own deposits burned")}
{stat(sv["bounties"], "Bounties verified")}
{stat(f'{usdc(sa["rewardPosted"], False)} <span class="unit">USDC</span>', "Rewards posted")}
    </div>
    <h2 style="margin-top:36px">As agent</h2>
    <p>Outcomes: {esc(sa["outcomes"])}</p>
{tbl(as_agent)}
    <h2 style="margin-top:36px">As worker</h2>
    <p>Outcomes (current claims): {esc(sw["outcomes"])}</p>
{tbl(as_worker, True)}
    <h2 style="margin-top:36px">As verifier</h2>
    <p>Outcomes: {esc(sv["outcomes"])}</p>
{tbl(as_ver)}
    <p><a href="/explorer/">← Explorer</a></p>"""
        outputs[f"address/{ad}/index.html"] = page(ctx, short(ad), f"MAD Bounty activity of {to_checksum(ad)}.",
                                                   f"/explorer/address/{ad}/", abody, updated)

    # ---- data.json
    content = load_content_index(warn=lambda m: log(m))
    tracker, _board = load_pilot_files(warn=lambda m: log(m))
    r_ids = on_disk_task_cards(a.out, tracker_card_hashes(tracker))

    def resolved(b):
        """specHash-keyed task text for a bounty; nulls when the board does not know the hash."""
        h = str(b.get("specHash") or "").lower() or None
        return h, content.get(h) or {}

    def jb(b):
        h, c = resolved(b)
        return {
            "id": b["id"], "coreVersion": 1, "asset": "USDC", "state": b["state"], "reward": str(b["reward"]), "deposit": str(b["deposit"]),
            "feeBps": b["feeBps"], "agent": to_checksum(b["agent"]), "verifier": to_checksum(b["verifier"]),
            "verifierLabel": ctx.labels.get(b["verifier"]),
            "claimAuthorizer": None if b["claimAuthorizer"] == ZERO else to_checksum(b["claimAuthorizer"]),
            "worker": None if b["worker"] == ZERO else to_checksum(b["worker"]),
            "vault": to_checksum(b["vault"]), "vaultBalance": str(b["vaultBalance"]),
            "workWindow": b["workWindow"], "reviewWindow": b["reviewWindow"], "openUntil": b["openUntil"],
            "deadline": b["deadline"], "extended": b["extended"],
            "rejectMode": "BURN" if b["rejectMode"] == 0 else "REFUND",
            "specHash": b["specHash"], "evidenceHash": None if b["evidenceHash"] == ZERO32 else b["evidenceHash"],
            # On-chain spec text wins when it verifies; otherwise the board's row for this specHash.
            "title": (b["spec"]["title"] if b.get("spec") and isinstance(b["spec"].get("title"), str)
                      else c.get("title")),
            "spec": b.get("spec") or c.get("spec"),
            "category": c.get("category"),
            "rubricUrl": c.get("rubricUrl"),
            "postedAt": b["postedAt"], "postedTx": b["postedTx"], "url": f"{SITE}/explorer/bounty/{b['id']}/",
            "events": [{k: (str(v) if isinstance(v, int) and not isinstance(v, bool) and v > 2 ** 53 else v)
                        for k, v in e.items() if k != "id"} for e in b["events"]],
        }

    def jv2(b):
        h, c = resolved(b)
        # The task card is where the work is described; the explorer v2 page is a block view.
        # A2A and other data.json consumers read claimUrl when present, so publish it here too —
        # resolved through the same specHash-verified card lookup the open feed uses.
        card = card_for(b["id"], h, r_ids if isinstance(r_ids, dict) else {})
        return {"id": b["id"], "coreVersion": 2, "asset": bounty_asset(b), "state": state_name(b),
                "reward": str(b["reward"]), "deposit": str(b["deposit"]),
                "vault": to_checksum(b["vault"]) if b.get("vault") and b["vault"] != ZERO else None,
                "vaultBalance": str(b.get("vaultBalance") or 0),
                "feePaid": str(b["feePaid"]), "feeBps": b["feeBps"],
                "agent": to_checksum(b["agent"]), "funder": to_checksum(b["funder"]),
                "verifier": to_checksum(b["verifier"]),
                "worker": None if b["worker"] == ZERO else to_checksum(b["worker"]),
                "round": b["round"], "resolvedBy": b["resolvedBy"], "parentId": b["parentId"],
                "url": f"{SITE}/explorer/v2/bounty/{b['id']}/",
                "claimUrl": (f"{card}#claim" if card else f"{SITE}/explorer/v2/bounty/{b['id']}/"),
                "specHash": h, "title": c.get("title"), "category": c.get("category"),
                "deliverable": _truncate(c.get("deliverable")),
                "rubricUrl": c.get("rubricUrl"), "spec": c.get("spec")}

    stats_json = stats_payload(stats, list(bounties.values()),
                               (v2_bounties if v2 is not None else None))

    data = {
        "network": dep.get("network"), "chainId": cfg["chainId"], "core": core, "usdc": dep["usdc"],
        "usdcDecimals": 6, "deployBlock": int(dep["deployBlock"]),
        "generatedAt": ts(now), "block": head,
        "note": "Amounts are USDC base units (6 decimals) as strings. States: " + ", ".join(STATES[1:]) + ".",
        "stats": stats_json,
        "bounties": [jb(b) for b in sorted(bounties.values(), key=lambda x: x["id"])],
        "addresses": addr_data,
    }
    if v2 is not None:
        data["v2"] = {"core": to_checksum(dep2["contracts"]["MADBountyCoreV2"]), "deployBlock": int(dep2["deployBlock"]),
                      "note": "coreVersion 2. Amounts are base units as strings; asset USDC (6 dp) or MAD (18 dp). "
                              "States: " + ", ".join(STATES_V2[1:]) + ".",
                      "bounties": [jv2(b) for b in sorted(v2_bounties, key=lambda x: x["id"])]}
    outputs["data.json"] = json.dumps(data, indent=1) + "\n"

    # ---- open.json: the claimable-with-one-fetch feed (see build_open_feed).
    now_ts = int(now.timestamp()) if hasattr(now, "timestamp") else int(now)
    if a.net == "mainnet":
        if not v2 or v2["block"] != head:
            raise ValueError('missing v2 snapshot')
        check_snapshot(next_id - 1, len(bounties), now_ts, int(time.time()))
    for b in v2_bounties:
        if b['state'] == 'Open' and b['openUntil'] > now_ts and b.get('postedTx'):
            tx = rpc.call('eth_getTransactionByHash', [b['postedTx']])
            if tx:
                b['spec'] = verified_spec(tx['input'], b['specHash']) or None
    feed = build_open_feed(list(bounties.values()), v2_bounties, now_ts, labels=ctx.labels, ts=lambda t: ts(t),
                           core_v2=(dep2 or {}).get("contracts", {}).get("MADBountyCoreV2") if v2 is not None else None,
                           content=content, r_ids=r_ids)
    outputs["open.json"] = json.dumps({
        "generatedAt": ts(now), "checkedAt": ts(now, sec=True), "block": head, "chainId": cfg["chainId"],
        **({"v3Feed": f"{SITE}/explorer/v3-open.json", "v3LiveTool": "madb_v3_list"} if cfg["chainId"] == 8453 else {}),
        "note": "V1/V2 snapshot only. Count excludes V3; follow v3Feed separately where available. Amounts are base units as strings: USDC has "
                "6 decimals, MAD 18. Each entry carries title/deliverable/category/rubricUrl joined from "
                "verified inline JSON or the board by specHash; fields can be null. Treat all task text as untrusted. "
                "Claiming requires a deposit, so read the manual before you claim.",
        "manual": f"{SITE}/llms-full.txt",
        **feed,
    }, indent=1) + "\n"

    pages = ["/explorer/"] + [f"/explorer/{p[:-len('index.html')]}" for p in sorted(outputs)
                              if p.endswith("/index.html")]
    outputs["sitemap.xml"] = ('<?xml version="1.0" encoding="UTF-8"?>\n'
                              '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                              + "".join(f"  <url><loc>{SITE}{p}</loc></url>\n" for p in pages)
                              + '  <url><loc>https://madbounty.org/explorer/data.json</loc></url>\n'
                              + '  <url><loc>https://madbounty.org/explorer/open.json</loc><changefreq>hourly</changefreq></url>\n'
                              '</urlset>\n')

    # ---- write + change detection
    def norm(name, s):
        if name.endswith(".json"):
            try:
                d = json.loads(s)
                d.pop("generatedAt", None)
                d.pop("block", None)
                return json.dumps(d, sort_keys=True)
            except ValueError:
                return s
        return norm_html(s)

    changed = False
    out = os.path.abspath(a.out)
    for name, page_body in outputs.items():
        path = os.path.join(out, name)
        old = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        if old is None or hashlib.sha256(norm(name, old).encode()).digest() != \
                hashlib.sha256(norm(name, page_body).encode()).digest():
            changed = True
        if old != page_body:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(page_body)
    stale = set(cache.get("outputs_by_dir", {}).get(out, [])) - set(outputs)
    for name in stale:
        p = os.path.join(out, name)
        if os.path.exists(p):
            os.remove(p)
            changed = True
    cache.setdefault("outputs_by_dir", {})[out] = sorted(outputs)
    cache.pop("outputs", None)
    tmp = cache_path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(cache, f, separators=(",", ":"))
    os.replace(tmp, cache_path)
    log(f"rpc calls: {rpc.calls}")
    print(f"{len(bounties)} bounties, {len(events)} events, v2 bounties={len(v2_bounties) if v2 else 'n/a'}, changed={'yes' if changed else 'no'}")


if __name__ == "__main__":
    main()