#!/usr/bin/env python3
"""v3 open-jobs feed (explorer/v3_open.py) against synthetic pinned-chain fixtures.

The fake RPC below serves the exact wire shapes Base returns: getBounty (19 static words),
termsHashOf (1 word), nextId, TOKEN, FEE_RECIPIENT, VERSION (ABI string), eth_getCode,
eth_getBlockByNumber and eth_getLogs with a v3 Posted log. No network is touched.
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
import v3_open as v3  # noqa: E402
from keccak import keccak256, to_checksum  # noqa: E402

CORE = "0x94359D64f92C503C418DFC615193596d144d27dD"
TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
FEE = "0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409"
POSTER = "0x" + "11" * 20
JUDGE = "0x" + "22" * 20
ZERO = v3.ZERO
ZERO32 = v3.ZERO32
DEPLOY_BLOCK = 73710129
DEPLOY_HASH = "0x" + "4f" * 32
RUNTIME_HASH = "0x" + "ae" * 32
CODE_HEX = "0x6001600055"          # arbitrary runtime; hash is pinned per fixture
HEAD = 73720000
HEAD_HASH = "0x" + "ab" * 32
HEAD_TS = 1_800_000_000


def w(n):
    return f"{n:064x}"


def wa(a):
    return "0" * 24 + a.lower().replace("0x", "")


def enc_string(s):
    b = s.encode()
    pad = (32 - len(b) % 32) % 32
    return "0x" + w(32) + w(len(b)) + (b + b"\0" * pad).hex()


def enc_bytes(b):
    pad = (32 - len(b) % 32) % 32
    return w(len(b)) + (b + b"\0" * pad).hex()


def enc_getbounty(b):
    words = [wa(b["poster"]), w(b["reward"]), wa(b["worker"]), w(b["tip"]), wa(b["judge"]),
             w(b["workWindow"]), w(b["reviewWindow"]), w(b["mode"]), w(b["state"]), w(b["round"]),
             w(b["outcome"]), w(b["openUntil"]), w(b["deadline"]), w(b["coolingUntil"]),
             b["specHash"][2:], b["ruleCommitment"][2:], b["evidenceHash"][2:], b["feedbackHash"][2:],
             w(1 if b["judgeAccepted"] else 0)]
    return "0x" + "".join(words)


def enc_posted_log(bid, b, spec, block=DEPLOY_BLOCK, tx="0x" + "cc" * 32, log_index=0, removed=False):
    head = "".join([w(b["mode"]), wa(b["judge"]), w(b["reward"]), w(b["tip"]), w(b["workWindow"]),
                    w(b["reviewWindow"]), w(b["openUntil"]), b["specHash"][2:], b["ruleCommitment"][2:],
                    w(10 * 32)])
    return {"blockNumber": hex(block), "transactionHash": tx, "logIndex": hex(log_index),
            "removed": removed, "topics": [v3.POSTED_TOPIC, "0x" + w(bid), "0x" + wa(b["poster"])],
            "data": "0x" + head + enc_bytes(spec)}


class FakeRpc:
    """Serves one pinned snapshot; `faults` lets a test break one response."""

    def __init__(self, state):
        self.s = state
        self.calls = []
        self.chain_id = state.get("chainId", 8453)
        self.head_hash_reads = 0

    def call(self, method, params):
        self.calls.append((method, params))
        s = self.s
        if method == "eth_chainId":
            return hex(self.chain_id)
        if method == "eth_getBlockByNumber":
            num = int(params[0], 16) if params[0] != "latest" else s["block"]
            if num == DEPLOY_BLOCK and DEPLOY_BLOCK != s["block"]:
                h = "0x" + "00" * 32 if s.get("deploy_hash_override") else DEPLOY_HASH
                return {"number": hex(DEPLOY_BLOCK), "hash": h, "timestamp": hex(HEAD_TS - 10**6)}
            if num == s["block"]:
                self.head_hash_reads += 1
                h = s.get("block_hash_seq")
                if h:
                    return {"number": hex(num), "hash": h[min(self.head_hash_reads - 1, len(h) - 1)],
                            "timestamp": hex(HEAD_TS)}
                return {"number": hex(num), "hash": s["block_hash"], "timestamp": hex(HEAD_TS)}
            return None
        if method == "eth_getCode":
            return s["code"]
        if method == "eth_call":
            data = params[0]["data"]
            if params[0]["to"].lower() != CORE.lower():
                raise AssertionError("eth_call to unexpected target")
            sel, arg = data[:10], data[10:]
            if sel == v3.SEL_TOKEN:
                return "0x" + wa(s.get("token", TOKEN))
            if sel == v3.SEL_FEE_RECIPIENT:
                return "0x" + wa(s.get("fee_recipient", FEE))
            if sel == v3.SEL_VERSION:
                return enc_string(s.get("version", "3.0.0"))
            if sel == v3.SEL_NEXTID:
                return "0x" + w(max(s["bounties"] or {0: None}) + 1)
            bid = int(arg[:64], 16)
            b = s["bounties"].get(bid)
            if b is None:
                # never-posted id: the zero struct, state None
                b = {"poster": ZERO, "reward": 0, "worker": ZERO, "tip": 0, "judge": ZERO,
                     "workWindow": 0, "reviewWindow": 0, "mode": 0, "state": 0, "round": 0,
                     "outcome": 0, "openUntil": 0, "deadline": 0, "coolingUntil": 0,
                     "specHash": ZERO32, "ruleCommitment": ZERO32, "evidenceHash": ZERO32,
                     "feedbackHash": ZERO32, "judgeAccepted": False}
            if sel == v3.SEL_GETBOUNTY:
                return enc_getbounty(b)
            if sel == v3.SEL_TERMSHASH:
                return "0x" + b.get("termsHash", v3.compute_terms_hash(8453, CORE, bid, b))[2:]
            raise AssertionError(f"unknown selector {sel}")
        if method == "eth_getLogs":
            return list(s["logs"])
        raise AssertionError(f"unexpected RPC method {method}")


def make_bounty(ts=HEAD_TS, **kw):
    spec = kw.pop("spec", b'{"title":"Fix the docs"}')
    b = {
        "poster": POSTER, "reward": 2_000_000, "worker": ZERO, "tip": 100_000, "judge": ZERO,
        "workWindow": 86400, "reviewWindow": 172800, "mode": 0, "state": 1, "round": 0, "outcome": 0,
        "openUntil": ts + 3600, "deadline": ts + 3600, "coolingUntil": 0,
        "specHash": "0x" + keccak256(spec).hex(), "ruleCommitment": ZERO32, "evidenceHash": ZERO32,
        "feedbackHash": ZERO32, "judgeAccepted": False, "spec": spec,
    }
    b.update(kw)
    return b


def make_state(bounties=None):
    """bounties: dict id -> (bounty, spec_bytes or None to omit the Posted log)."""
    bs, logs = {}, []
    for bid, (b, spec) in (bounties or {}).items():
        bs[bid] = b
        if spec is not None:
            logs.append(enc_posted_log(bid, b, spec, tx="0x" + f"{bid:064x}"))
    return {"block": HEAD, "block_hash": HEAD_HASH, "code": CODE_HEX,
            "code_hash": "0x" + keccak256(bytes.fromhex(CODE_HEX[2:])).hex(),
            "bounties": bs, "logs": logs, "ts": HEAD_TS}


def load_dep(code_hash):
    dep = v3.load_deployment(str(v3.DEFAULT_DEPLOYMENT))
    dep["runtimeCodeHash"] = code_hash
    dep["blockHash"] = DEPLOY_HASH
    return dep


def write_dep(code_hash):
    """Manifest on disk matching FakeRpc's pins (real manifest fields, fixture code hash)."""
    path = os.path.join(tempfile.mkdtemp(), "v3.json")
    with open(path, "w") as f:
        json.dump(load_dep(code_hash), f)
    return path


