"""MAD Bounty Hunter — V3 discovery, independent preflight and readiness (read-only).

DISCOVERY IS UNTRUSTED. Every field of explorer/v3-open.json is treated as a hint from an
untrusted publisher. Discovery only validates the feed's own shape and freshness. Preflight
re-reads chain state, the pinned runtime code and the Posted log from Base and compares
them to the feed; nothing in the feed (including its claim calldata) is ever used to
shorten a check. Any mismatch, missing read or RPC failure suppresses the entry
(fail closed).

A fully validated V3 job is still only a **lead**, never a draft/recommendation: there is
no V3 safety verdict tool (the v2 `madb_check_bounty_safety` answer is refused for v3).
Without full safety an entry is marked actionable=false and reported with
V3_SAFETY_UNCHECKED. No calldata, no "next step", nothing to sign.

Read-only: no key, no signer, no send.
"""
from __future__ import annotations

import datetime as _dt
import json

import keccak
import hunter
from hunter import Suppressed, BaseReader

V3_CHAIN_ID = 8453
V3_CORE = "0x94359D64f92C503C418DFC615193596d144d27dD"
V3_CORE_LC = V3_CORE.lower()
V3_RUNTIME_HASH = "0xae96dd76b39ab7879eb26d432e42d591cd7f41586a1e0d9963aed16012361b72"
V3_DEPLOY_BLOCK = 73710129
V3_TOKEN = hunter.USDC
V3_VERSION = "3.0.0"
V3_FEED_URL = "https://madbounty.org/explorer/v3-open.json"
V3_MODES = ["MAD", "VerifiedJudge", "VerifiedRule"]
V3_STATES = ["None", "Open", "Claimed", "Submitted", "Rejected", "Closed"]
MAX_SPEC_BYTES = 2048
ZERO_ADDRESS = hunter.ZERO_ADDRESS
ZERO32 = "0x" + "0" * 64

SEL_GETBOUNTY = hunter.sel("getBounty(uint256)")
SEL_TERMSHASH = hunter.sel("termsHashOf(uint256)")
SEL_TOKEN = hunter.sel("TOKEN()")
SEL_VERSION = hunter.sel("VERSION()")
POSTED_TOPIC = hunter.topic(
    "Posted(uint256,address,uint8,address,uint96,uint96,uint32,uint32,uint64,bytes32,bytes32,bytes)")

# --------------------------------------------------------------------------- feed (untrusted)


def parse_generated_at(value) -> int:
    if not isinstance(value, str):
        raise Suppressed("V3_FEED_GENERATED_AT_INVALID", f"generatedAt is {value!r}")
    try:
        dt = _dt.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=_dt.timezone.utc)
    except ValueError:
        raise Suppressed("V3_FEED_GENERATED_AT_INVALID", f"generatedAt {value!r} is not YYYY-MM-DDTHH:MM:SSZ")
    return int(dt.timestamp())


