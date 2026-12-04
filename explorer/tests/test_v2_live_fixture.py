#!/usr/bin/env python3
"""Decode REAL v2 data (Base Sepolia, core 0xaC380f82D8adB26271C50E37e5271da4602eE099).

fixtures/v2-getBounty-3.hex is `cast call <core> 'getBounty(uint256)' 3` captured from chain. The
expected values are cast's own ABI decode of the same call (struct of 27 fields, MADBountyCoreV2.Bounty).
A synthetic fixture cannot catch a wrong field count; this one does.
"""
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402


class TestV2LiveGetBounty(unittest.TestCase):
    def setUp(self):
        self.hex = (HERE / "fixtures" / "v2-getBounty-3.hex").read_text().strip()

    def test_struct_is_27_words(self):
        self.assertEqual(len(build.words(self.hex)), 27)

    def test_decodes_live_bounty_3(self):
        b = build.decode_bounty_v2(self.hex)
        self.assertEqual(b["agent"], "0xdb04aa53590e1d93a9dd747552f7f51aa8f4d720")
        self.assertEqual(b["reward"], 10_000_000)
        self.assertEqual(b["verifier"], "0xe54d497657c862d84c6ecef5f6da17d88c0959b1")
        self.assertEqual(b["deposit"], 1_000_000)
        self.assertEqual(b["openUntil"], 1796426945)
        self.assertEqual(b["workWindow"], 3600)
        self.assertEqual(b["worker"], "0x2ae54f56054fd4b758fa2d60500fefdb3f5834f7")
        self.assertEqual(b["reviewWindow"], 43200)
        self.assertEqual(b["vault"], "0x0debe4ebfef85522dd3b664a44fea82969c03f1f")
        self.assertEqual(b["state"], 5)          # Paid
        self.assertEqual(b["asset"], 0)          # USDC
        self.assertEqual(b["funder"], "0xdb04aa53590e1d93a9dd747552f7f51aa8f4d720")
        self.assertTrue(b["everSubmitted"])
        self.assertEqual(b["resolvedBy"], 1)     # Verdict
        self.assertFalse(b["reversed"])
        self.assertEqual(b["referrer"], "0x2ae54f56054fd4b758fa2d60500fefdb3f5834f7")
        self.assertEqual(b["feePaid"], 500_000)
        self.assertEqual(b["evidenceHash"], "0x" + "c3" * 32)
        self.assertEqual(b["parentId"], 0)
        self.assertEqual(b["feeBps"], 500)
        self.assertFalse(b["reopenExtended"])

    def test_every_live_v2_log_decodes(self):
        # fixtures/v2-sepolia-logs.json = every log the Sepolia v2 core emitted from deployBlock 67092555
        # (captured 12-04 via build.get_logs). Every topic must be known and decode without error.
        import json
        logs = json.loads((HERE / "fixtures" / "v2-sepolia-logs.json").read_text())
        self.assertEqual(len(logs), 96)
        names = []
        for lg in logs:
            e = build.decode_v2(lg)
            self.assertIsNotNone(e, f"unknown v2 topic {lg['topics'][0]}")
            names.append(e["event"])
        for must in ("Posted", "ParentPosted", "Claimed", "Submitted", "RevisionRequested", "Paid",
                     "Rejected", "Reversed", "Expired", "Cancelled", "Burned", "Abandoned",
                     "ReviewExtended", "FeeRouted", "MadSet"):
            self.assertIn(must, names)
        pp = next(build.decode_v2(lg) for lg in logs if build.TOPIC_V2.get(lg["topics"][0].lower()) == "ParentPosted")
        self.assertNotIn("id", pp)
        self.assertEqual(pp["count"], 3)

    def test_v2_state_names_have_no_refunded(self):
        # MADBountyCoreV2.State: None, Open, Claimed, Submitted, Rejected, Paid, Burned, Cancelled
        self.assertEqual(build.STATES_V2[7], "Cancelled")
        self.assertNotIn("Refunded", build.STATES_V2)


if __name__ == "__main__":
    unittest.main()