class TestConstants(unittest.TestCase):
    def test_selectors_and_topic_match_viem(self):
        # pinned from viem's keccak256(toHex(sig)) in the repo's sdk/node_modules
        self.assertEqual(v3.SEL_GETBOUNTY, "0xee8c4bbf")
        self.assertEqual(v3.SEL_TERMSHASH, "0x2b8983b1")
        self.assertEqual(v3.SEL_NEXTID, "0x61b8ce8c")
        self.assertEqual(v3.SEL_TOKEN, "0x82bfefc8")
        self.assertEqual(v3.SEL_FEE_RECIPIENT, "0xebd09054")
        self.assertEqual(v3.SEL_VERSION, "0xffa1ad74")
        self.assertEqual(v3.POSTED_TOPIC,
                         "0x8218fb644dc8e5523be6bc19ebd93c1c2b44d8b1ad7cef544a2f0f8fb608f030")

    def test_terms_hash_matches_viem_encode(self):
        # viem: keccak256(encodeAbiParameters(TERMS_TYPES, [...])) with these exact inputs
        b = {"mode": 0, "poster": "0x" + "11" * 20, "judge": ZERO, "reward": 1_000_000, "tip": 50_000,
             "workWindow": 86400, "reviewWindow": 259200, "openUntil": 1_800_000_000,
             "specHash": "0x" + "ab" * 32, "ruleCommitment": ZERO32}
        self.assertEqual(v3.compute_terms_hash(8453, CORE, 7, b),
                         "0x44bc8504c599b6d01e2dcb6bcb46bfe9474f9e15cbd9b22ee943ca5785ee9a73")

    def test_mainnet_manifest(self):
        dep = v3.load_deployment()
        self.assertEqual(dep["chainId"], 8453)
        self.assertEqual(dep["core"], "0x94359D64f92C503C418DFC615193596d144d27dD")
        self.assertEqual(dep["runtimeCodeHash"],
                         "0xae96dd76b39ab7879eb26d432e42d591cd7f41586a1e0d9963aed16012361b72")
        self.assertEqual(dep["blockNumber"], 73710129)

    def test_bad_manifest_fails_closed(self):
        for mutate in ({"chainId": 84532}, {"version": "2.0.0"}, {"core": "0x1234"},
                       {"runtimeCodeHash": "0x12"}, {"blockHash": "0x" + "zz" * 32}):
            tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
            dep = json.load(open(v3.DEFAULT_DEPLOYMENT))
            dep.update(mutate)
            json.dump(dep, tmp)
            tmp.close()
            try:
                with self.assertRaises(v3.FeedError, msg=str(mutate)):
                    v3.load_deployment(tmp.name)
            finally:
                os.unlink(tmp.name)


