#!/usr/bin/env python3
"""MAD Bounty v3 open-jobs feed. Read-only, stdlib only, fail closed.

    python explorer/v3_open.py --output FILE [--deployment PATH] [--rpc URL ...]

Reads deployments/base-v3.json (pinned Base mainnet chain 8453, core address and runtime
code hash), then makes only public read calls (eth_chainId, eth_getBlockByNumber, eth_getCode,
eth_call, eth_getLogs) at one pinned block:

  * the block is read by number again after every read and must keep the same hash;
  * the deploy block's hash must equal the manifest's blockHash pin;
  * the core's runtime code at the pinned block must hash to runtimeCodeHash;
  * TOKEN(), FEE_RECIPIENT() and VERSION() must match the manifest;
  * nextId is read, and getBounty(id) + termsHashOf(id) are read for every id 1..nextId inclusive;
    the local keccak256(abi.encode(...)) terms hash must equal the chain's termsHashOf;
  * every Open, unexpired bounty must have exactly one Posted log whose fields equal the
    struct, whose spec bytes hash to specHash, and whose spec decodes as strict UTF-8.

The feed lists state Open with block.timestamp <= openUntil. Each entry carries the exact
inline Posted spec (verified against specHash), exact base-unit amounts as strings plus USDC
display strings, fee, worker stake (D == R), termsHash, claim calldata, and warnings. A
VerifiedJudge bounty whose judge has not accepted the terms is listed with claimable=false.

Any RPC error, missing log, hash mismatch or inconsistency raises FeedError: nothing is
written and the process exits 2. Output is written atomically (temp file + rename).

JSON shape:
  {"chainId": 8453, "core": "0x...", "generatedAt": "YYYY-MM-DDTHH:MM:SSZ",
   "block": <int>, "blockHash": "0x...", "bounties": [...]}

generatedAt is the UTC instant the feed was generated; block/blockHash say what it was read at.
"""
import argparse
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from keccak import keccak256, to_checksum  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
DEFAULT_DEPLOYMENT = os.path.join(REPO, "deployments", "base-v3.json")
CHAIN_ID = 8453
VERSION = "3.0.0"
DEFAULT_RPCS = ["https://mainnet.base.org", "https://base-rpc.publicnode.com"]
MAX_SCAN = 100000          # refuse an implausible nextId rather than loop forever
LOG_CHUNK = 50000

MODES = ["MAD", "VerifiedJudge", "VerifiedRule"]
STATES = ["None", "Open", "Claimed", "Submitted", "Rejected", "Closed"]
OUTCOMES = ["None", "Cancelled", "ExpiredOpen", "Accepted", "ReversedAccepted", "RejectedBurned",
            "TimeoutPaidWorker", "ExpiredMissingFirst", "ExpiredMissingRevision", "AcceptedJudge",
            "Unresolved", "AcceptedRule"]
ZERO = "0x" + "0" * 40
ZERO32 = "0x" + "0" * 64
USDC_DECIMALS = 6
FEE_DIVISOR = 20
MAX_SPEC_BYTES = 2048


class FeedError(Exception):
    pass


def selector(sig):
    return "0x" + keccak256(sig.encode()).hex()[:8]


SEL_GETBOUNTY = selector("getBounty(uint256)")
SEL_TERMSHASH = selector("termsHashOf(uint256)")
SEL_NEXTID = selector("nextId()")
SEL_TOKEN = selector("TOKEN()")
SEL_FEE_RECIPIENT = selector("FEE_RECIPIENT()")
SEL_VERSION = selector("VERSION()")
SEL_CLAIM = selector("claim(uint256,bytes32)")
SEL_APPROVE = selector("approve(address,uint256)")
POSTED_TOPIC = "0x" + keccak256(
    b"Posted(uint256,address,uint8,address,uint96,uint96,uint32,uint32,uint64,bytes32,bytes32,bytes)").hex()


# ------------------------------------------------------------------------------------------ RPC

def _post(url, payload, timeout):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"content-type": "application/json",
                                          "user-agent": "madb-v3-open/1"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


