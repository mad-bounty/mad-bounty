// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCore} from "../../src/MADBountyCore.sol";
import {PeripheryBase} from "../../periphery/test/PeripheryBase.sol";

/// Game-theory facts about the LIVE v1 core that every verifier option inherits (docs/V2-SPEC.md §3, research record: docs/proposals/archive/TOKENOMICS-v3-RND.md §21).
/// Reward 100, deposit 10, fee 5%, BURN mode.
contract GameTheoryTest is PeripheryBase {
    address judge = makeAddr("posterJudge");
    uint256 constant T0 = 1_000_000;

    function setUp() public {
        vm.warp(T0);
        _setUpCore();
    }

    function _postSelfJudged() internal returns (uint256 id) {
        vm.prank(agent);
        id = core.post(_params(agent, 100e6, 10e6, MADBountyCore.RejectMode.Burn));
    }

    /// G-A: a poster-judge is out exactly R whether it accepts or rejects -> rejecting earns it nothing.
    function test_posterIndifferent_acceptVsReject() public {
        uint256 a0 = usdc.balanceOf(agent);
        uint256 id1 = _postSelfJudged();
        _claimSubmit(id1, ev);
        vm.prank(agent); core.settle(id1, true);
        uint256 costAccept = a0 - usdc.balanceOf(agent);

        uint256 a1 = usdc.balanceOf(agent);
        uint256 id2 = _postSelfJudged();
        _claimSubmit(id2, ev);
        vm.prank(agent); core.settle(id2, false);
        vm.warp(T0 + 10 days);
        core.finalizeReject(id2);
        uint256 costReject = a1 - usdc.balanceOf(agent);

        assertEq(costAccept, 100e6);
        assertEq(costReject, 100e6, "reject saves the poster nothing");
    }

    /// G-B: claim-and-junk grief. Once a submission exists the poster can't cancel; R is gone either way.
    /// Damage to the poster = R; cost to the griefer = D (if rejected). Ratio R/D = 10x here, 50x at the 2% floor.
    function test_grief_junkSubmission_costsPosterR_griefersD() public {
        uint256 id = _postSelfJudged();
        uint256 w0 = usdc.balanceOf(worker);
        _claimSubmit(id, keccak256("junk"));
        vm.prank(agent);
        vm.expectRevert();
        core.cancel(id);
        vm.prank(agent); core.settle(id, false);
        vm.warp(T0 + 10 days);
        core.finalizeReject(id);
        assertEq(w0 - usdc.balanceOf(worker), 10e6, "griefer loses only D");
        assertEq(uint8(_state(id)), uint8(MADBountyCore.State.Burned), "poster's R destroyed");
    }

    /// G-C: silence pays the worker, junk included. Any verifier that may go quiet pays junk with that probability.
    function test_silencePaysJunk() public {
        uint256 id = _postSelfJudged();
        _claimSubmit(id, keccak256("junk"));
        vm.warp(T0 + 10 days);
        core.payOnTimeout(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCore.State.Paid));
    }

    /// claimAuthorizer closes G-B: only addresses the poster signed for can claim.
    function test_claimAuthorizer_blocksStrangerGrief() public {
        MADBountyCore.Params memory p = _params(agent, 100e6, 10e6, MADBountyCore.RejectMode.Burn);
        p.claimAuthorizer = judge;
        vm.prank(agent);
        uint256 id = core.post(p);
        vm.prank(worker);
        vm.expectRevert();
        core.claim(id, block.timestamp + 1 hours, "");
    }
}
