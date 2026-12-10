#!/usr/bin/env python3
"""Regression tests for the real mainnet v2 deployment manifest shape.

The explorer's v2 loader was written against the Base Sepolia manifests, where
`contracts.MADBountyCoreV2` is a bare address string and `usdc` sits at the top level.

`deployments/base-mainnet-v2.json` (written by the v2 deploy script) instead stores every
contract as `{"address": ..., "tx": ...}` and keeps `usdc` only inside the contracts map.
Passing that dict straight into `eth_call` params produced

    {"code": -32602, "message": "Invalid params", "data": "Invalid variadic value or array
     type: data did not match any variant of untagged enum Variadic"}

which `build_v2_data` caught as RpcError, so the explorer quietly rendered v1 only and the
refresh cron reported `changed=no` — the site showed zero open bounties while the v2 core
had 16. These tests pin the normalisation so the loader accepts both shapes.
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import build

CORE = "0x787ef56F3Ae4B2d4f02b83830b15aDdf06DA848b"
ROUTER = "0x0b7c13C7678DB27221299697b1b3102867006430"
USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"


def object_manifest(chain_id=8453):
    """The shape of deployments/base-mainnet-v2.json as actually written."""
    return {
        "network": "base-mainnet", "chainId": chain_id, "deployBlock": 66068528,
        "contracts": {
            "FeeRouter": {"address": ROUTER, "tx": "0xaa"},
            "MADBountyCoreV2": {"address": CORE, "tx": "0xbb"},
            "BountyVaultV2": {"address": "0xa5F092535D006ab834c0c18002c841615A3CB5af", "note": "impl", "tx": None},
            "MADFactChecker": {"address": "0x1111111111111111111111111111111111111111", "deployer": "0x22",
                               "tx_note": "n", "note": "m"},
        },
    }


class TestMainnetObjectManifest(unittest.TestCase):
    def test_loader_returns_a_plain_address_string_for_the_core(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "base-mainnet-v2.json").write_text(json.dumps(object_manifest()))
            dep = build.load_v2_deployment("mainnet", d, warn=self.fail)
        self.assertIsNotNone(dep)
        # Must be a string: this value is used as eth_call `to`.
        self.assertIsInstance(dep["contracts"]["MADBountyCoreV2"], str)
        self.assertEqual(dep["contracts"]["MADBountyCoreV2"], CORE)

    def test_every_contract_entry_is_a_string_address_after_load(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "base-mainnet-v2.json").write_text(json.dumps(object_manifest()))
            dep = build.load_v2_deployment("mainnet", d, warn=self.fail)
        for name, val in dep["contracts"].items():
            self.assertIsInstance(val, str, f"{name} should normalise to an address string")
            self.assertTrue(val.startswith("0x") and len(val) == 42, f"{name} -> {val!r}")

    def test_usdc_falls_back_to_the_fee_router_when_absent_at_top_level(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "base-mainnet-v2.json").write_text(json.dumps(object_manifest()))
            dep = build.load_v2_deployment("mainnet", d, warn=self.fail)
        # v2 has no top-level usdc; FeeRouter.usdc() is the same token and is on-chain checkable.
        self.assertEqual(dep["usdc"], USDC)

    def test_sepolia_flat_shape_still_loads_unchanged(self):
        flat = {"network": "base-sepolia", "chainId": 84532, "deployBlock": 5,
                "usdc": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
                "contracts": {"MADBountyCoreV2": "0x" + "c2" * 20}}
        with tempfile.TemporaryDirectory() as d:
            Path(d, "base-sepolia-v2.json").write_text(json.dumps(flat))
            dep = build.load_v2_deployment("sepolia", d, warn=self.fail)
        self.assertEqual(dep["contracts"]["MADBountyCoreV2"], "0x" + "c2" * 20)
        self.assertEqual(dep["usdc"], "0x036CbD53842c5426634e7929541eC2318f3dCF7e")

    def test_real_mainnet_manifest_normalises(self):
        """The manifest in the repo, not a synthetic one."""
        dep = build.load_v2_deployment("mainnet", warn=self.fail)
        self.assertIsNotNone(dep)
        self.assertIsInstance(dep["contracts"]["MADBountyCoreV2"], str)
        self.assertEqual(dep["contracts"]["MADBountyCoreV2"], CORE)
        self.assertEqual(dep["usdc"], USDC)
        self.assertTrue(all(isinstance(v, str) for v in dep["contracts"].values()))


class TestCtxLabelsWithObjectManifest(unittest.TestCase):
    def test_ctx_labelling_does_not_crash_on_object_entries(self):
        """Ctx reads dep['contracts'] values as addresses; dicts would raise AttributeError."""
        with tempfile.TemporaryDirectory() as d:
            Path(d, "base-mainnet-v2.json").write_text(json.dumps(object_manifest()))
            dep2 = build.load_v2_deployment("mainnet", d, warn=self.fail)
        v1 = build.load_deployment_configs("mainnet")[0]["deployment"]
        ctx = build.Ctx("mainnet", v1)
        for k, v in dep2["contracts"].items():
            self.assertIsInstance(v, str)
            ctx.labels.setdefault(v.lower(), k)
        self.assertEqual(ctx.labels[CORE.lower()], "MADBountyCoreV2")


if __name__ == "__main__":
    unittest.main(verbosity=2)
