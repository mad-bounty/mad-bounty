// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, stdError} from "forge-std/Test.sol";
import {MADBountyCore, IERC20} from "../../../src/MADBountyCore.sol";
import {MockUSDC, CoreHelpers} from "../../MADBountyCore.t.sol";
import {AdapterBase} from "../../../periphery/src/AdapterBase.sol";
import {HashRevealVerifier} from "../../../periphery/src/HashRevealVerifier.sol";
import {FallbackVerifier} from "../../../periphery/src/FallbackVerifier.sol";

/* ============================================================================================================
   RT2 — proofs for the v2 core red team (docs/proposals/research/RT2-contract.md)

   Section A: AdapterBase._submittedAt() = deadline - reviewWindow*(extended?2:1) is only correct when
              `extended` was set in the CURRENT submission round. v2's Revising state makes round 2+ inherit
              `extended` from round 1, so the derived submission time jumps BACKWARDS by one review window
              (12h-30d) and every adapter that gates on it fires early.

   The exact v2 storage state (state=Submitted, extended=true, deadline=submitT+reviewWindow) cannot be
   reached on the v1 core (extendReview can only be called once and only while Submitted, and there is no
   path from Submitted back to Claimed). It is therefore constructed with vm.store, at the byte-identical
   layout the v2 state machine produces on the second submit(). Bounty struct: slot 6 base of `bounties`,
   member 6 = {openUntil@0, deadline@8, extended@16, rejectMode@17, state@18} (forge inspect storageLayout).

   Section B: `try IFeeSink(treasury).onFee(...) {} catch {}` — who can starve the sink, and what is lost.
   Section C: feeBpsOf[id] - 150 underflows once the (down-only) fee ratchet goes below 150 bps.
   ============================================================================================================ */