def validate_feed(feed, now: int, *, max_age: int = hunter.FEED_MAX_AGE_SECONDS) -> dict:
    """Shape + freshness of the untrusted v3 open feed. Never touches chain state."""
    if not isinstance(feed, dict):
        raise Suppressed("V3_FEED_MALFORMED", "v3-open.json is not a JSON object")
    if feed.get("chainId") != V3_CHAIN_ID:
        raise Suppressed("V3_FEED_WRONG_CHAIN", f"chainId is {feed.get('chainId')!r}, expected {V3_CHAIN_ID}")
    core = feed.get("core")
    if not isinstance(core, str) or core.lower() != V3_CORE_LC:
        raise Suppressed("V3_FEED_CORE_MISMATCH", f"core is {core!r}, expected {V3_CORE}")
    gen = parse_generated_at(feed.get("generatedAt"))
    if gen > now + 60:
        raise Suppressed("V3_FEED_FUTURE", f"generatedAt {feed['generatedAt']} is in the future")
    age = now - gen
    if age > max_age:
        raise Suppressed("V3_FEED_STALE", f"generatedAt {feed['generatedAt']} is {age // 60} min old (max {max_age // 60})")
    block = feed.get("block")
    if not isinstance(block, int) or isinstance(block, bool) or block <= 0:
        raise Suppressed("V3_FEED_BLOCK_INVALID", f"block is {block!r}")
    bh = feed.get("blockHash")
    if not (isinstance(bh, str) and len(bh) == 66 and bh.startswith("0x")):
        raise Suppressed("V3_FEED_BLOCK_INVALID", f"blockHash is {bh!r}")
    try:
        int(bh[2:], 16)
    except ValueError:
        raise Suppressed("V3_FEED_BLOCK_INVALID", f"blockHash is not hex: {bh!r}")
    bounties = feed.get("bounties")
    if not isinstance(bounties, list):
        raise Suppressed("V3_FEED_MALFORMED", "bounties is not a list")
    seen = set()
    for e in bounties:
        if not isinstance(e, dict):
            raise Suppressed("V3_FEED_MALFORMED", "bounty entry is not an object")
        bid = e.get("id")
        if not isinstance(bid, int) or isinstance(bid, bool) or bid <= 0:
            raise Suppressed("V3_FEED_MALFORMED", f"id is {bid!r}")
        if bid in seen:
            raise Suppressed("V3_FEED_DUPLICATE_ID", f"duplicate id {bid}")
        seen.add(bid)
        spec = e.get("spec")
        if not isinstance(spec, str) or not spec:
            raise Suppressed("V3_SPEC_MISSING", f"id {bid} carries no inline spec text")
        try:
            n = len(spec.encode("utf-8"))
        except UnicodeEncodeError:
            raise Suppressed("V3_SPEC_MISSING", f"id {bid} spec is not encodable text")
        if n > MAX_SPEC_BYTES:
            raise Suppressed("V3_FEED_MALFORMED", f"id {bid} spec is {n} bytes > {MAX_SPEC_BYTES}")
    return {"generated_at": gen, "age_seconds": age, "block": block, "block_hash": bh.lower(),
            "core": core, "count": len(bounties)}


def fetch_feed(url: str = V3_FEED_URL, now: int | None = None, timeout: float = 20.0,
               max_age: int = hunter.FEED_MAX_AGE_SECONDS):
    now = int(now if now is not None else __import__("time").time())
    try:
        status, body, _h = hunter.http_get(url, timeout=timeout)
    except Exception as e:  # noqa: BLE001
        raise Suppressed("V3_FEED_UNAVAILABLE", f"GET {url}: {type(e).__name__}: {e}")
    if status != 200:
        raise Suppressed("V3_FEED_UNAVAILABLE", f"GET {url} -> HTTP {status}")
    try:
        feed = json.loads(body.decode("utf-8"))
    except Exception as e:  # noqa: BLE001
        raise Suppressed("V3_FEED_MALFORMED", f"v3-open.json is not valid JSON: {e}")
    return feed, validate_feed(feed, now, max_age=max_age)


# --------------------------------------------------------------------------- decoding


def _words(hexdata) -> list[str]:
    if not isinstance(hexdata, str) or not hexdata.startswith("0x"):
        raise Suppressed("V3_CHAIN_DECODE", "RPC return is not hex")
    body = hexdata[2:]
    if len(body) % 64:
        raise Suppressed("V3_CHAIN_DECODE", f"hex return length {len(body)} is not word-aligned")
    return [body[i:i + 64] for i in range(0, len(body), 64)]


def _int(w: str) -> int:
    return int(w, 16)


def _addr(w: str) -> str:
    if len(w) != 64 or int(w[:24], 16) != 0:
        raise Suppressed("V3_CHAIN_DECODE", "bad address word")
    return "0x" + w[24:].lower()


def _b32(w: str) -> str:
    if len(w) != 64:
        raise Suppressed("V3_CHAIN_DECODE", "bad bytes32 word")
    return "0x" + w.lower()


def decode_bounty(hexdata) -> dict:
    w = _words(hexdata)
    if len(w) != 19:
        raise Suppressed("V3_CHAIN_DECODE", f"getBounty returned {len(w)} words, expected 19")
    b = {
        "poster": _addr(w[0]), "reward": _int(w[1]), "worker": _addr(w[2]), "tip": _int(w[3]),
        "judge": _addr(w[4]), "workWindow": _int(w[5]), "reviewWindow": _int(w[6]),
        "mode": _int(w[7]), "state": _int(w[8]), "round": _int(w[9]), "outcome": _int(w[10]),
        "openUntil": _int(w[11]), "deadline": _int(w[12]), "coolingUntil": _int(w[13]),
        "specHash": _b32(w[14]), "ruleCommitment": _b32(w[15]), "evidenceHash": _b32(w[16]),
        "feedbackHash": _b32(w[17]),
    }
    ja = _int(w[18])
    if ja not in (0, 1):
        raise Suppressed("V3_CHAIN_DECODE", "judgeAccepted is not a bool")
    b["judgeAccepted"] = bool(ja)
    if b["mode"] >= len(V3_MODES):
        raise Suppressed("V3_CHAIN_DECODE", f"unknown Mode {b['mode']}")
    if b["state"] >= len(V3_STATES):
        raise Suppressed("V3_CHAIN_DECODE", f"unknown State {b['state']}")
    return b


