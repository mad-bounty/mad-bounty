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

    def test_permissionless_metadata(self):
        raw = b'{"title":"Public QA","rubricUrl":"https://example.org/r.json"}'
        h = '0x'+build.keccak256(raw).hex()
        spec = build.verified_spec('0x'+(b'MADBSPEC1'+raw).hex(),h)
        self.assertFalse(build.verified_spec('0x'+(b'MADBSPEC1'+raw+b' ').hex(),h))
        item = self._feed([], [self._v2(spec=spec,specHash=h)])['bounties'][0]
        self.assertEqual(item['title'], 'Public QA')
        self.assertEqual(item['spec'],spec)
        self.assertEqual(item['rubricUrl'],spec['rubricUrl'])

    def test_heartbeat_requires_complete_recent_reads(self):
        for args in [(1,0,100,100), (1,1,100,900), (1,1,900,100)]:
            with self.assertRaises(ValueError): build.check_snapshot(*args)
        build.check_snapshot(1,1,100,101)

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


class TestContentJoin(unittest.TestCase):
    """An agent that fetches open.json must learn what the work IS.

    The join is by specHash, never by id: ids collide across the two cores (1..46 exist on
    both), so an id-keyed join would attach one core's task text to the other core's bounty.
    A specHash the board files do not know must publish nulls — a guessed title is worse than
    no title, because it sends a worker to do the wrong work.
    """

    NOW = 1_800_000_000
    HASH_A = "0x" + "a1" * 32
    HASH_B = "0x" + "b2" * 32

    def _board(self):
        return [{"id": "P13", "specHash": self.HASH_B.upper().replace("0X", "0x"),
                 "title": "Benchmark article: MAD v2 vs x402",
                 "deliverable": "Article URL plus a JSON summary.",
                 "acceptance": "['article live', 'word_count >= 1200']",
                 "category": "AI SEO"}]

    def _index(self):
        return build.content_index({"bounties": {}}, self._board(), rubric_exists=lambda pid: True)

    def _v1(self, **kw):
        b = {"id": 1, "state": "Open", "reward": 1_000_000, "deposit": 100_000,
             "verifier": "0x" + "aa" * 20, "rejectMode": 0, "openUntil": self.NOW + 3600, "asset": "USDC"}
        b.update(kw)
        return b

    def _v2(self, **kw):
        b = {"id": 1, "state": "Open", "reward": 2_500_000, "deposit": 250_000,
             "verifier": "0x" + "bb" * 20, "openUntil": self.NOW + 3600, "asset": "USDC",
             "funder": "0x" + "cc" * 20}
        b.update(kw)
        return b

    def test_bounty_present_in_content_index_carries_the_work(self):
        feed = build.build_open_feed([], [self._v2(id=43, specHash=self.HASH_B)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index(), r_ids={43})
        b = feed["bounties"][0]
        self.assertEqual(b["title"], "Benchmark article: MAD v2 vs x402")
        self.assertEqual(b["category"], "AI SEO")
        self.assertEqual(b["deliverable"], "Article URL plus a JSON summary.")
        self.assertEqual(b["specHash"], self.HASH_B)
        self.assertEqual(b["rubricUrl"], "https://madbounty.org/rubrics/P13.json")
        self.assertEqual(b["claimUrl"], "https://madbounty.org/r/43/#claim")
        # every pre-existing field survives
        for k in ("claimAuthorizer", "claimSignature", "depositDisplay", "reject", "revisionsAllowed"):
            self.assertIn(k, b)

    def test_bounty_absent_from_content_index_gets_nulls_not_a_guess(self):
        feed = build.build_open_feed([], [self._v2(id=44, specHash=self.HASH_A)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index())
        b = feed["bounties"][0]
        self.assertIsNone(b["title"])
        self.assertIsNone(b["deliverable"])
        self.assertIsNone(b["category"])
        self.assertIsNone(b["rubricUrl"])
        self.assertEqual(b["specHash"], self.HASH_A)   # what the chain says is still published
        self.assertEqual(b["id"], 44)

    def test_missing_spec_hash_does_not_crash_and_publishes_nulls(self):
        feed = build.build_open_feed([], [self._v2(id=45, specHash=None)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index())
        b = feed["bounties"][0]
        self.assertIsNone(b["specHash"])
        self.assertIsNone(b["title"])
        self.assertIsNone(b["rubricUrl"])

    def test_id_collision_resolves_by_spec_hash_not_id(self):
        # id 43 exists on BOTH cores. Only the v2 twin's specHash is on the board.
        feed = build.build_open_feed(
            [self._v1(id=43, specHash=self.HASH_A)],
            [self._v2(id=43, specHash=self.HASH_B)],
            now_ts=self.NOW, labels={}, ts=lambda t: str(t), content=self._index())
        by_core = {b["coreVersion"]: b for b in feed["bounties"]}
        self.assertEqual(by_core[2]["title"], "Benchmark article: MAD v2 vs x402")
        self.assertIsNone(by_core[1]["title"])
        self.assertIsNone(by_core[1]["rubricUrl"])
        self.assertEqual(by_core[1]["id"], 43)
        self.assertEqual(by_core[2]["id"], 43)

    def test_deliverable_is_clipped_to_240_chars_with_an_ellipsis(self):
        long_text = "do the work " * 40
        idx = build.content_index({"bounties": {}}, [{"id": "P99", "specHash": self.HASH_A,
                                                      "title": "Long task", "deliverable": long_text,
                                                      "category": "Research"}],
                                  rubric_exists=lambda pid: False)
        feed = build.build_open_feed([], [self._v2(id=46, specHash=self.HASH_A)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=idx)
        d = feed["bounties"][0]["deliverable"]
        self.assertEqual(len(d), 240)
        self.assertTrue(d.endswith("…"), d[-10:])
        self.assertIsNone(feed["bounties"][0]["rubricUrl"])   # no rubric file on disk -> null

    def test_url_prefers_the_task_card_and_claim_url_points_at_the_recipe(self):
        feed = build.build_open_feed([], [self._v2(id=43, specHash=self.HASH_B)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index(),
                                     r_ids={43})
        b = feed["bounties"][0]
        self.assertEqual(b["url"], "https://madbounty.org/r/43/")
        self.assertEqual(b["claimUrl"], "https://madbounty.org/r/43/#claim")

    def test_url_falls_back_to_the_explorer_page_without_a_card(self):
        feed = build.build_open_feed([], [self._v2(id=43, specHash=self.HASH_B)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index())
        b = feed["bounties"][0]
        self.assertEqual(b["url"], "https://madbounty.org/explorer/v2/bounty/43/")

    def test_stale_card_with_a_different_spec_hash_is_not_linked(self):
        """site/r/ keeps cards for retired ids. Linking on id alone would send a worker to
        another bounty's instructions — the same collision problem, one layer up."""
        feed = build.build_open_feed([], [self._v2(id=27, specHash=self.HASH_B)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index(),
                                     r_ids={27: self.HASH_A})     # card on disk is for a different spec
        b = feed["bounties"][0]
        self.assertEqual(b["url"], "https://madbounty.org/explorer/v2/bounty/27/")
        self.assertNotIn("/r/27/", b["claimUrl"])

    def test_card_with_a_matching_spec_hash_is_linked(self):
        feed = build.build_open_feed([], [self._v2(id=43, specHash=self.HASH_B)], now_ts=self.NOW,
                                     labels={}, ts=lambda t: str(t), content=self._index(),
                                     r_ids={43: self.HASH_B})
        self.assertEqual(feed["bounties"][0]["url"], "https://madbounty.org/r/43/")

    def test_card_for_is_the_single_card_lookup_both_feeds_use(self):
        """data.json now publishes claimUrl too. It must resolve through the same
        specHash-verified lookup, or the two feeds can link different pages for one bounty."""
        cards = {43: self.HASH_B, 27: self.HASH_A}
        self.assertEqual(build.card_for(43, self.HASH_B, cards), "https://madbounty.org/r/43/")
        self.assertEqual(build.card_for(43, self.HASH_B.upper().replace("0X", "0x"), cards),
                         "https://madbounty.org/r/43/")          # case-insensitive
        self.assertIsNone(build.card_for(27, self.HASH_B, cards))  # stale card, different spec
        self.assertIsNone(build.card_for(99, self.HASH_B, cards))  # no card on disk
        self.assertEqual(build.card_for(43, self.HASH_B, {43: None}),
                         "https://madbounty.org/r/43/")         # hash genuinely unknown -> allow


if __name__ == "__main__":
    unittest.main(verbosity=2)