class Rpc:
    """Minimal JSON-RPC client. Transport errors rotate through the URL list; a JSON-RPC
    error response is raised immediately (the caller may shrink a getLogs range on it)."""

    def __init__(self, urls, timeout=60, retry_delay=1.5, attempts=2):
        urls = [u for u in urls if u]
        if not urls:
            raise FeedError("no RPC URL configured")
        for u in urls:
            if not isinstance(u, str) or not u.startswith("https://"):
                raise FeedError(f"RPC URL must be https, got {u!r}")
        self.urls = urls
        self.timeout = timeout
        self.retry_delay = retry_delay
        self.attempts = attempts

    def call(self, method, params):
        errors = []
        for attempt in range(self.attempts):
            for url in self.urls:
                try:
                    res = _post(url, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
                                self.timeout)
                except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError,
                        ValueError) as e:
                    errors.append(f"{url}: {type(e).__name__}: {e}")
                    continue
                if not isinstance(res, dict):
                    errors.append(f"{url}: non-object response")
                    continue
                if "error" in res:
                    raise FeedError(f"{method} RPC error: {json.dumps(res['error'])[:300]}")
                if "result" not in res:
                    errors.append(f"{url}: missing result")
                    continue
                return res["result"]
            if attempt + 1 < self.attempts:
                time.sleep(self.retry_delay)
        raise FeedError(f"{method} failed on all RPCs ({errors[0] if errors else 'no response'})")


