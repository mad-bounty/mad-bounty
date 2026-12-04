#!/usr/bin/env python3
"""Test dual v1/v2 core support in explorer build.

TDD RED phase: these tests verify §12.9 version-aware explorer behavior.
"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

# Add parent to path so we can import build
sys.path.insert(0, str(Path(__file__).parent.parent))
import build


class TestDualVersionSupport(unittest.TestCase):
    """§12.9: explorer reads both v1 and v2 cores, shows version per bounty."""
    
    def test_load_deployments_v1_only(self):
        """When only v1 deployment exists, load v1 config."""
        with tempfile.TemporaryDirectory() as tmpdir:
            v1_path = Path(tmpdir) / "base-mainnet.json"
            v1_path.write_text(json.dumps({
                "network": "base-mainnet",
                "chainId": 8453,
                "contracts": {"MADBountyCore": "0xABCD"},
                "usdc": "0x1234",
                "treasury": "0x5678",
                "deployBlock": 100,
            }))
            
            # Should load v1 only
            configs = build.load_deployment_configs("mainnet", str(tmpdir))
            self.assertEqual(len(configs), 1)
            self.assertEqual(configs[0]["version"], 1)
            self.assertEqual(configs[0]["core"], "0xabcd")
    
    def test_load_deployments_v1_and_v2_sepolia(self):
        """When both v1 and v2 exist on Sepolia, load both."""
        with tempfile.TemporaryDirectory() as tmpdir:
            v1_path = Path(tmpdir) / "base-sepolia.json"
            v1_path.write_text(json.dumps({
                "network": "base-sepolia",
                "chainId": 84532,
                "contracts": {"MADBountyCore": "0xV1CORE"},
                "usdc": "0x1234",
                "treasury": "0x5678",
                "deployBlock": 100,
            }))
            v2_path = Path(tmpdir) / "base-sepolia-v2.json"
            v2_path.write_text(json.dumps({
                "network": "base-sepolia",
                "chainId": 84532,
                "version": "2.0.0",
                "contracts": {"MADBountyCoreV2": "0xV2CORE"},
                "usdc": "0x1234",
                "feeAdmin": "0xABCD",
                "ops": "0xABCD",
                "deployBlock": 200,
            }))
            
            configs = build.load_deployment_configs("sepolia", str(tmpdir))
            self.assertEqual(len(configs), 2)
            versions = {c["version"] for c in configs}
            self.assertEqual(versions, {1, 2})
            cores = {c["core"] for c in configs}
            self.assertIn("0xv1core", cores)
            self.assertIn("0xv2core", cores)
    
    def test_load_deployments_mainnet_no_v2(self):
        """Mainnet has no v2 deployment, only v1 loaded."""
        with tempfile.TemporaryDirectory() as tmpdir:
            v1_path = Path(tmpdir) / "base-mainnet.json"
            v1_path.write_text(json.dumps({
                "network": "base-mainnet",
                "chainId": 8453,
                "contracts": {"MADBountyCore": "0xMAINV1"},
                "usdc": "0x1234",
                "treasury": "0x5678",
                "deployBlock": 100,
            }))
            # No base-mainnet-v2.json
            
            configs = build.load_deployment_configs("mainnet", str(tmpdir))
            self.assertEqual(len(configs), 1)
            self.assertEqual(configs[0]["version"], 1)
    
    def test_decode_v2_posted_event(self):
        """v2 Posted event has asset, funder, referrer, parentId fields."""
        # Minimal v2 Posted log with new fields
        log = {
            "topics": [
                "0x" + build.keccak256(b"Posted(uint256,address,address,address,address,uint8,uint256,uint256,uint32,uint32,uint64,address,address,uint256,bytes32,bytes)").hex(),
                "0x" + "01".zfill(64),  # id=1
                "0x" + "AA" * 20,  # agent
                "0x" + "BB" * 20,  # verifier
            ],
            "data": "0x" + "".join([
                "00" * 12 + "CC" * 20,  # vault (right-aligned address)
                "00" * 12 + "DD" * 20,  # funder (right-aligned address)
                "00" * 31 + "00",       # asset=0 (USDC)
                "00" * 31 + "01",       # reward=1
                "00" * 31 + "01",       # deposit=1
                "00" * 30 + "0E10",     # workWindow=3600 (right-aligned uint32)
                "00" * 30 + "A8C0",     # reviewWindow=43200 (right-aligned uint32)
                "00" * 28 + "12345678", # openUntil (uint64, right-aligned in 32-byte word)
                "00" * 32,              # claimAuthorizer=0
                "00" * 12 + "EE" * 20,  # referrer (right-aligned address)
                "00" * 31 + "05",       # parentId=5
                "FF" * 32,              # specHash
                "00" * 31 + "60",       # encKey offset (96 bytes = word 3)
                "00" * 32,              # encKey length=0
            ]),
            "blockNumber": "0x64",
            "transactionHash": "0x" + "12" * 32,
            "logIndex": "0x0",
        }
        
        decoded = build.decode_v2_posted(log)
        self.assertEqual(decoded["event"], "Posted")
        self.assertEqual(decoded["id"], 1)
        self.assertEqual(decoded["asset"], 0)  # USDC
        self.assertEqual(decoded["funder"], "0x" + "dd" * 20)
        self.assertEqual(decoded["referrer"], "0x" + "ee" * 20)
        self.assertEqual(decoded["parentId"], 5)
    
    def test_decode_v2_submitted_event(self):
        """v2 Submitted event includes round field."""
        log = {
            "topics": [
                "0x" + build.keccak256(b"Submitted(uint256,bytes32,uint8,uint64)").hex(),
                "0x" + "01".zfill(64),  # id=1
            ],
            "data": "0x" + "".join([
                "AA" * 32,              # evidenceHash
                "00" * 31 + "02",       # round=2
                "00" * 24 + "12345678", # reviewDeadline
            ]),
            "blockNumber": "0x64",
            "transactionHash": "0x" + "12" * 32,
            "logIndex": "0x0",
        }
        
        decoded = build.decode_v2_submitted(log)
        self.assertEqual(decoded["event"], "Submitted")
        self.assertEqual(decoded["round"], 2)
    
    def test_bounty_html_shows_version(self):
        """Bounty page HTML includes core version badge."""
        bounty = {
            "id": 42,
            "version": 2,
            "state": "Open",
            "reward": 1000000,
            "deposit": 100000,
            "agent": "0x" + "aa" * 20,
            "verifier": "0x" + "bb" * 20,
            "worker": "0x0000000000000000000000000000000000000000",
            "vault": "0x" + "cc" * 20,
            "workWindow": 3600,
            "reviewWindow": 43200,
            "openUntil": 0,
            "deadline": 0,
            "specHash": "0x" + "ff" * 32,
            "evidenceHash": "0x" + "00" * 32,
            "rejectMode": 0,
            "extended": False,
            "claimAuthorizer": "0x0000000000000000000000000000000000000000",
            "feeBps": 500,
            "vaultBalance": 1100000,
            "postedAt": 1234567890,
            "postedTx": "0x" + "12" * 32,
            "events": [],
        }
        
        # Mock context
        class MockCtx:
            def __init__(self):
                self.net = "sepolia"
                self.scan = "https://sepolia.basescan.org"
                self.labels = {}
                self.known = set()
            def addr(self, a, internal=True, label=True):
                return f'<a href="#">{a[:6]}...</a>'
            def tx(self, h, text=None):
                return f'<a href="#">{text or h[:10]}</a>'
        
        ctx = MockCtx()
        html = build.bounty_page_body(ctx, bounty, None)
        
        # Should contain v2 badge
        self.assertIn("v2", html.lower())
    
    def test_data_json_includes_version(self):
        """data.json bounty objects include coreVersion field."""
        bounty = {
            "id": 1,
            "version": 1,
            "state": "Paid",
            "reward": 1000000,
            "agent": "0x" + "aa" * 20,
            "verifier": "0x" + "bb" * 20,
            "worker": "0x" + "cc" * 20,
            "vault": "0x" + "dd" * 20,
            # ... minimal required fields
        }
        
        json_obj = build.bounty_to_json(bounty)
        self.assertIn("coreVersion", json_obj)
        self.assertEqual(json_obj["coreVersion"], 1)


class _Ctx:
    """Minimal Ctx stand-in for card rendering."""
    def __init__(self):
        self.net = "sepolia"
        self.scan = "https://sepolia.basescan.org"
        self.cfg = build.NETS["sepolia"]
        self.labels = {}
        self.known = set()

    def addr(self, a, internal=True, label=True):
        return f'<a href="#">{a[:6]}...</a>'

    def tx(self, h, text=None):
        return f'<a href="#">{text or h[:10]}</a>'

    def scanaddr(self, a):
        return f'<a href="#">{a}</a>'


def _card_bounty(**kw):
    b = {"id": 7, "reward": 10_000_000, "deposit": 1_000_000, "agent": "0x" + "aa" * 20,
         "verifier": "0x" + "bb" * 20, "worker": build.ZERO}
    b.update(kw)
    return b


class TestV2BountyCards(unittest.TestCase):
    """v2 bounty cards: core version badge, asset, per-version state names."""

    def test_v2_card_has_badge_asset_and_state(self):
        html = build.bounty_card(_Ctx(), _card_bounty(coreVersion=2, asset=1, state=7,
                                                      reward=500 * 10 ** 18, deposit=50 * 10 ** 18))
        self.assertIn('data-core-version="v2"', html)
        self.assertIn(">v2</span>", html)
        self.assertIn('data-asset="MAD"', html)
        self.assertIn('data-state="Cancelled"', html)  # v2 enum index 7
        self.assertIn("500 MAD", html)
        self.assertIn("50 MAD", html)
        self.assertIn("/explorer/v2/bounty/7/", html)

    def test_v2_usdc_card(self):
        html = build.bounty_card(_Ctx(), _card_bounty(coreVersion=2, asset=0, state=5))
        self.assertIn('data-asset="USDC"', html)
        self.assertIn('data-state="Paid"', html)
        self.assertIn("10.00 USDC", html)

    def test_v1_card_is_always_usdc_and_keeps_v1_enum(self):
        # v1 enum index 7 is Refunded (v2 index 7 is Cancelled); asset field ignored on v1
        html = build.bounty_card(_Ctx(), _card_bounty(coreVersion=1, asset=1, state=7))
        self.assertIn('data-core-version="v1"', html)
        self.assertIn(">v1</span>", html)
        self.assertIn('data-asset="USDC"', html)
        self.assertIn('data-state="Refunded"', html)
        self.assertIn("/explorer/bounty/7/", html)

    def test_state_names_match_solidity_enums(self):
        self.assertEqual(build.STATES_V2, ["None", "Open", "Claimed", "Submitted", "Rejected", "Paid", "Burned",
                                           "Cancelled"])
        self.assertEqual(build.STATES, ["None", "Open", "Claimed", "Submitted", "Rejected", "Paid", "Burned",
                                        "Refunded", "Cancelled"])
        for i, name in enumerate(build.STATES_V2):
            self.assertEqual(build.state_name({"coreVersion": 2, "state": i}), name)

    def test_v2_page_body_and_json(self):
        b = _card_bounty(version=2, asset="MAD", state="Open")
        html = build.bounty_page_body(_Ctx(), b, None)
        self.assertIn(">v2</span>", html)
        self.assertIn(">MAD</span>", html)
        j = build.bounty_to_json(b)
        self.assertEqual((j["coreVersion"], j["asset"], j["state"]), (2, "MAD", "Open"))

    def test_v2_cards_index_section(self):
        html = build.v2_cards(_Ctx(), [_card_bounty(id=1, coreVersion=2, asset=0, state=1),
                                       _card_bounty(id=2, coreVersion=2, asset=1, state=6)])
        self.assertEqual(html.count('class="card bcard"'), 2)
        self.assertLess(html.index("#2"), html.index("#1"))  # newest first
        self.assertIn("No v2 bounties", build.v2_cards(_Ctx(), []))


class TestV2NetworkConfig(unittest.TestCase):
    """MADB_NET selects deployments/base-<net>-v2.json; absent -> warning, v1 only."""

    def _v2(self, tmpdir, net, chain_id):
        Path(tmpdir, f"base-{net}-v2.json").write_text(json.dumps({
            "network": f"base-{net}", "chainId": chain_id, "deployBlock": 5, "usdc": "0x1",
            "contracts": {"MADBountyCoreV2": "0x" + "c2" * 20}}))

    def test_sepolia_reads_sepolia_v2(self):
        with tempfile.TemporaryDirectory() as d:
            self._v2(d, "sepolia", 84532)
            dep = build.load_v2_deployment("sepolia", d, warn=self.fail)
            assert dep is not None
            self.assertEqual(dep["contracts"]["MADBountyCoreV2"], "0x" + "c2" * 20)

    def test_mainnet_without_v2_warns_and_returns_none(self):
        warnings = []
        with tempfile.TemporaryDirectory() as d:
            self._v2(d, "sepolia", 84532)  # sepolia file must not be picked up for mainnet
            self.assertIsNone(build.load_v2_deployment("mainnet", d, warn=warnings.append))
        self.assertEqual(len(warnings), 1)
        self.assertIn("base-mainnet-v2.json", warnings[0])
        self.assertIn("v1", warnings[0])

    def test_mainnet_reads_mainnet_v2_when_present(self):
        with tempfile.TemporaryDirectory() as d:
            self._v2(d, "mainnet", 8453)
            self.assertIsNotNone(build.load_v2_deployment("mainnet", d, warn=self.fail))

    def test_wrong_chain_id_falls_back(self):
        warnings = []
        with tempfile.TemporaryDirectory() as d:
            self._v2(d, "mainnet", 84532)
            self.assertIsNone(build.load_v2_deployment("mainnet", d, warn=warnings.append))
        self.assertIn("chainId", warnings[0])

    def test_real_sepolia_v2_deployment(self):
        dep = build.load_v2_deployment("sepolia", warn=self.fail)
        assert dep is not None
        self.assertEqual(int(dep["chainId"]), 84532)
        self.assertTrue(dep["contracts"]["MADBountyCoreV2"].startswith("0x"))

    def test_madb_net_env_is_the_default_net(self):
        # MADB_NET feeds --net's default; an unknown value is refused before any RPC call
        import subprocess
        env = dict(os.environ, MADB_NET="bogus")
        r = subprocess.run([sys.executable, str(Path(build.__file__))], env=env, capture_output=True, text=True,
                           timeout=30)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("'bogus'", r.stderr)


class TestV2EventDecoding(unittest.TestCase):
    """v2 events have different signatures and fields."""
    
    def test_v2_paid_event_has_resolved_by(self):
        """v2 Paid includes resolvedBy enum instead of byTimeout bool."""
        log = {
            "topics": [
                "0x" + build.keccak256(b"Paid(uint256,address,uint256,uint256,uint8)").hex(),
                "0x" + "01".zfill(64),  # id
                "0x" + "AA" * 20,       # worker
            ],
            "data": "0x" + "".join([
                "00" * 31 + "64",       # toWorker=100
                "00" * 31 + "05",       # fee=5
                "00" * 31 + "01",       # resolvedBy=1 (Verdict)
            ]),
            "blockNumber": "0x64",
            "transactionHash": "0x" + "12" * 32,
            "logIndex": "0x0",
        }
        
        decoded = build.decode_v2_paid(log)
        self.assertEqual(decoded["resolvedBy"], 1)  # Verdict
        self.assertNotIn("byTimeout", decoded)
    
    def test_v2_expired_event_has_burned_flag(self):
        """v2 Expired includes burned bool."""
        log = {
            "topics": [
                "0x" + build.keccak256(b"Expired(uint256,bool)").hex(),
                "0x" + "01".zfill(64),
            ],
            "data": "0x" + "00" * 31 + "01",  # burned=true
            "blockNumber": "0x64",
            "transactionHash": "0x" + "12" * 32,
            "logIndex": "0x0",
        }
        
        decoded = build.decode_v2_expired(log)
        self.assertTrue(decoded["burned"])


if __name__ == "__main__":
    unittest.main()