class TestEmpty(unittest.TestCase):
    def test_empty_feed_well_formed(self):
        st = make_state()
        dep = load_dep(st["code_hash"])
        feed = v3.generate(FakeRpc(st), dep, now=HEAD_TS)
        self.assertEqual(feed["chainId"], 8453)
        self.assertEqual(feed["core"], CORE)
        self.assertEqual(feed["block"], HEAD)
        self.assertEqual(feed["blockHash"], HEAD_HASH)
        self.assertEqual(feed["generatedAt"], "2027-01-15T08:00:00Z")
        self.assertRegex(v3.generate(FakeRpc(st), dep)["generatedAt"],
                         r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertEqual(feed["bounties"], [])
        self.assertEqual(set(feed), {"chainId", "core", "generatedAt", "block", "blockHash", "bounties"})

    def test_cli_writes_empty_feed(self):
        st = make_state()
        d = tempfile.mkdtemp()
        out = os.path.join(d, "v3_open.json")
        orig = v3.Rpc
        try:
            v3.Rpc = lambda urls, **kw: FakeRpc(st)
            code = v3.main(["--output", out, "--deployment", write_dep(st["code_hash"]),
                            "--rpc", "https://example.invalid", "-q"])
        finally:
            v3.Rpc = orig
        self.assertEqual(code, 0)
        self.assertEqual([f for f in os.listdir(d)], ["v3_open.json"])
        data = json.load(open(out))
        self.assertEqual(data["bounties"], [])
        self.assertEqual(list(data), ["chainId", "core", "generatedAt", "block", "blockHash", "bounties"])
        self.assertEqual(data["chainId"], 8453)
        self.assertEqual(data["block"], HEAD)
        self.assertEqual(data["blockHash"], HEAD_HASH)

    def test_cli_writes_nonempty_feed(self):
        spec = b'{"title":"Ship it"}'
        b = make_bounty(spec=spec, specHash="0x" + keccak256(spec).hex())
        st = make_state({1: (b, spec)})
        d = tempfile.mkdtemp()
        out = os.path.join(d, "v3_open.json")
        orig = v3.Rpc
        try:
            v3.Rpc = lambda urls, **kw: FakeRpc(st)
            code = v3.main(["--output", out, "--deployment", write_dep(st["code_hash"]),
                            "--rpc", "https://example.invalid", "-q"])
        finally:
            v3.Rpc = orig
        self.assertEqual(code, 0)
        data = json.load(open(out))
        self.assertEqual(len(data["bounties"]), 1)
        e = data["bounties"][0]
        self.assertEqual(e["spec"], spec.decode())
        self.assertEqual(e["specJson"], {"title": "Ship it"})
        self.assertEqual(e["mode"], "MAD")
        self.assertEqual(e["reward"], "2000000")
        self.assertEqual(e["stake"], "2000000")
        self.assertEqual(e["termsHash"], v3.compute_terms_hash(8453, CORE, 1, b))
        self.assertTrue(e["warnings"])
        # the on-disk JSON must be strict (no NaN) and reload identically
        self.assertEqual(json.loads(json.dumps(data, allow_nan=False)), data)

    def test_cli_error_leaves_existing_output_untouched(self):
        d = tempfile.mkdtemp()
        out = os.path.join(d, "v3_open.json")
        with open(out, "w") as f:
            f.write('{"old": true}\n')
        self.assertEqual(v3.main(["--output", out, "--deployment", "/nonexistent.json"]), 2)
        self.assertEqual(open(out).read(), '{"old": true}\n')


class TestNonEmpty(unittest.TestCase):
    def _feed(self, entries, **kw):
        st = make_state(entries)
        st.update(kw)
        return v3.generate(FakeRpc(st), load_dep(st["code_hash"]))

    def test_mad_open_bounty(self):
        spec = b'{"title":"Write a guide","instructions":"Do the thing"}'
        b = make_bounty(spec=spec, reward=2_000_000, tip=100_000, mode=0)
        feed = self._feed({1: (b, spec)})
        e = feed["bounties"][0]
        self.assertEqual(e["id"], 1)
        self.assertEqual(e["mode"], "MAD")
        self.assertEqual(e["state"], "Open")
        self.assertTrue(e["claimable"])
        self.assertFalse(e["requiresJudgeConsent"])
        self.assertEqual(e["reward"], "2000000")
        self.assertEqual(e["rewardDisplay"], "2.00 USDC")
        self.assertEqual(e["tip"], "100000")
        self.assertEqual(e["tipDisplay"], "0.10 USDC")
        self.assertEqual(e["fee"], "100000")
        self.assertEqual(e["feeDisplay"], "0.10 USDC")
        self.assertEqual(e["stake"], "2000000")
        self.assertEqual(e["posterPaysAtPost"], "2100000")
        self.assertEqual(e["workerReceivesOnAccept"], "3900000")
        self.assertEqual(e["termsHash"], v3.compute_terms_hash(8453, CORE, 1, b))
        self.assertEqual(e["spec"], spec.decode())
        self.assertEqual(e["specJson"], {"title": "Write a guide", "instructions": "Do the thing"})
        self.assertEqual(e["specHash"], b["specHash"])
        self.assertIsNone(e["ruleCommitment"])
        self.assertIsNone(e["judge"])
        self.assertEqual(e["poster"], to_checksum(POSTER))
        self.assertEqual(e["openUntil"], b["openUntil"])
        self.assertEqual(e["deadline"], b["deadline"])
        self.assertEqual(e["claim"]["function"], "claim(uint256,bytes32)")
        self.assertEqual(e["claim"]["args"], [1, e["termsHash"]])
        self.assertTrue(e["claim"]["data"].startswith(v3.SEL_CLAIM))
        self.assertEqual(e["claim"]["workerStake"], "2000000")
        self.assertEqual(e["claim"]["approve"]["token"], TOKEN)
        self.assertEqual(e["claim"]["approve"]["spender"], CORE)
        self.assertTrue(any("bilateral" in x for x in e["warnings"]))
        self.assertTrue(any("sinks" in x or "sink" in x for x in e["warnings"]))

    def test_verified_judge_requires_consent_then_claimable(self):
        spec = b"judge this"
        pending = make_bounty(mode=1, judge=JUDGE, spec=spec, judgeAccepted=False, specHash="0x" + keccak256(spec).hex())
        ready = make_bounty(mode=1, judge=JUDGE, spec=spec, judgeAccepted=True, specHash="0x" + keccak256(spec).hex())
        self.assertEqual(pending["mode"], 1)
        feed = self._feed({1: (pending, spec), 2: (ready, spec)})
        a, c = feed["bounties"]
        self.assertEqual(a["mode"], "VerifiedJudge")
        self.assertFalse(a["claimable"])
        self.assertTrue(a["requiresJudgeConsent"])
        self.assertFalse(a["judgeAccepted"])
        self.assertTrue(any("acceptJudge" in x for x in a["warnings"]))
        self.assertEqual(a["judge"], to_checksum(JUDGE))
        self.assertTrue(c["claimable"])
        self.assertTrue(c["judgeAccepted"])
        self.assertTrue(c["requiresJudgeConsent"])   # the mode's gate exists; it is satisfied here

    def test_verified_rule_carries_commitment_warning(self):
        spec = b"say exactly this"
        body = b"exact answer"
        rc = "0x" + keccak256(body).hex()
        b = make_bounty(mode=2, ruleCommitment=rc, spec=spec, specHash="0x" + keccak256(spec).hex())
        feed = self._feed({1: (b, spec)})
        e = feed["bounties"][0]
        self.assertEqual(e["mode"], "VerifiedRule")
        self.assertEqual(e["ruleCommitment"], rc)
        self.assertTrue(e["claimable"])
        self.assertTrue(e["claim"]["rulePreimageRequired"])
        self.assertTrue(any("ruleCommitment" in x for x in e["warnings"]))
        self.assertTrue(any("2048" in x for x in e["warnings"]))
        # the preimage itself must never be published
        self.assertNotIn(body.decode(), json.dumps(feed))

    def test_filters_not_open_or_expired(self):
        entries = {
            # Claimed: not open
            1: (make_bounty(state=2, worker="0x" + "33" * 20), b"hold"),
            # Closed: not open
            2: (make_bounty(state=5, outcome=2), b"hold"),
            # Open and block.timestamp == openUntil: claim is inclusive -> listed
            3: (make_bounty(openUntil=HEAD_TS, deadline=HEAD_TS), b"at boundary"),
            # Open but one second past openUntil -> not listed
            4: (make_bounty(openUntil=HEAD_TS - 1, deadline=HEAD_TS - 1), b"expired"),
            # Open, unexpired
            5: (make_bounty(), b"live"),
        }
        for bid, (b, spec) in entries.items():
            b["spec"] = spec
            b["specHash"] = "0x" + keccak256(spec).hex()
        feed = self._feed(entries)
        self.assertEqual([e["id"] for e in feed["bounties"]], [3, 5])
        self.assertEqual([e["spec"] for e in feed["bounties"]], ["at boundary", "live"])

    def test_strict_expiry_boundary_claimable(self):
        spec = b"x"
        b = make_bounty(openUntil=HEAD_TS + 1, deadline=HEAD_TS + 1, spec=spec, specHash="0x" + keccak256(spec).hex())
        feed = self._feed({1: (b, spec)})
        self.assertEqual(len(feed["bounties"]), 1)

    def test_spec_is_untrusted_text_and_may_quote_marker(self):
        spec = b'MADBSPEC1 {"note":"mentions MADBSPEC1 twice MADBSPEC1"}'
        b = make_bounty(spec=spec, specHash="0x" + keccak256(spec).hex())
        feed = self._feed({1: (b, spec)})
        e = feed["bounties"][0]
        self.assertEqual(e["spec"], spec.decode())
        self.assertEqual(e["specBytes"], len(spec))
        self.assertIsNone(e["specJson"])
        self.assertEqual(e["specHash"], "0x" + keccak256(spec).hex())

    def test_non_json_spec_kept_as_text(self):
        spec = b"plain text spec, not json"
        b = make_bounty(spec=spec, specHash="0x" + keccak256(spec).hex())
        feed = self._feed({1: (b, spec)})
        self.assertEqual(feed["bounties"][0]["spec"], spec.decode())
        self.assertIsNone(feed["bounties"][0]["specJson"])

    def test_max_length_spec_roundtrips(self):
        spec = b"a" * 2048
        b = make_bounty(spec=spec, specHash="0x" + keccak256(spec).hex())
        feed = self._feed({1: (b, spec)})
        self.assertEqual(feed["bounties"][0]["specBytes"], 2048)
        self.assertEqual(feed["bounties"][0]["spec"], "a" * 2048)


class TestFailClosed(unittest.TestCase):
    def setUp(self):
        self.spec = b'{"title":"t"}'
        self.b = make_bounty(spec=self.spec)

    def _run(self, state=None, dep=None):
        st = state if state is not None else make_state({1: (self.b, self.spec)})
        return v3.generate(FakeRpc(st), dep or load_dep(st["code_hash"]))

    def test_wrong_chain(self):
        st = make_state({1: (self.b, self.spec)})
        st["chainId"] = 84532
        with self.assertRaisesRegex(v3.FeedError, "chainId"):
            self._run(st)

    def test_runtime_hash_mismatch(self):
        st = make_state({1: (self.b, self.spec)})
        with self.assertRaisesRegex(v3.FeedError, "runtime code hash"):
            self._run(st, load_dep("0x" + "00" * 32))

    def test_no_code(self):
        st = make_state({1: (self.b, self.spec)})
        st["code"] = "0x"
        with self.assertRaisesRegex(v3.FeedError, "no runtime code"):
            self._run(st)

    def test_token_or_fee_recipient_or_version_mismatch(self):
        for key, val, rx in (("token", "0x" + "99" * 20, "TOKEN"), ("fee_recipient", "0x" + "98" * 20, "FEE_RECIPIENT"),
                             ("version", "3.0.1", "VERSION")):
            st = make_state({1: (self.b, self.spec)})
            st[key] = val
            with self.assertRaisesRegex(v3.FeedError, rx):
                self._run(st)

    def test_block_hash_changes_mid_read(self):
        st = make_state({1: (self.b, self.spec)})
        st["block_hash_seq"] = [HEAD_HASH, HEAD_HASH, "0x" + "ef" * 32]
        with self.assertRaisesRegex(v3.FeedError, "hash changed"):
            self._run(st)

    def test_terms_hash_mismatch(self):
        st = make_state({1: (self.b, self.spec)})
        st["bounties"][1]["termsHash"] = "0x" + "12" * 32
        with self.assertRaisesRegex(v3.FeedError, "termsHashOf"):
            self._run(st)

    def test_missing_posted_log(self):
        st = make_state({1: (self.b, None)})
        with self.assertRaisesRegex(v3.FeedError, "no Posted log"):
            self._run(st)

    def test_posted_log_field_mismatch(self):
        st = make_state({1: (self.b, self.spec)})
        other = dict(self.b, reward=9_999_999)
        st["logs"] = [enc_posted_log(1, other, self.spec)]
        with self.assertRaisesRegex(v3.FeedError, "does not match getBounty"):
            self._run(st)

    def test_spec_hash_mismatch(self):
        st = make_state({1: (self.b, self.spec)})
        st["logs"] = [enc_posted_log(1, self.b, self.spec + b"x")]
        with self.assertRaisesRegex(v3.FeedError, "inline spec"):
            self._run(st)

    def test_removed_log_is_ignored_then_missing(self):
        st = make_state({1: (self.b, self.spec)})
        st["logs"][0]["removed"] = True
        with self.assertRaisesRegex(v3.FeedError, "no Posted log"):
            self._run(st)

    def test_duplicate_posted_log(self):
        st = make_state({1: (self.b, self.spec)})
        st["logs"].append(enc_posted_log(1, self.b, self.spec, log_index=1))
        with self.assertRaisesRegex(v3.FeedError, "more than one Posted log"):
            self._run(st)

    def test_unknown_enum_fails(self):
        st = make_state({1: (dict(self.b, mode=7), self.spec)})
        with self.assertRaisesRegex(v3.FeedError, "Mode"):
            self._run(st)

    def test_verified_rule_zero_commitment(self):
        b = make_bounty(mode=2, ruleCommitment=ZERO32, spec=self.spec, specHash="0x" + keccak256(self.spec).hex())
        st = make_state({1: (b, self.spec)})
        with self.assertRaisesRegex(v3.FeedError, "ruleCommitment"):
            self._run(st)

    def test_short_return_data_fails(self):
        with self.assertRaises(v3.FeedError):
            v3.decode_bounty("0x" + w(1))
        with self.assertRaises(v3.FeedError):
            v3.decode_bounty("0x123")

    def test_rpc_error_is_fatal(self):
        rpc = v3.Rpc(["https://example.invalid"], attempts=1)
        with self.assertRaises(v3.FeedError):
            v3.generate(rpc, v3.load_deployment())

    def test_non_https_rpc_rejected(self):
        with self.assertRaises(v3.FeedError):
            v3.Rpc(["http://example.invalid"])

    def test_deploy_block_hash_pin(self):
        st = make_state({1: (self.b, self.spec)})
        st["deploy_hash_override"] = True
        with self.assertRaisesRegex(v3.FeedError, "deploy block"):
            self._run(st)


# Real Base Sepolia MADBountyCoreV3 0x878953e88409d5Ff2da5E6d3C5A0D464298938a2 bounty #1
# (smoke test, Closed/AcceptedRule), captured read-only 2026-12-22 from base-sepolia-rpc.publicnode.com.
SEPOLIA_BOUNTY1 = r'''
{
 "note": "Real Base Sepolia MADBountyCoreV3 0x878953e88409d5Ff2da5E6d3C5A0D464298938a2 bounty #1 (smoke test, Closed/AcceptedRule), captured read-only 2026-12-22 from base-sepolia-rpc.publicnode.com.",
 "chainId": 84532,
 "core": "0x878953e88409d5Ff2da5E6d3C5A0D464298938a2",
 "getBounty1": "0x000000000000000000000000db04aa53590e1d93a9dd747552f7f51aa8f4d72000000000000000000000000000000000000000000000000000000000000f42400000000000000000000000002ae54f56054fd4b758fa2d60500fefdb3f5834f7000000000000000000000000000000000000000000000000000000000000c350000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000151800000000000000000000000000000000000000000000000000000000000015180000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000050000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000b000000000000000000000000000000000000000000000000000000006b2b96d4000000000000000000000000000000000000000000000000000000006b2b96d9000000000000000000000000000000000000000000000000000000000000000086134fca434d3f4681fc5c17c8c97334aa3fd9120d104a61ea42ba2f68d9369536909d0d6d90107715d33b583176992a2997199b93ea5cda59e936f59728f58484e50863541e5372302b2739b28e9e5269350cb3751479c26fb611d23432322f00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
 "termsHash1": "0x8e91f036b34c41b252c8a5382463e0a9dda5fe109e35be2bb00ede15d3be4ed4",
 "postedLog1": {
  "blockNumber": "0x47935f1",
  "transactionHash": "0xdd0e056329dd9b8e84cb92508ec20f1b2f44eace9e88d04d9ffc9b77495c99aa",
  "logIndex": "0xd",
  "topics": [
   "0x8218fb644dc8e5523be6bc19ebd93c1c2b44d8b1ad7cef544a2f0f8fb608f030",
   "0x0000000000000000000000000000000000000000000000000000000000000001",
   "0x000000000000000000000000db04aa53590e1d93a9dd747552f7f51aa8f4d720"
  ],
  "data": "0x0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000f4240000000000000000000000000000000000000000000000000000000000000c35000000000000000000000000000000000000000000000000000000000000151800000000000000000000000000000000000000000000000000000000000015180000000000000000000000000000000000000000000000000000000006b2b96d486134fca434d3f4681fc5c17c8c97334aa3fd9120d104a61ea42ba2f68d9369536909d0d6d90107715d33b583176992a2997199b93ea5cda59e936f59728f5840000000000000000000000000000000000000000000000000000000000000140000000000000000000000000000000000000000000000000000000000000002f44656c697665722074686520657861637420626f647920616e6e6f756e6365642062792074686520706f737465722e0000000000000000000000000000000000"
 }
}
'''


class TestLiveSepoliaFixture(unittest.TestCase):
    """Real base Sepolia bounty #1 (Closed/AcceptedRule), captured read-only. A synthetic
    struct cannot catch a wrong field order; this one pins getBounty(), termsHashOf() and the
    Posted log against what the deployed core actually returned."""

    def setUp(self):
        self.fx = json.loads(SEPOLIA_BOUNTY1)

    def test_get_bounty_decodes_live_bounty_1(self):
        b = v3.decode_bounty(self.fx["getBounty1"])
        self.assertEqual(b["poster"], "0xdb04aa53590e1d93a9dd747552f7f51aa8f4d720")
        self.assertEqual(b["worker"], "0x2ae54f56054fd4b758fa2d60500fefdb3f5834f7")
        self.assertEqual(b["reward"], 1_000_000)
        self.assertEqual(b["tip"], 50_000)
        self.assertEqual(b["workWindow"], 86400)
        self.assertEqual(b["reviewWindow"], 86400)
        self.assertEqual(b["mode"], 2)          # VerifiedRule
        self.assertEqual(b["state"], 5)         # Closed
        self.assertEqual(b["outcome"], 11)      # AcceptedRule
        self.assertEqual(b["openUntil"], 0x6b2b96d4)
        self.assertFalse(b["judgeAccepted"])
        self.assertEqual(b["judge"], ZERO)

    def test_terms_hash_matches_live_terms_hash_of(self):
        b = v3.decode_bounty(self.fx["getBounty1"])
        self.assertEqual(v3.compute_terms_hash(self.fx["chainId"], self.fx["core"], 1, b),
                         self.fx["termsHash1"])

    def test_posted_log_matches_live_struct_and_spec_hash(self):
        b = v3.decode_bounty(self.fx["getBounty1"])
        p = v3.decode_posted(self.fx["postedLog1"], 1)
        for k in ("poster", "mode", "judge", "reward", "tip", "workWindow", "reviewWindow",
                  "openUntil", "specHash", "ruleCommitment"):
            self.assertEqual(p[k], b[k], k)
        self.assertEqual("0x" + keccak256(p["specBytes"]).hex(), b["specHash"])
        self.assertEqual(p["spec"], "Deliver the exact body announced by the poster.")
        self.assertEqual(p["tx"], "0xdd0e056329dd9b8e84cb92508ec20f1b2f44eace9e88d04d9ffc9b77495c99aa")
        self.assertEqual(p["block"], 0x47935f1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
