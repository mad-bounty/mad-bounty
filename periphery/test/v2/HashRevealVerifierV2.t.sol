// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "../../src/v2/AdapterBaseV2.sol";
import {HashRevealVerifierV2} from "../../src/v2/HashRevealVerifierV2.sol";
import {PeripheryBaseV2} from "./PeripheryBaseV2.sol";

contract HashRevealVerifierV2Test is PeripheryBaseV2 {
    HashRevealVerifierV2 hr;
    bytes answer = bytes("0x9f2c6a1e44b7d0c3-high-entropy-answer");

    function setUp() public {
        _setUpCore();
        hr = new HashRevealVerifierV2(core);
    }

    function _init(uint32 w) internal view returns (bytes memory) {
        return abi.encode(keccak256(abi.encode(answer)), w);
    }

    function _setup() internal returns (uint256 id) {
        id = _post(address(hr), _init(6 hours));
        _claimSubmit(id, ev);
    }

    function test_coreView_and_atomicConfig() public {
        assertEq(address(hr.core()), address(core));
        uint256 id = _post(address(hr), _init(6 hours));
        assertTrue(hr.isConfigured(id));
        assertEq(hr.commitment(id), hr.commit(answer));
        assertEq(hr.revealWindow(id), 6 hours);
    }

    function test_badInit_reverts() public {
        MADBountyCoreV2.Params memory p = _params(address(hr), abi.encode(bytes32(0), uint32(6 hours)));
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.BadConfig.selector);
        core.post(p);
        p.verifierInit = _init(12 hours + 1);
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.BadConfig.selector);
        core.post(p);
        p.verifierInit = hex"1234"; // undecodable
        vm.prank(agent);
        vm.expectRevert();
        core.post(p);
    }

    function test_reveal_accepts() public {
        uint256 id = _setup();
        vm.prank(worker); hr.reveal(id, answer);
        _assertPaidWorker();
        _assertConservation();
    }

    function test_reveal_onlyWorker_rightAnswer_whileSubmitted() public {
        uint256 id = _post(address(hr), _init(6 hours));
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker);
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        hr.reveal(id, answer);
        vm.prank(worker); core.submit(id, ev);
        vm.prank(stranger);
        vm.expectRevert(HashRevealVerifierV2.NotWorker.selector);
        hr.reveal(id, answer);
        vm.prank(worker);
        vm.expectRevert(HashRevealVerifierV2.WrongAnswer.selector);
        hr.reveal(id, bytes("guess"));
    }

    function test_unrevealed_rejected_thenBurn() public {
        uint256 id = _setup();
        vm.expectRevert(AdapterBaseV2.TooEarly.selector);
        hr.rejectUnrevealed(id);
        vm.warp(hr.rejectableFrom(id));
        vm.prank(stranger); hr.rejectUnrevealed(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);
        assertEq(usdc.balanceOf(BURN), R + D);
        _assertConservation();
    }

    function test_lateReveal_beforeReject_stillWins() public {
        uint256 id = _setup();
        vm.warp(block.timestamp + 7 hours); // past window, but no one rejected yet
        vm.prank(worker); hr.reveal(id, answer);
        _assertPaidWorker();
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        hr.rejectUnrevealed(id);
    }

    function test_storedSubmittedAt_extensionDoesNotShiftWindow() public {
        uint256 id = _setup();
        uint64 sAt = core.submittedAt(id);
        vm.prank(agent); core.extendReview(id);
        vm.warp(uint256(sAt) + 6 hours);
        hr.rejectUnrevealed(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
    }

    /// D-6: core refuses an unconfigured adapter of this core, so the "never configured" state is unreachable.
    function test_unconfigured_postReverts() public {
        MADBountyCoreV2.Params memory p = _params(address(hr), "");
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
    }

    /// after an abandon + reopen, a NEW worker's window is measured from their own submission
    function test_reopenedBounty_newWorkerFreshWindow() public {
        uint256 id = _post(address(hr), _init(6 hours));
        vm.prank(worker); core.claim(id, 0, "");
        vm.warp(block.timestamp + WORK + 1);
        core.reclaimAbandoned(id);
        vm.prank(worker2); core.claim(id, 0, "");
        vm.warp(block.timestamp + 3 hours);
        vm.prank(worker2); core.submit(id, ev);
        assertEq(hr.rejectableFrom(id), block.timestamp + 6 hours);
        vm.prank(worker);
        vm.expectRevert(HashRevealVerifierV2.NotWorker.selector);
        hr.reveal(id, answer);
        vm.prank(worker2); hr.reveal(id, answer);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
        _assertConservation();
    }
}