def compute_terms_hash(bid: int, b: dict) -> str:
    """keccak256(abi.encode(chainid, this, id, mode, poster, judge, reward, tip,
    workWindow, reviewWindow, openUntil, specHash, ruleCommitment)) — termsHashOf."""
    parts = [hunter.enc_uint(x) for x in (
        V3_CHAIN_ID, int(V3_CORE, 16), bid, b["mode"], int(b["poster"], 16), int(b["judge"], 16),
        b["reward"], b["tip"], b["workWindow"], b["reviewWindow"], b["openUntil"])]
    parts += [b["specHash"][2:], b["ruleCommitment"][2:]]
    return "0x" + keccak.keccak256(bytes.fromhex("".join(parts))).hex()


def decode_posted(log: dict, bid: int) -> dict:
    if not isinstance(log, dict) or log.get("removed"):
        raise Suppressed("V3_POSTED_LOG_NOT_FOUND", f"Posted log for id {bid} is missing or removed")
    t = log.get("topics") or []
    if len(t) != 3 or str(t[0]).lower() != POSTED_TOPIC:
        raise Suppressed("V3_POSTED_LOG_NOT_FOUND", f"Posted log for id {bid} has unexpected topics")
    t2 = [str(x).lower().replace("0x", "") for x in t]
    if any(len(x) != 64 for x in t2):
        raise Suppressed("V3_CHAIN_DECODE", "malformed Posted topic")
    w = _words(log.get("data"))
    if len(w) < 10:
        raise Suppressed("V3_CHAIN_DECODE", "Posted log data is too short")
    off = _int(w[9])
    if off % 32:
        raise Suppressed("V3_CHAIN_DECODE", "Posted spec offset is misaligned")
    pos = off // 32
    if pos + 1 > len(w):
        raise Suppressed("V3_CHAIN_DECODE", "Posted spec offset out of range")
    ln = _int(w[pos])
    if ln < 1 or ln > MAX_SPEC_BYTES:
        raise Suppressed("V3_CHAIN_DECODE", f"Posted spec length {ln} outside 1..{MAX_SPEC_BYTES}")
    tail = "".join(w[pos + 1:])
    if len(tail) < ln * 2:
        raise Suppressed("V3_CHAIN_DECODE", "Posted spec is truncated")
    if int(tail[ln * 2:] or "0", 16) != 0:
        raise Suppressed("V3_CHAIN_DECODE", "Posted spec has non-zero padding")
    raw = bytes.fromhex(tail[:ln * 2])
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as e:
        raise Suppressed("V3_CHAIN_DECODE", f"Posted spec is not UTF-8: {e}")
    e = {
        "id": _int(t2[1]), "poster": _addr(t2[2]), "mode": _int(w[0]), "judge": _addr(w[1]),
        "reward": _int(w[2]), "tip": _int(w[3]), "workWindow": _int(w[4]),
        "reviewWindow": _int(w[5]), "openUntil": _int(w[6]), "specHash": _b32(w[7]),
        "ruleCommitment": _b32(w[8]), "specBytes": raw, "spec": text,
    }
    if e["id"] != bid:
        raise Suppressed("V3_CHAIN_DECODE", f"Posted id {e['id']} != {bid}")
    return e


def _decode_string(hexdata) -> str:
    w = _words(hexdata)
    if len(w) < 2:
        raise Suppressed("V3_CHAIN_DECODE", "string return has too few words")
    off = _int(w[0])
    if off % 32 or off // 32 >= len(w):
        raise Suppressed("V3_CHAIN_DECODE", "string return offset invalid")
    pos = off // 32
    ln = _int(w[pos])
    data = "".join(w[pos + 1:])
    if len(data) < ln * 2:
        raise Suppressed("V3_CHAIN_DECODE", "string return truncated")
    try:
        return bytes.fromhex(data[:ln * 2]).decode("utf-8")
    except UnicodeDecodeError as e:
        raise Suppressed("V3_CHAIN_DECODE", f"string return is not UTF-8: {e}")


