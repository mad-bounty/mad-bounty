#!/usr/bin/env python3
"""The explorer headline must count both cores.

Before this, the v1 stats block was the only thing rendered: "Bounties posted 46", "Open for
claims 0" — while the v2 core held 16 open bounties. A reader (or an agent scraping /explorer/)
concluded nothing was claimable. These tests pin the combined view.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import build


class TestCombinedStats(unittest.TestCase):
    def _v1(self, **kw):
        base = {"state": "Paid", "reward": 1_000_000, "vaultBalance": 0, "workers": [],
                "agent": "0xaa", "verifier": "0xvv"}
        base.update(kw)
        return base

    def _v2(self, **kw):
        base = {"state": "Cancelled", "reward": 2_500_000, "vaultBalance": 0, "worker": None,
                "agent": "0xbb", "verifier": "0xww", "funder": "0xbb"}
        base.update(kw)
        return base

    def test_combined_counts_both_cores(self):
        c = build.combined_stats(
            [self._v1(), self._v1(state="Open")],
            [self._v2(), self._v2(state="Open"), self._v2(state="Open")])
        self.assertEqual(c["v1"]["posted"], 2)
        self.assertEqual(c["v2"]["posted"], 3)
        self.assertEqual(c["total"]["posted"], 5)
        self.assertEqual(c["v1"]["open"], 1)
        self.assertEqual(c["v2"]["open"], 2)
        self.assertEqual(c["total"]["open"], 3)

    def test_no_v2_core_leaves_v1_untouched(self):
        c = build.combined_stats([self._v1(state="Open")], None)
        self.assertEqual(c["total"]["posted"], 1)
        self.assertEqual(c["total"]["open"], 1)
        self.assertIsNone(c["v2"])

    def test_v2_core_read_but_empty_is_not_none(self):
        c = build.combined_stats([self._v1()], [])
        self.assertEqual(c["v2"]["posted"], 0)
        self.assertEqual(c["total"]["posted"], 1)

    def test_escrow_sums_both_cores_including_mixed_units(self):
        c = build.combined_stats([self._v1(vaultBalance=500_000)],
                                 [self._v2(state="Open", vaultBalance=250_000)])
        self.assertEqual(c["total"]["escrowed"], 750_000)

    def test_v2_terminal_states_are_not_open(self):
        c = build.combined_stats([], [self._v2(state="Burned"), self._v2(state="Paid")])
        self.assertEqual(c["total"]["open"], 0)
        self.assertEqual(c["total"]["posted"], 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
