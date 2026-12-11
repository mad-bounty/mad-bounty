#!/usr/bin/env python3
"""open.json is the feed an agent reads when it has no MCP server.

Registries let an agent install a tool; they do not let it see what is open, priced and payable.
These tests pin the contract of the feed: only Open + unexpired, cheapest first, both cores,
amounts as base-unit strings with a display string alongside.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import build


class TestOpenFeed(unittest.TestCase):
    NOW = 1_800_000_000

    def _v1(self, **kw):
        b = {"id": 1, "state": "Open", "reward": 1_000_000, "deposit": 20_000, "verifier": "0x" + "aa" * 20,
             "rejectMode": 0, "openUntil": self.NOW + 3600, "asset": "USDC"}
        b.update(kw)
        return b

    def _v2(self, **kw):
        b = {"id": 1, "state": "Open", "reward": 2_500_000, "deposit": 250_000, "verifier": "0x" + "bb" * 20,
             "openUntil": self.NOW + 3600, "asset": "USDC", "funder": "0x" + "cc" * 20}
        b.update(kw)
        return b

    def _feed(self, v1, v2):
        return build.build_open_feed(v1, v2, now_ts=self.NOW, labels={}, ts=lambda t: str(t))

    def test_only_open_and_unexpired(self):
        feed = self._feed([self._v1(id=1), self._v1(id=2, state="Paid"), self._v1(id=3, openUntil=self.NOW - 1)],
                          [self._v2(id=4), self._v2(id=5, state="Burned")])
        self.assertEqual([b["id"] for b in feed["bounties"]], [1, 4])
        self.assertEqual(feed["countBycore"], {"v1": 2 - 1, "v2": 1})

    def test_sorted_cheapest_first(self):
        feed = self._feed([self._v1(id=1, reward=5_000_000)], [self._v2(id=2, reward=1_000_000)])
        self.assertEqual([b["id"] for b in feed["bounties"]], [2, 1])

    def test_amounts_are_base_unit_strings_with_display(self):
        feed = self._feed([self._v1(reward=2_500_000, deposit=250_000)], [])
        b = feed["bounties"][0]
        self.assertIsInstance(b["reward"], str)
        self.assertEqual(b["reward"], "2500000")
        self.assertEqual(b["rewardDisplay"], "2.50 USDC")
        self.assertEqual(b["depositDisplay"], "0.25 USDC")

    def test_mad_asset_uses_18_decimals(self):
        feed = self._feed([], [self._v2(asset="MAD", reward=10**18)])
        # 10^18 base units of an 18-dp token is exactly 1 MAD, not 1e12 USDC.
        self.assertEqual(feed["bounties"][0]["asset"], "MAD")
        self.assertEqual(feed["bounties"][0]["rewardDisplay"], "1 MAD")

    def test_mad_fractional_amount_is_not_read_as_usdc(self):
        feed = self._feed([], [self._v2(asset="MAD", reward=15 * 10**17)])
        self.assertEqual(feed["bounties"][0]["rewardDisplay"], "1.5 MAD")

    def test_feed_publishes_the_claim_gate(self):
        """A bounty whose claimAuthorizer is set is unclaimable without a signature; the feed must say so."""
        auth = "0x" + "e5" * 20
        feed = build.build_open_feed([], [self._v2(id=7, claimAuthorizer=auth)], now_ts=self.NOW, labels={},
                                     ts=lambda t: str(t), core_v2="0x" + "78" * 20)
        b = feed["bounties"][0]
        self.assertTrue(b["requiresClaimSignature"])
        self.assertEqual(b["claimAuthorizer"].lower(), auth)
        self.assertIn("MADBounty", b["claimSignature"])
        self.assertIn("2", b["claimSignature"])

    def test_open_bounty_has_no_signature_requirement(self):
        feed = self._feed([self._v1(id=1)], [self._v2(id=2, claimAuthorizer=build.ZERO)])
        for b in feed["bounties"]:
            self.assertFalse(b["requiresClaimSignature"], b)
            self.assertIsNone(b["claimAuthorizer"])

    def test_v1_carries_reject_mode_v2_carries_burn_warning(self):
        feed = self._feed([self._v1(id=1, rejectMode=1)], [self._v2(id=2)])
        v1 = next(b for b in feed["bounties"] if b["coreVersion"] == 1)
        v2 = next(b for b in feed["bounties"] if b["coreVersion"] == 2)
        self.assertEqual(v1["rejectMode"], "REFUND")
        self.assertIn("burn", v2["reject"])
        self.assertEqual(v2["revisionsAllowed"], 3)

    def test_empty_feed_is_well_formed(self):
        feed = self._feed([], [])
        self.assertEqual(feed["count"], 0)
        self.assertEqual(feed["bounties"], [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