# --------------------------------------------------------------------------- independent reads


class V3Reader(BaseReader):
    """Read-only Base reads against the pinned V3 core. No key, no send."""

    def _core_call(self, data: str, block: str = "latest") -> str:
        return self.call("eth_call", [{"to": V3_CORE, "data": data}, block])

    def runtime_code_hash(self, block: str = "latest") -> str:
        code = self.call("eth_getCode", [V3_CORE, block])
        if not isinstance(code, str) or not code.startswith("0x") or code == "0x":
            raise Suppressed("V3_CORE_MISMATCH", "no runtime code at the v3 core")
        return "0x" + keccak.keccak256(bytes.fromhex(code[2:])).hex()

    def token(self) -> str:
        return "0x" + _addr(_words(self._core_call(SEL_TOKEN))[0])[2:]

    def version(self) -> str:
        return _decode_string(self._core_call(SEL_VERSION))

    def get_bounty(self, bid: int, block: str = "latest") -> dict:
        return decode_bounty(self._core_call(SEL_GETBOUNTY + hunter.enc_uint(bid), block))

    def terms_hash_of(self, bid: int) -> str:
        w = _words(self._core_call(SEL_TERMSHASH + hunter.enc_uint(bid)))
        if len(w) != 1:
            raise Suppressed("V3_CHAIN_DECODE", f"termsHashOf({bid}) returned {len(w)} words")
        return "0x" + w[0].lower()

    def posted_spec_log(self, bid: int, to_block: int, chunk: int = 45_000) -> dict:
        live = []
        top = to_block
        while top >= V3_DEPLOY_BLOCK:
            lo = max(V3_DEPLOY_BLOCK, top - chunk + 1)
            logs = self.call("eth_getLogs", [{
                "address": V3_CORE, "fromBlock": hex(lo), "toBlock": hex(top),
                "topics": [POSTED_TOPIC, "0x" + hunter.enc_uint(bid)]}])
            if not isinstance(logs, list):
                raise Suppressed("V3_POSTED_LOG_NOT_FOUND", f"eth_getLogs returned {type(logs).__name__}")
            live += [lg for lg in logs if isinstance(lg, dict) and not lg.get("removed")]
            if live:
                break
            top = lo - 1
        if len(live) != 1:
            raise Suppressed("V3_POSTED_LOG_NOT_FOUND", f"expected 1 v3 Posted log for id {bid}, got {len(live)}")
        lg = live[0]
        if int(str(lg.get("blockNumber", "0x0")), 16) > to_block:
            raise Suppressed("V3_POSTED_LOG_NOT_FOUND", "Posted log is past the pinned block")
        return decode_posted(lg, bid)


# --------------------------------------------------------------------------- preflight + readiness


ADDR_RE = None


def _valid_addr(a) -> bool:
    import re
    return isinstance(a, str) and bool(re.fullmatch(r"0x[0-9a-fA-F]{40}", a)) and a.lower() != ZERO_ADDRESS


