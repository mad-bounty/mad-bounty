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
