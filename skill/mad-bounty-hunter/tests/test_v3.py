"""V3 discovery + independent preflight tests. Offline, no network, no key."""
from __future__ import annotations

import copy
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(os.path.dirname(HERE), "scripts")
for p in (SCRIPTS, HERE):
    if p not in sys.path:
        sys.path.insert(0, p)

import hunter  # noqa: E402
import pipeline  # noqa: E402
import v3hunter  # noqa: E402
from test_hunter import cfg, v3_empty  # noqa: E402
from fake_chain import FakeReader, load_feed  # noqa: E402

NOW = 1800000000
SPEC = '{"title":"benchmark v3 job","deliverable":"report"}'
SPEC_BYTES = SPEC.encode()
SPEC_HASH = "0x" + hunter.keccak.keccak256(SPEC_BYTES).hex()
POSTER = "0x" + "11" * 20
JUDGE = "0x" + "33" * 20
WORKER = "0x" + "22" * 20
RULE = "0x" + "ab" * 32


def bounty(mode=2, judge_accepted=False):
    b = {"poster": POSTER, "reward": 5_000_000, "worker": "0x" + "0" * 40, "tip": 100_000,
         "judge": JUDGE, "workWindow": 172800, "reviewWindow": 172800, "mode": mode, "state": 1,
         "round": 0, "outcome": 0, "openUntil": NOW + 100000, "deadline": NOW + 100000,
         "coolingUntil": 0, "specHash": SPEC_HASH, "ruleCommitment": RULE if mode == 2 else v3hunter.ZERO32,
         "evidenceHash": v3hunter.ZERO32, "feedbackHash": v3hunter.ZERO32, "judgeAccepted": judge_accepted}
    return b


