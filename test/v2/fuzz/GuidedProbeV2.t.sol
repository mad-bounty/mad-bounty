// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MADFuzzHandlerV2} from "./MADFuzzHandlerV2.sol";

/// Deterministic check that each guided recovery action really reaches its recovery call (non-vacuous),
/// and that the handler's per-call checks accept it. Counter indices follow MADFuzzHandlerV2.K / .P.
contract GuidedProbeV2Test is Test {
    MADFuzzHandlerV2 h;
    uint256 constant K_SUBMIT = 3; uint256 constant K_REJECTV = 6; uint256 constant K_RETRYBURN = 17;
    uint256 constant K_RETRYFEE = 18; uint256 constant K_BOOKFEE = 19;
    uint256 constant P_SUNSET = 7; uint256 constant P_CLAIMREFUND = 8;

    function setUp() public {
        vm.warp(1_800_000_000);
        h = new MADFuzzHandlerV2();
    }

    /// post USDC bounty to EOA verifier v0 (vS chosen by search), claim, submit; returns true if one is Submitted.
    function _toSubmitted(uint256 seed) internal returns (bool) {
        for (uint8 vS; vS < 12; vS++) {
            h.post(seed + vS, 10e6, 0, vS, 30 days, 1 days, 1 days, 0);
            h.claim(1 << 3, 3, 1);
            h.submit(1 << 3, keccak256("ev"));
            if (h.okCount(K_SUBMIT) > 0) return true;
        }
        return false;
    }

    function test_guided_retryFee_and_bookFee_reach_recovery() public {
        assertTrue(_toSubmitted(1), "setup: no Submitted bounty");
        h.guidedRetryFee(1 << 3, 0);
        assertGt(h.okCount(K_RETRYFEE), 0, "retryFee never succeeded");
        assertTrue(_toSubmitted(100), "setup 2");
        h.guidedBookFee(1 << 3, 0);
        assertGt(h.okCount(K_BOOKFEE), 0, "bookFee never succeeded");
        assertFalse(h.violated(), h.why());
        assertTrue(h.checkConservation() && h.checkVaults() && h.checkRouter(), "invariants");
    }

    function test_guided_retryBurn_reaches_recovery() public {
        assertTrue(_toSubmitted(7), "setup");
        for (uint8 i; i < 8 && h.okCount(K_REJECTV) == 0; i++) h.verdict((1 << 3) + i, 1, false, 0, bytes32(0));
        assertGt(h.okCount(K_REJECTV), 0, "setup: reject never landed");
        h.guidedRetryBurn(1 << 3, 0);
        assertGt(h.okCount(K_RETRYBURN), 0, "retryBurn never succeeded");
        assertFalse(h.violated(), h.why());
        assertTrue(h.checkConservation() && h.checkVaults(), "invariants");
    }

    function test_guided_sunset_then_claimRefund() public {
        assertTrue(_toSubmitted(2), "setup");   // even seed -> poster T[0] (non-team), so fees earn allocation
        h.poke(0, 1 << 3, 0);   // timeout payout books a fee -> allocation for the non-team funder
        h.warp(3 days);
        h.poke(0, 1 << 3, 0);
        assertGt(h.router().allocationTotal(), 0, "setup: no allocation booked");
        h.guidedSunsetRefund(0);
        assertGt(h.pCount(P_SUNSET), 0, "sunset never ran");
        assertGt(h.pCount(P_CLAIMREFUND), 0, "claimRefund never succeeded");
        assertFalse(h.violated(), h.why());
        assertTrue(h.checkConservation() && h.checkRouter(), "invariants");
    }
}