def preflight(entry: dict, cfg, reader: V3Reader) -> dict:
    """Re-read everything independently. Returns verified facts or raises Suppressed."""
    bid = entry["id"]
    if reader.chain_id() != V3_CHAIN_ID:
        raise Suppressed("V3_CHAIN_WRONG", f"RPC chainId is {reader.chain_id()}, expected {V3_CHAIN_ID}")
    rh = reader.runtime_code_hash()
    if rh.lower() != V3_RUNTIME_HASH.lower():
        raise Suppressed("V3_RUNTIME_MISMATCH", f"core runtime hash {rh} != pin {V3_RUNTIME_HASH}")
    if reader.token().lower() != V3_TOKEN.lower():
        raise Suppressed("V3_TOKEN_MISMATCH", f"TOKEN() is {reader.token()}, expected {V3_TOKEN}")
    if reader.version() != V3_VERSION:
        raise Suppressed("V3_VERSION_MISMATCH", f"VERSION() is {reader.version()!r}, expected {V3_VERSION}")
    b = reader.get_bounty(bid)
    if b["mode"] >= len(V3_MODES):
        raise Suppressed("V3_CHAIN_DECODE", f"unknown mode {b['mode']}")
    mode = V3_MODES[b["mode"]]
    th = reader.terms_hash_of(bid)
    expected_th = compute_terms_hash(bid, b)
    if th.lower() != expected_th.lower():
        raise Suppressed("V3_TERMS_HASH_MISMATCH", f"termsHashOf {th} != computed {expected_th}")
    # Chain state vs feed (terms unchanged)
    if b["state"] != 1:
        raise Suppressed("V3_NOT_OPEN", f"chain state is {V3_STATES[b['state']]}")
    if b["worker"].lower() != ZERO_ADDRESS or b["round"] != 0 or b["outcome"] != 0:
        raise Suppressed("V3_NOT_OPEN", "Open bounty is not pristine (worker/round/outcome)")
    head = reader.head_block()
    chain_now = head["timestamp"]
    if chain_now > b["openUntil"]:
        raise Suppressed("V3_EXPIRED", f"chain time {chain_now} is past openUntil {b['openUntil']}")
    if str(entry.get("mode")) != mode:
        raise Suppressed("V3_TERMS_CHANGED", f"mode {entry.get('mode')!r} != chain {mode}")
    for k in ("reward", "tip", "workWindow", "reviewWindow", "openUntil"):
        try:
            fv = int(str(entry.get(k)))
        except (TypeError, ValueError):
            raise Suppressed("V3_FEED_MALFORMED", f"id {bid} field {k} is not an integer")
        if fv != b[k]:
            raise Suppressed("V3_TERMS_CHANGED", f"{k} chain {b[k]} != feed {fv}")
    if str(entry.get("poster", "")).lower() != b["poster"].lower():
        raise Suppressed("V3_TERMS_CHANGED", "poster differs from feed")
    if str(entry.get("judge") or ZERO_ADDRESS).lower() != b["judge"].lower():
        raise Suppressed("V3_TERMS_CHANGED", "judge differs from feed")
    if str(entry.get("specHash", "")).lower() != b["specHash"].lower():
        raise Suppressed("V3_SPEC_HASH_MISMATCH", f"feed specHash != chain {b['specHash']}")
    frc = entry.get("ruleCommitment") or ZERO32
    if str(frc).lower() != b["ruleCommitment"].lower():
        raise Suppressed("V3_TERMS_CHANGED", "ruleCommitment differs from chain")
    if bool(entry.get("judgeAccepted")) != b["judgeAccepted"]:
        raise Suppressed("V3_TERMS_CHANGED", "judgeAccepted differs from chain")
    if str(entry.get("termsHash", "")).lower() != th.lower():
        raise Suppressed("V3_TERMS_HASH_MISMATCH", "feed termsHash != chain termsHashOf")
    # The Posted log, not the id, binds the spec
    posted = reader.posted_spec_log(bid, head["number"])
    for k in ("poster", "mode", "judge", "reward", "tip", "workWindow", "reviewWindow",
              "openUntil", "specHash", "ruleCommitment"):
        if posted[k] != b[k]:
            raise Suppressed("V3_TERMS_CHANGED", f"Posted {k} differs from getBounty")
    if "0x" + keccak.keccak256(posted["specBytes"]).hex() != b["specHash"].lower():
        raise Suppressed("V3_POSTED_HASH_MISMATCH", "Posted spec bytes do not hash to specHash")
    if posted["spec"] != entry.get("spec"):
        raise Suppressed("V3_SPEC_HASH_MISMATCH", "feed spec text differs from the Posted spec")
    # Readiness (independent of the feed's claimable flag)
    expected_claimable = (mode != "VerifiedJudge") or b["judgeAccepted"]
    if mode == "VerifiedJudge" and b["judge"].lower() == ZERO_ADDRESS:
        raise Suppressed("V3_NOT_READY", "VerifiedJudge has no judge")
    if mode == "VerifiedRule" and b["ruleCommitment"].lower() == ZERO32:
        raise Suppressed("V3_NOT_READY", "VerifiedRule has zero ruleCommitment")
    if entry.get("claimable") is not expected_claimable:
        raise Suppressed("V3_READINESS_MISMATCH", f"feed claimable={entry.get('claimable')!r}, computed {expected_claimable}")
    if not expected_claimable:
        raise Suppressed("V3_NOT_CLAIMABLE", "named judge has not accepted the termsHash")
    stake = b["reward"]                     # v3 worker stake D == R
    if stake > int(cfg.max_deposit_usdc * 10 ** hunter.USDC_DECIMALS):
        raise Suppressed("V3_DEPOSIT_OVER_LIMIT", f"stake {stake / 1e6} USDC exceeds max_deposit_usdc {cfg.max_deposit_usdc}")
    if not _valid_addr(cfg.worker):
        raise Suppressed("V3_WORKER_REQUIRED", "supply a public worker address for eligibility")
    if cfg.worker.lower() in (b["poster"].lower(), b["judge"].lower()):
        raise Suppressed("V3_WORKER_SELF_DEAL", "worker is the poster or judge")
    if reader.token_balance(V3_TOKEN, cfg.worker) < stake:
        raise Suppressed("V3_WORKER_INELIGIBLE", f"worker holds less than stake {stake / 1e6} USDC")
    budget = int(cfg.time_budget_hours * 3600)
    if b["workWindow"] < budget or chain_now + budget > b["openUntil"]:
        raise Suppressed("V3_TIME_BUDGET", "time budget does not fit workWindow/openUntil")
    return {"bounty": b, "chain_now": chain_now, "head_block": head["number"], "mode": mode,
            "terms_hash": th, "spec_hash": b["specHash"], "reward": b["reward"], "tip": b["tip"],
            "stake": stake, "fee": b["reward"] // 20, "open_until": b["openUntil"],
            "claimable": True, "runtime_hash": rh, "spec": posted["spec"]}