def get_logs(rpc, address, topic0, start, end):
    """eth_getLogs over [start, end] for one topic, shrinking the range when the RPC caps it."""
    if start > end:
        return []
    logs, chunk, frm = [], LOG_CHUNK, start
    while frm <= end:
        to = min(end, frm + chunk - 1)
        try:
            res = rpc.call("eth_getLogs", [{"address": address, "fromBlock": hex(frm),
                                            "toBlock": hex(to), "topics": [topic0]}])
        except FeedError as e:
            msg = str(e).lower()
            rangeish = any(s in msg for s in ("range", "limit", "exceed", "too many", "413", "block"))
            if rangeish and chunk > 1:
                chunk = max(1, chunk // 2)
                continue
            raise
        if not isinstance(res, list):
            raise FeedError("eth_getLogs returned a non-list")
        logs.extend(res)
        frm = to + 1
    return logs


# ------------------------------------------------------------------------------------- decoding

def _words(hexdata):
    if not isinstance(hexdata, str) or not hexdata.startswith("0x"):
        raise FeedError("expected 0x-prefixed hex")
    body = hexdata[2:]
    if len(body) % 64:
        raise FeedError(f"return data is not word-aligned ({len(body)} hex chars)")
    try:
        bytes.fromhex(body)
    except ValueError:
        raise FeedError("return data is not hex")
    return [body[i:i + 64] for i in range(0, len(body), 64)]


def _w_int(w):
    return int(w, 16) if w else 0


def _w_addr(w):
    if len(w) != 64:
        raise FeedError("bad address word")
    if int(w[:24], 16) != 0:
        raise FeedError("address word has non-zero high bytes")
    return "0x" + w[24:].lower()


def _w_b32(w):
    if len(w) != 64:
        raise FeedError("bad bytes32 word")
    return "0x" + w.lower()


def _hexword(n):
    if n < 0 or n >= 2 ** 256:
        raise FeedError(f"value out of uint256 range: {n}")
    return f"{n:064x}"


def decode_bounty(hexdata):
    """Decode MADBountyCoreV3.getBounty(uint256): MADBountyCoreV3.Bounty, 19 static words."""
    w = _words(hexdata)
    if len(w) != 19:
        raise FeedError(f"getBounty returned {len(w)} words, expected 19")
    b = {
        "poster": _w_addr(w[0]), "reward": _w_int(w[1]), "worker": _w_addr(w[2]), "tip": _w_int(w[3]),
        "judge": _w_addr(w[4]), "workWindow": _w_int(w[5]), "reviewWindow": _w_int(w[6]),
        "mode": _w_int(w[7]), "state": _w_int(w[8]), "round": _w_int(w[9]), "outcome": _w_int(w[10]),
        "openUntil": _w_int(w[11]), "deadline": _w_int(w[12]), "coolingUntil": _w_int(w[13]),
        "specHash": _w_b32(w[14]), "ruleCommitment": _w_b32(w[15]), "evidenceHash": _w_b32(w[16]),
        "feedbackHash": _w_b32(w[17]),
    }
    ja = _w_int(w[18])
    if ja not in (0, 1):
        raise FeedError("judgeAccepted is not a bool")
    b["judgeAccepted"] = bool(ja)
    if b["mode"] >= len(MODES):
        raise FeedError(f"unknown Mode enum {b['mode']}")
    if b["state"] >= len(STATES):
        raise FeedError(f"unknown State enum {b['state']}")
    if b["outcome"] >= len(OUTCOMES):
        raise FeedError(f"unknown Outcome enum {b['outcome']}")
    return b


def compute_terms_hash(chain_id, core, bid, b):
    """keccak256(abi.encode(chainid, core, id, mode, poster, judge, reward, tip, workWindow,
    reviewWindow, openUntil, specHash, ruleCommitment)) — exactly MADBountyCoreV3.termsHashOf."""
    parts = [
        _hexword(chain_id), _hexword(int(core, 16)), _hexword(bid), _hexword(b["mode"]),
        _hexword(int(b["poster"], 16)), _hexword(int(b["judge"], 16)), _hexword(b["reward"]),
        _hexword(b["tip"]), _hexword(b["workWindow"]), _hexword(b["reviewWindow"]),
        _hexword(b["openUntil"]), b["specHash"][2:], b["ruleCommitment"][2:],
    ]
    return "0x" + keccak256(bytes.fromhex("".join(parts))).hex()


def _int_hex(v):
    try:
        return int(v, 16)
    except (TypeError, ValueError):
        raise FeedError(f"log field is not hex: {v!r}")


def decode_posted(log, bid):
    """Decode a v3 Posted log: topics [sig, id, poster]; data has 9 static words, an offset,
    then the mandatory inline spec bytes. Returns the event fields plus spec bytes/text."""
    if not isinstance(log, dict):
        raise FeedError("Posted log is not an object")
    if log.get("removed"):
        raise FeedError(f"Posted log for id {bid} was removed (reorg)")
    t = log.get("topics") or []
    if len(t) != 3 or not isinstance(t[0], str) or t[0].lower() != POSTED_TOPIC:
        raise FeedError(f"Posted log for id {bid} has unexpected topics")
    t = [str(x).lower()[2:] if str(x).lower().startswith("0x") else str(x).lower() for x in t]
    if any(len(x) != 64 for x in t):
        raise FeedError(f"Posted log for id {bid} has a malformed topic")
    w = _words(log.get("data"))
    if len(w) < 10:
        raise FeedError(f"Posted log for id {bid} has {len(w)} data words, expected >= 10")
    off = _w_int(w[9])
    if off % 32:
        raise FeedError(f"Posted log for id {bid} has misaligned spec offset")
    pos = off // 32
    if pos + 1 > len(w):
        raise FeedError(f"Posted log for id {bid} spec offset is out of range")
    ln = _w_int(w[pos])
    if ln < 1 or ln > MAX_SPEC_BYTES:
        raise FeedError(f"Posted log for id {bid} has spec length {ln} outside 1..{MAX_SPEC_BYTES}")
    tail = "".join(w[pos + 1:])
    if len(tail) < ln * 2:
        raise FeedError(f"Posted log for id {bid} spec is truncated")
    if int(tail[ln * 2:] or "0", 16) != 0:
        raise FeedError(f"Posted log for id {bid} spec has non-zero padding")
    raw = bytes.fromhex(tail[:ln * 2])
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as e:
        raise FeedError(f"Posted log for id {bid} spec is not UTF-8: {e}")
    e = {
        "id": _w_int(t[1]), "poster": _w_addr(t[2]), "mode": _w_int(w[0]), "judge": _w_addr(w[1]),
        "reward": _w_int(w[2]), "tip": _w_int(w[3]), "workWindow": _w_int(w[4]),
        "reviewWindow": _w_int(w[5]), "openUntil": _w_int(w[6]), "specHash": _w_b32(w[7]),
        "ruleCommitment": _w_b32(w[8]), "specBytes": raw, "spec": text,
        "block": _int_hex(log.get("blockNumber")), "tx": str(log.get("transactionHash", "")).lower(),
        "logIndex": _int_hex(log.get("logIndex")),
    }
    if e["id"] != bid:
        raise FeedError(f"Posted log topic id {e['id']} != {bid}")
    return e


def _decode_string(hexdata):
    """Decode an ABI-encoded dynamic string return value."""
    w = _words(hexdata)
    if len(w) < 2:
        raise FeedError("string return has too few words")
    off = _w_int(w[0])
    if off % 32 or off // 32 >= len(w):
        raise FeedError("string return offset invalid")
    pos = off // 32
    ln = _w_int(w[pos])
    if pos + 1 > len(w):
        raise FeedError("string return truncated")
    data = "".join(w[pos + 1:])
    if len(data) < ln * 2:
        raise FeedError("string return length exceeds data")
    try:
        return bytes.fromhex(data[:ln * 2]).decode("utf-8")
    except UnicodeDecodeError as e:
        raise FeedError(f"string return is not UTF-8: {e}")


# ------------------------------------------------------------------------------------ formatting

def amount(n):
    """USDC base units (6 dp) as an exact display string, e.g. '2.50 USDC'."""
    whole, frac = divmod(int(n), 10 ** USDC_DECIMALS)
    f = f"{frac:0{USDC_DECIMALS}d}".rstrip("0")
    f = f.ljust(2, "0")
    return f"{whole:,}.{f} USDC"


def iso_utc(ts):
    return datetime.fromtimestamp(int(ts), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _norm(a):
    return None if not a or a.lower() == ZERO else to_checksum(a)


def _spec_json(text):
    try:
        obj = json.loads(text)
        json.dumps(obj, allow_nan=False)
        return obj
    except (ValueError, RecursionError):
        return None


# ------------------------------------------------------------------------------------ deployment

def load_deployment(path=None):
    path = path or DEFAULT_DEPLOYMENT
    try:
        with open(path) as f:
            dep = json.load(f)
    except (OSError, ValueError) as e:
        raise FeedError(f"cannot read deployment {path}: {e}")
    if not isinstance(dep, dict):
        raise FeedError("deployment manifest is not an object")
    try:
        chain = int(dep["chainId"])
        core = dep["core"]
        token = dep["token"]
        fee_recipient = dep["feeRecipient"]
        runtime = dep["runtimeCodeHash"]
        deploy_block = int(dep["blockNumber"])
        deploy_hash = dep["blockHash"]
        version = dep["version"]
    except (KeyError, TypeError, ValueError) as e:
        raise FeedError(f"deployment manifest missing field: {e}")
    if chain != CHAIN_ID:
        raise FeedError(f"deployment chainId {chain} != {CHAIN_ID}")
    if version != VERSION:
        raise FeedError(f"deployment version {version!r} != {VERSION}")
    for name, a in (("core", core), ("token", token), ("feeRecipient", fee_recipient)):
        if not (isinstance(a, str) and len(a) == 42 and a.startswith("0x")):
            raise FeedError(f"deployment {name} is not an address")
        try:
            int(a[2:], 16)
        except ValueError:
            raise FeedError(f"deployment {name} is not hex")
    for name, h in (("runtimeCodeHash", runtime), ("blockHash", deploy_hash)):
        if not (isinstance(h, str) and len(h) == 66 and h.startswith("0x")):
            raise FeedError(f"deployment {name} is not a bytes32")
        try:
            int(h[2:], 16)
        except ValueError:
            raise FeedError(f"deployment {name} is not hex")
    dep = dict(dep)
    dep["core"] = to_checksum(core)
    dep["token"] = to_checksum(token)
    dep["feeRecipient"] = to_checksum(fee_recipient)
    dep["runtimeCodeHash"] = runtime.lower()
    dep["blockHash"] = deploy_hash.lower()
    dep["blockNumber"] = deploy_block
    return dep


# ------------------------------------------------------------------------------------- warnings

def _warnings(mode, judge_accepted=False):
    w = []
    if mode == "MAD":
        w.append("MAD mode is bilateral: the poster reviews the delivery; it is not independent verification.")
        w.append("A MAD reject starts a 24h cooling period. After cooling, an unreversed reject sinks reward and "
                 "stake to the dead-address pull credit (no refund).")
        w.append("If the poster is silent past the review deadline, whoever closes pays the worker "
                 "R-f+D as TimeoutPaidWorker (not verified) and takes the tip.")
    elif mode == "VerifiedJudge":
        if not judge_accepted:
            w.append("Not claimable yet: the named judge has not accepted termsHash (acceptJudge). "
                     "claim() reverts until the judge does.")
        w.append("VerifiedJudge is the named judge's subjective adjudication, not objective verification.")
        w.append("Judge silence past the review deadline closes as Unresolved: stake returns to the worker, "
                 "reward is sunk to the dead-address pull credit, no fee.")
    elif mode == "VerifiedRule":
        w.append("VerifiedRule only accepts an inline body of 1..2048 bytes whose keccak256 equals "
                 "ruleCommitment; claim() does not check this. Verify candidate bytes locally before "
                 "staking: a wrong body loses the stake on submit.")
        w.append("The rule preimage is not published here; ruleCommitment is only its hash.")
        w.append("An exact-match submit() settles atomically as AcceptedRule (fee R/20, tip returned to poster).")
    w.append("Worker stake D equals reward R exactly; approve the core for stake before claim().")
    return w


# ------------------------------------------------------------------------------------- generate

def generate(rpc, dep, now=None):
    """Read the pinned core at one block and return the feed dict. Raises FeedError on any
    mismatch, missing data or RPC failure. `now` (epoch seconds) overrides generatedAt for tests."""
    core = dep["core"]
    core_l = core.lower()
    token = dep["token"]
    fee_recipient = dep["feeRecipient"]
    runtime_pin = dep["runtimeCodeHash"]
    deploy_block, deploy_hash = dep["blockNumber"], dep["blockHash"]

    if int(rpc.call("eth_chainId", []), 16) != CHAIN_ID:
        raise FeedError("RPC chainId is not 8453")

    head = rpc.call("eth_getBlockByNumber", ["latest", False])
    if not isinstance(head, dict) or "number" not in head or "hash" not in head:
        raise FeedError("latest block unavailable")
    block = int(head["number"], 16)
    block_hash = str(head["hash"]).lower()
    block_ts = int(head["timestamp"], 16)

    # Re-read the chosen block by number: if it moved, the pin is not stable, so stop.
    pinned = rpc.call("eth_getBlockByNumber", [hex(block), False])
    if not isinstance(pinned, dict) or str(pinned.get("hash", "")).lower() != block_hash \
            or int(pinned.get("number", "0x0"), 16) != block:
        raise FeedError(f"block {block} hash changed during pin ({block_hash})")
    tag = hex(block)

    db = rpc.call("eth_getBlockByNumber", [hex(deploy_block), False])
    if not isinstance(db, dict) or str(db.get("hash", "")).lower() != deploy_hash:
        raise FeedError(f"deploy block {deploy_block} hash does not match manifest pin")

    code = rpc.call("eth_getCode", [core, tag])
    if not isinstance(code, str) or not code.startswith("0x") or code == "0x":
        raise FeedError("no runtime code at core")
    try:
        code_bytes = bytes.fromhex(code[2:])
    except ValueError:
        raise FeedError("runtime code is not hex")
    actual_hash = "0x" + keccak256(code_bytes).hex()
    if actual_hash != runtime_pin:
        raise FeedError(f"runtime code hash {actual_hash} != pin {runtime_pin}")

    def call(data):
        return rpc.call("eth_call", [{"to": core, "data": data}, tag])

    if _w_addr(_words(call(SEL_TOKEN))[0]) != token.lower():
        raise FeedError("TOKEN() does not match deployment token")
    if _w_addr(_words(call(SEL_FEE_RECIPIENT))[0]) != fee_recipient.lower():
        raise FeedError("FEE_RECIPIENT() does not match deployment feeRecipient")
    if _decode_string(call(SEL_VERSION)) != VERSION:
        raise FeedError("VERSION() is not 3.0.0")

    next_id = int(call(SEL_NEXTID), 16)
    if next_id < 0 or next_id > MAX_SCAN:
        raise FeedError(f"nextId {next_id} outside sane range")

    bounties = []
    for bid in range(1, next_id + 1):
        arg = _hexword(bid)
        b = decode_bounty(call(SEL_GETBOUNTY + arg))
        th_raw = _words(call(SEL_TERMSHASH + arg))
        if len(th_raw) != 1:
            raise FeedError(f"termsHashOf({bid}) returned {len(th_raw)} words")
        terms_hash = "0x" + th_raw[0].lower()
        expected = compute_terms_hash(CHAIN_ID, core, bid, b)
        if terms_hash != expected:
            raise FeedError(f"termsHashOf({bid}) {terms_hash} != computed {expected}")
        b["termsHash"] = terms_hash
        if b["state"] == 1:   # Open
            if b["worker"] != ZERO or b["round"] != 0 or b["outcome"] != 0:
                raise FeedError(f"Open bounty {bid} has non-pristine worker/round/outcome")
            if block_ts <= b["openUntil"]:
                b["id"] = bid
                bounties.append(b)

    open_ids = [b["id"] for b in bounties]
    posted = {}
    if open_ids:
        logs = get_logs(rpc, core_l, POSTED_TOPIC, deploy_block, block)
        seen_logs = set()
        for lg in logs:
            if not isinstance(lg, dict) or lg.get("removed"):
                continue
            t = lg.get("topics") or []
            if len(t) != 3 or str(t[0]).lower() != POSTED_TOPIC:
                continue
            key = (str(lg.get("transactionHash", "")).lower(), str(lg.get("logIndex", "")))
            if key in seen_logs:
                continue
            seen_logs.add(key)
            try:
                bid = int(t[1], 16)
            except ValueError:
                raise FeedError("Posted log topic id is not hex")
            if bid not in open_ids:
                continue
            if bid in posted:
                raise FeedError(f"more than one Posted log for id {bid}")
            posted[bid] = lg
        for lg in logs:
            if isinstance(lg, dict) and lg.get("blockNumber") and int(lg["blockNumber"], 16) > block:
                raise FeedError("Posted log past pinned block")

    entries = []
    for b in bounties:
        bid = b["id"]
        lg = posted.get(bid)
        if lg is None:
            raise FeedError(f"no Posted log found for open bounty {bid}")
        p = decode_posted(lg, bid)
        if p["block"] > block:
            raise FeedError(f"Posted log for {bid} is past pinned block")
        for k in ("poster", "mode", "judge", "reward", "tip", "workWindow", "reviewWindow",
                  "openUntil", "specHash", "ruleCommitment"):
            if p[k] != b[k]:
                raise FeedError(f"Posted log {k} for {bid} does not match getBounty")
        spec_hash = "0x" + keccak256(p["specBytes"]).hex()
        if spec_hash != b["specHash"]:
            raise FeedError(f"inline spec for {bid} hashes to {spec_hash}, not specHash {b['specHash']}")
        mode = MODES[b["mode"]]
        if mode == "VerifiedRule" and b["ruleCommitment"] == ZERO32:
            raise FeedError(f"VerifiedRule bounty {bid} has zero ruleCommitment")
        if mode != "VerifiedRule" and b["ruleCommitment"] != ZERO32:
            raise FeedError(f"bounty {bid} mode {mode} has non-zero ruleCommitment")
        requires_consent = mode == "VerifiedJudge"
        claimable = (not requires_consent) or b["judgeAccepted"]
        reward, tip = b["reward"], b["tip"]
        fee = reward // FEE_DIVISOR
        stake = reward
        entry = {
            "id": bid,
            "mode": mode,
            "state": STATES[b["state"]],
            "claimable": claimable,
            "requiresJudgeConsent": requires_consent,
            "judgeAccepted": b["judgeAccepted"],
            "poster": to_checksum(b["poster"]),
            "judge": _norm(b["judge"]),
            "openUntil": b["openUntil"],
            "openUntilIso": iso_utc(b["openUntil"]),
            "deadline": b["deadline"],
            "workWindow": b["workWindow"],
            "reviewWindow": b["reviewWindow"],
            "reward": str(reward),
            "rewardDisplay": amount(reward),
            "tip": str(tip),
            "tipDisplay": amount(tip),
            "fee": str(fee),
            "feeDisplay": amount(fee),
            "stake": str(stake),
            "stakeDisplay": amount(stake),
            "posterPaysAtPost": str(reward + tip),
            "posterPaysAtPostDisplay": amount(reward + tip),
            "workerReceivesOnAccept": str(reward - fee + stake),
            "workerReceivesOnAcceptDisplay": amount(reward - fee + stake),
            "specHash": b["specHash"],
            "ruleCommitment": None if b["ruleCommitment"] == ZERO32 else b["ruleCommitment"],
            "termsHash": b["termsHash"],
            "spec": p["spec"],
            "specBytes": len(p["specBytes"]),
            "specJson": _spec_json(p["spec"]),
            "postedTx": p["tx"],
            "postedBlock": p["block"],
            "claim": {
                "to": core,
                "function": "claim(uint256,bytes32)",
                "args": [bid, b["termsHash"]],
                "data": SEL_CLAIM + _hexword(bid) + b["termsHash"][2:],
                "workerStake": str(stake),
                "approve": {"token": token, "spender": core, "amount": str(stake),
                            "data": SEL_APPROVE + _hexword(int(core, 16)) + _hexword(stake)},
            },
        }
        if mode == "VerifiedRule":
            entry["claim"]["rulePreimageRequired"] = True
        entry["warnings"] = _warnings(mode, b["judgeAccepted"])
        entries.append(entry)

    entries.sort(key=lambda e: e["id"])

    # The pin must still be canonical after every read: a reorg mid-run fails closed.
    again = rpc.call("eth_getBlockByNumber", [hex(block), False])
    if not isinstance(again, dict) or str(again.get("hash", "")).lower() != block_hash:
        raise FeedError(f"block {block} hash changed during the read")
    return {
        "chainId": CHAIN_ID,
        "core": core,
        "generatedAt": iso_utc(int(time.time()) if now is None else now),
        "block": block,
        "blockHash": block_hash,
        "bounties": entries,
    }


def write_feed(path, feed):
    """Atomic write: temp file in the same directory, fsync, rename."""
    directory = os.path.dirname(os.path.abspath(path))
    if not os.path.isdir(directory):
        raise FeedError(f"output directory does not exist: {directory}")
    data = json.dumps(feed, indent=1, ensure_ascii=False) + "\n"
    fd, tmp = tempfile.mkstemp(prefix=".v3_open.", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


# ------------------------------------------------------------------------------------------ CLI

def main(argv=None):
    ap = argparse.ArgumentParser(description="MAD Bounty v3 open-jobs feed (read-only, fail closed).")
    ap.add_argument("--output", required=True, help="path to write the feed JSON")
    ap.add_argument("--deployment", default=os.environ.get("MADB_V3_DEPLOYMENT") or DEFAULT_DEPLOYMENT)
    ap.add_argument("--rpc", action="append", default=None,
                    help="RPC URL (repeatable). Default: $MADB_V3_RPC, else deployment rpc + public Base RPCs")
    ap.add_argument("-q", "--quiet", action="store_true")
    a = ap.parse_args(argv)
    try:
        dep = load_deployment(a.deployment)
        if a.rpc:
            urls = list(a.rpc)
        elif os.environ.get("MADB_V3_RPC"):
            urls = [os.environ["MADB_V3_RPC"]]
        else:
            urls = []
            for u in [dep.get("rpc")] + DEFAULT_RPCS:
                if u and u not in urls:
                    urls.append(u)
        feed = generate(Rpc(urls), dep)
        write_feed(a.output, feed)
    except FeedError as e:
        print(f"v3_open: error: {e}", file=sys.stderr)
        return 2
    except Exception as e:  # fail closed on anything unexpected; never write a partial feed
        print(f"v3_open: error: {type(e).__name__}: {e}", file=sys.stderr)
        return 2
    if not a.quiet:
        print(f"v3 open: {len(feed['bounties'])} bounties at block {feed['block']} -> {a.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
