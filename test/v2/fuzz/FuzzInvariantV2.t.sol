// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {MADFuzzHandlerV2} from "./MADFuzzHandlerV2.sol";

/// Foundry driver over the shared v2 stateful handler (same contract medusa/echidna target).
/// Inline cap = short smoke under the plain `forge test` gate (scoped to this test only; a foundry.toml
/// cap would also shrink the other invariant suites). Inline keys override FOUNDRY_INVARIANT_* env, so the
/// long campaign is run with audit/fuzz/v2/run_campaign.sh, which lifts this cap on a scratch copy.
/// fail-on-revert stays off: the handler swallows expected reverts itself and checks liveness on them.
/// forge-config: default.invariant.runs = 16
/// forge-config: default.invariant.depth = 200
/// forge-config: default.invariant.fail-on-revert = false
contract FuzzInvariantV2Test is StdInvariant, Test {
    MADFuzzHandlerV2 h;

    function setUp() public {
        vm.warp(1_800_000_000);
        h = new MADFuzzHandlerV2();
        targetContract(address(h));
    }

    function invariant_all() public view {
        if (h.violated()) console.log("WHY", h.why(), h.why_id());
        assertFalse(h.violated(), h.why());
        assertTrue(h.checkConservation(), "conservation");
        assertTrue(h.checkVaults(), "vault != escrow+owed");
        assertTrue(h.checkFees(), "fees");
        assertTrue(h.checkRouter(), "router books");
        assertTrue(h.checkParents(), "parents");
        assertEq(h.funderPaidAfterSubmit(), 0, "funder paid after everSubmitted");
        assertEq(h.gasGriefOwed(), 0, "63/64 gas grief diverted a push into owed");
    }

    /// Cumulative success counters across runs (env-accumulated, as in the v1 driver). Printed per run;
    /// the last COV line of a campaign is the campaign total.
    function afterInvariant() external {
        string memory line = "COVK";
        for (uint256 i; i < 20; i++) {
            string memory k = string.concat("MADFZ2_K", vm.toString(i));
            uint256 tot = vm.envOr(k, uint256(0)) + h.okCount(i);
            vm.setEnv(k, vm.toString(tot));
            line = string.concat(line, " ", vm.toString(i), "=", vm.toString(tot));
        }
        console.log(line);
        line = "COVP";
        for (uint256 i; i < 16; i++) {
            string memory k = string.concat("MADFZ2_P", vm.toString(i));
            uint256 tot = vm.envOr(k, uint256(0)) + h.pCount(i);
            vm.setEnv(k, vm.toString(tot));
            line = string.concat(line, " ", vm.toString(i), "=", vm.toString(tot));
        }
        console.log(line);
        uint256 calls = vm.envOr("MADFZ2_calls", uint256(0)) + h.callsTotal();
        vm.setEnv("MADFZ2_calls", vm.toString(calls));
        console.log(string.concat("COVX execCalls=", vm.toString(calls), " ids=", vm.toString(h.idsLength()),
            " parents=", vm.toString(h.pidsLength())));
    }
}