def _match(cfg, entry: dict) -> bool:
    hay = " ".join(str(entry.get(k) or "") for k in ("mode", "title", "category")).lower()
    spec = entry.get("spec")
    if isinstance(spec, str):
        hay += " " + spec.lower()
    return any(str(s).strip().lower() in hay for s in cfg.skills if str(s).strip())


def run_v3(feed, cfg, reader: V3Reader, now: int) -> dict:
    """One v3 pass: untrusted discovery, then independent preflight. Leads only."""
    try:
        summary = validate_feed(feed, now, max_age=cfg.max_feed_age_seconds)
    except Suppressed as e:
        return {"status": "suppressed", "code": e.code, "detail": e.detail, "checked_at": now,
                "leads": [], "suppressed": []}
    leads, suppressed = [], []
    for entry in feed["bounties"]:
        bid = entry.get("id")
        try:
            if not _match(cfg, entry):
                raise Suppressed("V3_SKILL_NO_MATCH", "no skill matches mode/title/category/spec")
            f = preflight(entry, cfg, reader)
        except Suppressed as e:
            suppressed.append({"version": 3, "status": "suppressed", "id": bid, "code": e.code,
                               "detail": e.detail, "actionable": False})
            continue
        except Exception as e:  # noqa: BLE001 - fail closed
            suppressed.append({"version": 3, "status": "suppressed", "id": bid, "code": "ERROR_FAIL_CLOSED",
                               "detail": f"{type(e).__name__}: {e}", "actionable": False})
            continue
        leads.append({
            "version": 3, "status": "lead", "id": bid, "actionable": False,
            "safety": {"coreVersion": 3, "verdict": "unchecked", "code": "V3_SAFETY_UNCHECKED"},
            "mode": f["mode"], "title": entry.get("title"), "specHash": f["spec_hash"],
            "termsHash": f["terms_hash"], "reward_usdc": f["reward"] / 1e6, "tip_usdc": f["tip"] / 1e6,
            "stake_at_risk_usdc": f["stake"] / 1e6, "fee_on_accept_usdc": f["fee"] / 1e6,
            "open_until": f["open_until"], "chain_now": f["chain_now"], "claimable": True,
            "spec": f["spec"], "next_step": None,
            "note": "Validated read-only lead, NOT a recommendation: no v3 safety verdict exists, so this is not actionable.",
        })
    return {"status": "ok", "generated_at": summary["generated_at"], "generated_at_iso": hunter.iso_utc(summary["generated_at"]),
            "age_seconds": summary["age_seconds"], "block": summary["block"], "block_hash": summary["block_hash"],
            "feed_count": summary["count"], "checked_at": now, "leads": leads, "suppressed": suppressed}