def entry(b=None, **kw):
    b = b or bounty()
    e = {"id": 7, "mode": v3hunter.V3_MODES[b["mode"]], "state": "Open",
         "claimable": (b["mode"] != 1) or b["judgeAccepted"], "requiresJudgeConsent": b["mode"] == 1,
         "judgeAccepted": b["judgeAccepted"], "poster": POSTER, "judge": JUDGE,
         "openUntil": b["openUntil"], "deadline": b["deadline"], "workWindow": b["workWindow"],
         "reviewWindow": b["reviewWindow"], "reward": str(b["reward"]), "tip": str(b["tip"]),
         "fee": str(b["reward"] // 20), "stake": str(b["reward"]),
         "specHash": b["specHash"], "ruleCommitment": None if b["ruleCommitment"] == v3hunter.ZERO32 else b["ruleCommitment"],
         "termsHash": v3hunter.compute_terms_hash(7, b), "spec": SPEC}
    e.update(kw)
    return e


def feed(entries):
    import datetime
    return {"chainId": 8453, "core": v3hunter.V3_CORE,
            "generatedAt": datetime.datetime.utcfromtimestamp(NOW).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "block": 73710129, "blockHash": "0x" + "ab" * 32, "bounties": entries}


class FakeV3:
    def __init__(self, b=None, **kw):
        self.b = b or bounty()
        self.chain_id_v = kw.get("chain_id", 8453)
        self.runtime = kw.get("runtime", v3hunter.V3_RUNTIME_HASH)
        self._version = kw.get("version", "3.0.0")
        self._token = kw.get("token", v3hunter.V3_TOKEN)
        self.head_ts = kw.get("head_ts", NOW)
        self.balance = kw.get("balance", 50_000_000)
        self.rpc_url = "http://fake.invalid"

    def chain_id(self): return self.chain_id_v
    def head_block(self): return {"number": 74000000, "timestamp": self.head_ts}
    def runtime_code_hash(self, block="latest"): return self.runtime
    def token(self): return self._token
    def version(self): return self._version
    def get_bounty(self, bid, block="latest"): return dict(self.b)
    def terms_hash_of(self, bid): return v3hunter.compute_terms_hash(bid, self.b)
    def posted_spec_log(self, bid, to_block):
        return {"id": bid, **self.b, "specBytes": SPEC_BYTES, "spec": SPEC}
    def token_balance(self, token, holder): return self.balance


def v3cfg(**kw):
    kw.setdefault("max_deposit_usdc", 10.0)
    return cfg(trusted_verifiers=[], **kw)


def run_v3(feed_doc, reader=None, **kw):
    return v3hunter.run_v3(feed_doc, v3cfg(**kw), reader or FakeV3(), NOW)


def code_of(res):
    return [s["code"] for s in res["suppressed"]]


class V3Feed(unittest.TestCase):
    def test_valid_is_a_non_actionable_lead(self):
        r = run_v3(feed([entry()]))
        self.assertEqual(r["status"], "ok")
        self.assertEqual(len(r["leads"]), 1)
        lead = r["leads"][0]
        self.assertIs(lead["actionable"], False)
        self.assertIsNone(lead["next_step"])
        self.assertEqual(lead["safety"]["code"], "V3_SAFETY_UNCHECKED")
        self.assertNotIn("claim", lead)

    def test_never_a_draft(self):
        f = feed([entry()])
        f["generatedAt"] = v3_empty(1797590340)["generatedAt"]
        r = pipeline.run_once(v3cfg(), feed=load_feed("open_empty.json"), reader=FakeReader(),
                              now=1797590340, safety=lambda b: {}, v3_feed=f, v3_reader=FakeV3())
        self.assertEqual(r["status"], "ok")
        self.assertEqual(r["drafts"], [])
        self.assertEqual(len(r["leads"]), 1)
        self.assertEqual(r["legacy"]["code"], "FEED_EMPTY")

    def test_stale(self):
        f = feed([entry()])
        f["generatedAt"] = "2027-01-15T00:00:00Z"
        r = v3hunter.run_v3(f, v3cfg(), FakeV3(), NOW + 31 * 60)
        self.assertEqual(r["code"], "V3_FEED_STALE")

    def test_wrong_feed_core(self):
        f = feed([entry()]); f["core"] = "0x" + "44" * 20
        self.assertEqual(run_v3(f)["code"], "V3_FEED_CORE_MISMATCH")

    def test_wrong_feed_chain(self):
        f = feed([entry()]); f["chainId"] = 84532
        self.assertEqual(run_v3(f)["code"], "V3_FEED_WRONG_CHAIN")

    def test_runtime_pin(self):
        r = run_v3(feed([entry()]), FakeV3(runtime="0x" + "00" * 32))
        self.assertIn("V3_RUNTIME_MISMATCH", code_of(r))

    def test_chain_mismatch(self):
        r = run_v3(feed([entry()]), FakeV3(chain_id=1))
        self.assertIn("V3_CHAIN_WRONG", code_of(r))

    def test_tampered_spec(self):
        e = entry(); e["spec"] = SPEC + " "
        r = run_v3(feed([e]))
        self.assertIn("V3_SPEC_HASH_MISMATCH", code_of(r))

    def test_terms_changed(self):
        e = entry(); e["reward"] = str(6_000_000)
        r = run_v3(feed([e]))
        self.assertIn("V3_TERMS_CHANGED", code_of(r))

    def test_judge_not_accepted(self):
        b = bounty(mode=1, judge_accepted=False)
        r = run_v3(feed([entry(b)]), FakeV3(b))
        self.assertIn("V3_NOT_CLAIMABLE", code_of(r))

    def test_expired(self):
        b = bounty(); b["openUntil"] = NOW - 1
        r = run_v3(feed([entry(b)]), FakeV3(b, head_ts=NOW))
        self.assertIn("V3_EXPIRED", code_of(r))

    def test_deposit_over_limit(self):
        b = bounty(); b["reward"] = 50_000_000; b["tip"] = 100_000
        r = run_v3(feed([entry(b)]), FakeV3(b), max_deposit_usdc=1.0)
        self.assertIn("V3_DEPOSIT_OVER_LIMIT", code_of(r))

    def test_worker_underfunded(self):
        r = run_v3(feed([entry()]), FakeV3(balance=0))
        self.assertIn("V3_WORKER_INELIGIBLE", code_of(r))

    def test_empty_v3_feed_with_ok_legacy_stays_ok(self):
        r = pipeline.run_once(v3cfg(), feed=load_feed("open_empty.json"), reader=FakeReader(),
                              now=1797590340, safety=lambda b: {}, v3_feed=v3_empty(1797590340))
        self.assertEqual(r["status"], "suppressed")
        self.assertEqual(r["code"], "FEED_EMPTY")


if __name__ == "__main__":
    unittest.main()