contract RT2_SubmittedAt is CoreHelpers {
    MockUSDC usdc;
    address treasury = address(0x7BE5);
    address poster = address(0xA11CE);
    address worker = address(0xB0B);
    bytes32 constant ANSWER = keccak256("the answer");
    HashRevealVerifier reveal;
    FallbackVerifier fallbackV;

    uint32 constant REVIEW = 1 days; // MIN_REVIEW is 12h; adapters need window+INCLUSION_MARGIN <= reviewWindow
    uint32 constant REVEAL_WINDOW = 12 hours;

    function setUp() public {
        vm.warp(1_700_000_000);
        usdc = new MockUSDC();
        core = new MADBountyCore(IERC20(address(usdc)), treasury, "ipfs://x", bytes32(0));
        reveal = new HashRevealVerifier(core);
        fallbackV = new FallbackVerifier(core);
        usdc.mint(poster, 1_000e6);
        usdc.mint(worker, 1_000e6);
        vm.prank(poster);
        usdc.approve(address(core), type(uint256).max);
        vm.prank(worker);
        usdc.approve(address(core), type(uint256).max);
    }

    function _post(address verifier, bytes memory init, uint96 reward) internal returns (uint256 id) {
        MADBountyCore.Params memory p = MADBountyCore.Params({
            verifier: verifier,
            claimAuthorizer: address(0),
            reward: reward,
            deposit: 1e6,
            workWindow: 1 days,
            reviewWindow: REVIEW,
            openUntil: uint64(block.timestamp + 30 days),
            rejectMode: MADBountyCore.RejectMode.Burn,
            specHash: keccak256("spec"),
            encKey: "",
            verifierInit: init
        });
        vm.prank(poster);
        id = core.post(p);
    }

    /// @dev The adapter's formula, computed here because HashRevealVerifier has no public getter.
    function _derived(uint256 id) internal view returns (uint256) {
        (, , , , , , , , uint32 reviewWindow, , uint64 deadline, bool extended, , , ) = core.bounties(id);
        return uint256(deadline) - uint256(reviewWindow) * (extended ? 2 : 1);
    }

    /// @dev Set the `extended` bool of bounties[id] — exactly what a round-1 extendReview leaves behind.
    function _setExtended(uint256 id, bool v) internal {
        bytes32 base = keccak256(abi.encode(uint256(id), uint256(6))); // bounties is storage slot 6
        bytes32 slot = bytes32(uint256(base) + 6);                    // Bounty member 6
        bytes32 cur = vm.load(address(core), slot);
        bytes32 bit = bytes32(uint256(1) << 64);                      // extended at byte offset 8
        vm.store(address(core), slot, v ? (cur | bit) : (cur & ~bit));
    }

    /// Round 1, never extended: the adapter's derived submission time is the real one.
    function test_RT2_A1_first_round_is_fine() public {
        uint256 id = _post(address(reveal), abi.encode(ANSWER, REVEAL_WINDOW), 10e6);
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("ev1"));
        uint256 submittedAt = block.timestamp;

        assertEq(_derived(id), submittedAt, "round 1 derivation is exact");

        vm.expectRevert(AdapterBase.TooEarly.selector);
        reveal.rejectUnrevealed(id, "");

        vm.warp(submittedAt + REVEAL_WINDOW);
        reveal.rejectUnrevealed(id, ""); // honest: the window really did elapse
        (, , , , , , , , , , , , , MADBountyCore.State st, ) = core.bounties(id);
        assertEq(uint8(st), uint8(MADBountyCore.State.Rejected));
    }

    /// Round 2 after a round-1 extension: derived submission time is one full review window in the past,
    /// so `rejectUnrevealed` fires the instant the worker resubmits. The worker's deposit is burned for
    /// work it has not had a single block to reveal.
    function test_RT2_A2_round2_stale_extended_instant_reject() public {
        uint256 id = _post(address(reveal), abi.encode(ANSWER, REVEAL_WINDOW), 10e6);
        vm.prank(worker);
        core.claim(id, 0, "");

        // ---- v2 round 1: submit, verifier extends review (sets extended=true) ----
        vm.prank(worker);
        core.submit(id, keccak256("ev1"));
        vm.prank(address(reveal)); // verifier == adapter is the only caller that can extend here
        core.extendReview(id);

        // ---- v2 round 2: requestRevision + resubmit -> deadline = now + reviewWindow, extended STILL true
        //      (v1 cannot walk this path; write the exact storage the v2 state machine produces)
        _setExtended(id, true);
        bytes32 base = keccak256(abi.encode(uint256(id), uint256(6)));
        bytes32 slot = bytes32(uint256(base) + 6);
        bytes32 cur = vm.load(address(core), slot);
        // deadline (member 10 @ offset 0) = block.timestamp + REVIEW, leave everything else untouched
        cur = (cur & ~bytes32(uint256(type(uint64).max))) | bytes32(uint256(block.timestamp + REVIEW));
        vm.store(address(core), slot, cur);

        uint256 submittedAt = _derived(id);
        emit log_named_uint("real submission time     ", block.timestamp);
        emit log_named_uint("adapter says submittedAt ", submittedAt);
        assertLt(submittedAt, block.timestamp, "derived time is in the past");

        // No warp, no waiting: the reject lands in the same second the evidence was submitted.
        reveal.rejectUnrevealed(id, "");

        (, , , , , , , , , , , , , MADBountyCore.State st, ) = core.bounties(id);
        assertEq(uint8(st), uint8(MADBountyCore.State.Rejected), "rejected with zero elapsed review time");
        assertEq(usdc.balanceOf(worker), 999e6, "worker lost the deposit, keeps nothing");
    }

    /// The same defect breaks FallbackVerifier's ordered ladder: the last-resort signer is active from the
    /// first second of round 2, so a colluding backup pre-empts the primary's review.
    function test_RT2_A3_fallback_ladder_preempted() public {
        address s0 = address(0x501);
        address s1 = address(0x502);
        address s2 = address(0x503);
        address[] memory signers = new address[](3);
        signers[0] = s0; signers[1] = s1; signers[2] = s2;
        uint256 id = _post(address(fallbackV), abi.encode(signers, uint32(6 hours)), 10e6);

        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("ev1"));
        vm.prank(address(fallbackV));
        core.extendReview(id);

        _setExtended(id, true);
        bytes32 base = keccak256(abi.encode(uint256(id), uint256(6)));
        bytes32 slot = bytes32(uint256(base) + 6);
        bytes32 cur = vm.load(address(core), slot);
        cur = (cur & ~bytes32(uint256(type(uint64).max))) | bytes32(uint256(block.timestamp + REVIEW));
        vm.store(address(core), slot, cur);

        // signer 2 is supposed to become active 12h after submission; it is active immediately.
        assertLe(fallbackV.activeFrom(id, 2), block.timestamp, "backup signer armed at t=0 of the round");
        assertLt(fallbackV.activeFrom(id, 1), block.timestamp, "backup signer armed at t=0 of the round");
    }
}

