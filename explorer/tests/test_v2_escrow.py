#!/usr/bin/env python3
"""The explorer must report the money that is actually at stake.

A v2 reward does not sit in the core: post() pulls the reward into a per-bounty BountyVault
clone. Querying the core's own token balance therefore returns 0 while 25 USDC is escrowed
across 10 open bounties. build_v2_data never queried the vault at all, so every v2 bounty
carried no vaultBalance, escrowedNow summed to 0, and /explorer/ reported "In escrow now
0 USDC" with ten bounties open and claimable.

Showing 0 where the number is not 0 is the same class of error as a hardcoded count: the
reader trusts it. These tests pin the read.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import build

VAULT = "0xaf54d6c67e3a7cba78e1b3b706ecee23c3f8bdb8"
USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
MAD = "0x11d59b0ea3e078B5A1e8A07A9bD265a383B70Aac"


class FakeRpc:
    def __init__(self, balances):
        # keys are (token, holder) address pairs
        self.balances = {(t.lower(), h.lower()): v for (t, h), v in balances.items()}
        self.calls = []

    url = "fake"

    def batch(self, reqs):
        """reqs are (method, [call]) pairs — mirror the real Rpc.batch contract."""
        out = []
        for req in reqs:
            method, params = req
            self.calls.append((method, params))
            call = params[0]
            to = call["to"].lower()
            data = call["data"]
            holder = "0x" + data[-40:]
            out.append(f"{self.balances.get((to, holder.lower()), 0):064x}")
        return out


class TestV2Escrow(unittest.TestCase):
    def _b(self, asset="USDC", vault=VAULT, state="Open"):
        return {"id": 43, "asset": asset, "vault": vault, "state": state}

    def test_reads_each_vault_balance_from_the_bountys_own_asset(self):
        rpc = FakeRpc({(USDC.lower(), VAULT): 2_500_000})
        b = self._b()
        build.read_vault_balances(rpc, [b], "0x10", mad_token=MAD)
        self.assertEqual(b["vaultBalance"], 2_500_000)

    def test_a_mad_bounty_is_read_from_the_mad_token_not_usdc(self):
        """One hardcoded asset reports zero for every bounty denominated in the other."""
        rpc = FakeRpc({(MAD.lower(), VAULT): 7 * 10**18})
        b = self._b(asset="MAD")
        build.read_vault_balances(rpc, [b], "0x10", mad_token=MAD)
        self.assertEqual(b["vaultBalance"], 7 * 10**18)

    def test_usdc_bounty_does_not_pick_up_a_mad_balance(self):
        rpc = FakeRpc({(MAD.lower(), VAULT): 7 * 10**18})
        b = self._b(asset="USDC")
        build.read_vault_balances(rpc, [b], "0x10", mad_token=MAD)
        self.assertEqual(b["vaultBalance"], 0)

    def test_terminal_bounty_gone_from_escrow_but_balance_still_read(self):
        """The balance is a fact about the vault, not about the state; escrowedActive filters."""
        rpc = FakeRpc({(USDC.lower(), VAULT): 0})
        b = self._b(state="Paid")
        build.read_vault_balances(rpc, [b], "0x10", mad_token=MAD)
        self.assertEqual(b["vaultBalance"], 0)

    def test_a_missing_vault_is_zero_not_a_crash(self):
        rpc = FakeRpc({})
        b = {"id": 1, "asset": "USDC", "vault": build.ZERO, "state": "Open"}
        build.read_vault_balances(rpc, [b], "0x10", mad_token=MAD)
        self.assertEqual(b["vaultBalance"], 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)


class TestEscrowReachesThePage(unittest.TestCase):
    def test_stats_payload_reports_v2_escrow_as_a_combined_number(self):
        """The escrow figure the page renders must come from the combined total. The page label
        says "live vault balances (both cores)" while the value was read from the v1-only
        escrowedNow key, so it rendered 0.00 USDC with 38.75 escrowed."""
        v1_stats = {"bountiesPosted": 46, "openNow": 0, "escrowedNow": 0, "paidToWorkers": 74_100_000,
                    "burned": 6_000_000, "returnedToAgents": 6_000_000, "feesCollected": 1_900_000,
                    "feeBps": 500, "distinctAgents": 1, "distinctWorkers": 2, "distinctVerifiers": 5,
                    "events": 190, "byState": {}}
        v2 = [{"state": "Open", "reward": 2_500_000, "vaultBalance": 2_500_000,
               "agent": "0xaa", "verifier": "0xvv", "funder": "0xaa"},
              {"state": "Submitted", "reward": 2_500_000, "vaultBalance": 2_750_000,
               "agent": "0xaa", "verifier": "0xvv", "funder": "0xaa"}]
        st = build.stats_payload(v1_stats, [], v2)
        self.assertEqual(st["escrowedNow"], str(5_250_000),
                         "escrowedNow must cover both cores, not v1 alone")
        self.assertEqual(st["scopes"]["escrowedNow"], "both")

    def test_v1_scoped_money_still_declares_its_scope(self):
        """v2 can pay in MAD, so mixing units would be a lie; the page label must say v1."""
        v1_stats = {"bountiesPosted": 1, "openNow": 0, "escrowedNow": 0, "paidToWorkers": 1,
                    "burned": 0, "returnedToAgents": 0, "feesCollected": 0, "feeBps": 500,
                    "distinctAgents": 0, "distinctWorkers": 0, "distinctVerifiers": 0,
                    "events": 0, "byState": {}}
        st = build.stats_payload(v1_stats, [], [])
        for k in ("paidToWorkers", "burned", "feesCollected"):
            self.assertEqual(st["scopes"][k], "v1", f"{k} must stay declared v1-scoped")
