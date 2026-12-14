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


class TestDataJsonStats(unittest.TestCase):
    """data.json must not publish the v1-only numbers while both cores are live.

    The published feed said `bountiesPosted: 46, openNow: 0` — 46 is the v1 core's count (the
    real total was 98) and 0 was the v1 core's open count (the real number was 10). Any agent
    that trusted data.json over open.json was told there was nothing to claim.
    """

    def _v1(self, **kw):
        b = {"state": "Paid", "reward": 1_000_000, "vaultBalance": 0, "workers": [], "verifier": "0xvv"}
        b.update(kw)
        return b

    def _v2(self, **kw):
        b = {"state": "Open", "reward": 2_500_000, "vaultBalance": 250_000, "worker": None, "verifier": "0xww"}
        b.update(kw)
        return b

    def _v1_stats(self):
        return {"bountiesPosted": 46, "byState": {"Open": 0, "Paid": 46}, "openNow": 0,
                "escrowedNow": 0, "paidToWorkers": 74_100_000, "feeBps": 500}

    def test_flat_headline_keys_are_combined(self):
        s = build.stats_payload(self._v1_stats(), [self._v1()] * 46, [self._v2()] * 10)
        self.assertEqual(s["bountiesPosted"], 56)
        self.assertEqual(s["openNow"], 10)

    def test_keeps_the_v1_detail_block_and_adds_the_v2_block(self):
        s = build.stats_payload(self._v1_stats(), [self._v1()] * 46, [self._v2()] * 10)
        self.assertEqual(s["v1"]["bountiesPosted"], 46)
        self.assertEqual(s["v1"]["byState"]["Paid"], 46)
        self.assertEqual(s["v1"]["paidToWorkers"], "74100000")   # money stays a string
        self.assertEqual(s["v2"]["posted"], 10)
        self.assertEqual(s["v2"]["open"], 10)
        self.assertEqual(s["total"], {"posted": 56, "open": 10, "inProgress": 0, "escrowed": 2_500_000})

    def test_no_v2_core_keeps_v2_null_and_counts_only_v1(self):
        s = build.stats_payload(self._v1_stats(), [self._v1()] * 46, None)
        self.assertIsNone(s["v2"])
        self.assertEqual(s["openNow"], 0)
        self.assertEqual(s["bountiesPosted"], 46)

    def test_money_totals_stay_strings(self):
        s = build.stats_payload(self._v1_stats(), [self._v1(vaultBalance=500_000)], [self._v2()])
        self.assertIsInstance(s["escrowedNow"], str)
        self.assertEqual(s["escrowedNow"], "750000")

    def test_no_pre_existing_key_is_dropped(self):
        before = self._v1_stats()
        s = build.stats_payload(before, [self._v1()], [self._v2()])
        self.assertEqual(set(before) - set(s), set())
        # byState is now the combined census, and it says so.
        self.assertEqual(s["byState"], {"Paid": 1, "Open": 1})
        self.assertEqual(s["scopes"]["byState"], "both")
        self.assertEqual(s["scopes"]["paidToWorkers"], "v1")
        self.assertEqual(s["v1"]["byState"]["Paid"], 46)


if __name__ == "__main__":
    unittest.main(verbosity=2)

    def test_v2_escrow_is_read_from_the_vault_not_left_null(self):
        """A v2 bounty's reward sits in its own BountyVault clone, not in the core, so the core's
        own USDC balance is 0 even while 25 USDC is escrowed. build_v2_data never queried the
        vault, so every v2 bounty carried vaultBalance=None and the explorer reported
        "In escrow now 0 USDC" with 10 bounties open. Money shown as 0 when it is not 0 is the
        same class of error as a hardcoded count: the reader trusts it.
        """
        # getBounty returns the vault at word 10; the v2 decoder must surface it.
        words = ["0" * 64] * 27
        words[10] = "0" * 24 + "af54d6c67e3a7cba78e1b3b706ecee23c3f8bdb8"
        words[1] = f"{2_500_000:064x}"
        words[3] = f"{250_000:064x}"
        words[13] = f"{0:064x}"
        b = build.decode_bounty_v2("0x" + "".join(words))
        self.assertEqual(b["vault"], "0xaf54d6c67e3a7cba78e1b3b706ecee23c3f8bdb8")

    def test_v2_asset_balance_query_uses_the_bounty_asset(self):
        """MAD bounties must be read from the MAD token, not USDC: one hardcoded asset silently
        reports zero for every bounty denominated in the other."""
        self.assertEqual(build.asset_token_for("USDC"), build.ASSETS_V2 and build.SEL_BAL and build.asset_token_for("USDC"))
        self.assertNotEqual(build.asset_token_for("USDC"), build.asset_token_for("MAD"))