/* ---------------------------------------------------------------------------------------------------------
   B. FeeSink hook: the caller of a permissionless settle decides how much gas the sink gets.
   --------------------------------------------------------------------------------------------------------- */

interface IFeeSink { function onFee(uint256 id, uint256 fee, uint8 bondAsset) external; }

/// Mirrors `_accept`: state is written first, USDC moves, then the hook runs inside try/catch.
contract AcceptProbe {
    IFeeSink public sink;
    uint256 public creditedFees;
    uint256 public movedFees; // stands in for the usdc.transfer to treasury
    mapping(uint256 => bool) public feeCredited;

    constructor(IFeeSink s) { sink = s; }

    function accept(uint256 id, uint256 fee) external {
        movedFees += fee;                     // _pay(id, b, treasury, fee)
        try sink.onFee(id, fee, 0) { creditedFees += fee; feeCredited[id] = true; } catch { }
    }
}

/// A sink that needs a realistic but non-trivial amount of gas (12 SSTOREs), like a router that splits
/// and books a fee.
contract RealisticSink is IFeeSink {
    mapping(bytes32 => uint256) public book;
    function onFee(uint256 id, uint256 fee, uint8) external {
        for (uint256 i; i < 12; ++i) book[keccak256(abi.encode(id, i))] = fee;
    }
}

/// A sink that always reverts.
contract RevertingSink is IFeeSink {
    function onFee(uint256, uint256, uint8) external pure { revert("nope"); }
}

contract RT2_FeeSink is Test {
    function test_RT2_B1_caller_starves_sink_and_loses_credit() public {
        RealisticSink sink = new RealisticSink();
        AcceptProbe probe = new AcceptProbe(sink);

        // Full gas: the fee is credited.
        probe.accept{gas: 1_000_000}(1, 5e5);
        assertEq(probe.creditedFees(), 5e5, "credited with full gas");
        assertTrue(probe.feeCredited(1));

        // The caller chooses the budget. 160k is enough for the probe's own bookkeeping but not for the
        // sink's 12 SSTOREs (~250k). The catch swallows it: USDC "moved", credit lost, forever (no retry).
        probe.accept{gas: 160_000}(2, 7e5);
        assertEq(probe.movedFees(), 12e5, "both fees were transferred to the sink");
        assertEq(probe.creditedFees(), 5e5, "second fee transferred but never credited");
        assertFalse(probe.feeCredited(2));

        emit log_named_uint("moved  ", probe.movedFees());
        emit log_named_uint("credited", probe.creditedFees());
    }

    function test_RT2_B2_reverting_sink_is_swallowed() public {
        AcceptProbe probe = new AcceptProbe(new RevertingSink());
        probe.accept(1, 5e5); // no revert
        assertEq(probe.movedFees(), 5e5);
        assertEq(probe.creditedFees(), 0, "fee arrived, nothing booked");
    }
}

/* ---------------------------------------------------------------------------------------------------------
   C. feeBpsOf[id] - 150 underflows when the fee ratchet sits below 150 bps.
   --------------------------------------------------------------------------------------------------------- */

contract FeeDiscountProbe {
    function discount(uint256 lockedBps) external pure returns (uint256) {
        return lockedBps - 150; // exactly what the spec writes
    }
}

contract RT2_FeeDiscount is Test {
    FeeDiscountProbe probe = new FeeDiscountProbe();

    function test_RT2_C1_underflow_at_low_fee() public {
        assertEq(probe.discount(500), 350);
        vm.expectRevert(stdError.arithmeticError);
        probe.discount(100); // treasury lowered the fee to 1%: every MAD-bonded accept now reverts
    }
}
