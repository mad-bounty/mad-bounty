// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "../../src/v2/AdapterBaseV2.sol";
import {OnchainCheckVerifierV2} from "../../src/v2/OnchainCheckVerifierV2.sol";
import {OnchainCheckVerifier} from "../../src/OnchainCheckVerifier.sol";
import {MADBountyCore} from "../../../src/MADBountyCore.sol";
import {PeripheryBaseV2} from "./PeripheryBaseV2.sol";

contract TargetV2 {
    uint256 internal value;
    function get() external view returns (uint256) { return value; }
    function set(uint256 v) external { value = v; }
    function burn() external view returns (uint256 x) { while (gasleft() > 1000) { x += value; } }
}

contract RejectUnmetCaller {
    function call(OnchainCheckVerifierV2 oc, uint256 id, uint256 g) external returns (bool ok) {
        (ok,) = address(oc).call{gas: g}(abi.encodeCall(OnchainCheckVerifierV2.rejectUnmet, (id)));
    }
}

contract OnchainCheckVerifierV2Test is PeripheryBaseV2 {
    OnchainCheckVerifierV2 oc;
    TargetV2 tgt;

    function setUp() public {
        _setUpCore();
        oc = new OnchainCheckVerifierV2(core);
        tgt = new TargetV2();
    }

    function _init(uint32 w) internal view returns (bytes memory) {
        return abi.encode(address(tgt), abi.encodeCall(TargetV2.get, ()), keccak256(abi.encode(uint256(42))), w);
    }

    function _setup() internal returns (uint256 id) {
        id = _post(address(oc), _init(6 hours));
        _claimSubmit(id, ev);
    }

    function test_coreView() public view {
        assertEq(address(oc.core()), address(core));
    }

    function test_atomicConfig() public {
        uint256 id = _post(address(oc), _init(6 hours));
        assertTrue(oc.isConfigured(id));
        (address t,, bytes32 h, uint32 w) = oc.config(id);
        assertEq(t, address(tgt));
        assertEq(h, keccak256(abi.encode(uint256(42))));
        assertEq(w, 6 hours);
    }

    function test_onPostOnlyCore() public {
        uint256 id = _setup();
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.NotCore.selector);
        oc.onPost(id, agent, _init(6 hours));
    }

    function test_badInitRevertsWholePost() public {
        uint256 before = usdc.balanceOf(agent);
        MADBountyCoreV2.Params memory p = _params(address(oc), _init(12 hours + 1)); // window + 12h > 1d review
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.BadConfig.selector);
        core.post(p);
        p.verifierInit = _init(1 hours - 1);
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.BadConfig.selector);
        core.post(p);
        // target without code, or the core itself
        p.verifierInit = abi.encode(makeAddr("eoa"), bytes(""), bytes32(0), uint32(6 hours));
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.BadConfig.selector);
        core.post(p);
        p.verifierInit = abi.encode(address(core), bytes(""), bytes32(0), uint32(6 hours));
        vm.prank(agent);
        vm.expectRevert(AdapterBaseV2.BadConfig.selector);
        core.post(p);
        assertEq(usdc.balanceOf(agent), before);
    }

    function test_happyPath_resolveAccepts() public {
        uint256 id = _setup();
        vm.expectRevert(OnchainCheckVerifierV2.CheckFailed.selector);
        oc.resolve(id);
        tgt.set(42);
        vm.prank(stranger); oc.resolve(id);
        _assertPaidWorker();
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
        _assertConservation();
    }

    function test_zeroWork_rejectUnmet_thenBurn() public {
        uint256 id = _setup();
        assertEq(oc.rejectableFrom(id), block.timestamp + 6 hours);
        vm.warp(block.timestamp + 6 hours - 1);
        vm.expectRevert(AdapterBaseV2.TooEarly.selector);
        oc.rejectUnmet(id);
        vm.warp(block.timestamp + 1);
        vm.prank(stranger); oc.rejectUnmet(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);
        assertEq(usdc.balanceOf(BURN), R + D);
        _assertConservation();
    }

    function test_cannotRejectPassingCheck() public {
        uint256 id = _setup();
        tgt.set(42);
        vm.warp(block.timestamp + 6 hours);
        vm.expectRevert(OnchainCheckVerifierV2.CheckPasses.selector);
        oc.rejectUnmet(id);
    }

    function test_resolveNeedsSubmitted() public {
        uint256 id = _post(address(oc), _init(6 hours));
        tgt.set(42);
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        oc.resolve(id);
        vm.prank(worker); core.claim(id, 0, "");
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        oc.resolve(id);
    }

    /// stored submittedAt: an extendReview does not move the reject cutoff (it is not derived from the deadline)
    function test_storedSubmittedAt_extensionDoesNotShiftWindow() public {
        uint256 id = _setup();
        uint64 sAt = core.submittedAt(id);
        vm.prank(agent); core.extendReview(id);
        assertEq(oc.rejectableFrom(id), uint256(sAt) + 6 hours);
        vm.warp(uint256(sAt) + 6 hours);
        oc.rejectUnmet(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
    }

    /// D-6: core refuses an unconfigured adapter of this core, so the "never configured" state is unreachable.
    function test_noConfig_postReverts() public {
        MADBountyCoreV2.Params memory p = _params(address(oc), "");
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
    }

    /// r3 F-2: gas starvation cannot turn a passing check into a reject
    function test_lowGasGuard() public {
        uint256 id = _setup();
        tgt.set(42);
        vm.warp(block.timestamp + 6 hours);
        RejectUnmetCaller c = new RejectUnmetCaller();
        for (uint256 g = 200_000; g < 1_100_000; g += 100_000) assertFalse(c.call(oc, id, g));
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Submitted));
    }

    /// C8: a v1 adapter reports a different core() → v2 post refuses it
    function test_C8_v1AdapterRefused() public {
        MADBountyCore v1 = MADBountyCore(makeAddr("v1core"));
        OnchainCheckVerifier v1oc = new OnchainCheckVerifier(v1);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(_params(address(v1oc), ""));
        // and an adapter of another v2 deployment too
        OnchainCheckVerifierV2 other = new OnchainCheckVerifierV2(MADBountyCoreV2(makeAddr("otherCore")));
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(_params(address(other), ""));
    }

    /// adapters never call requestRevision: the check of a resubmission still uses the latest submittedAt
    function test_onlySettleableWhileSubmitted_afterResolve() public {
        uint256 id = _setup();
        tgt.set(42);
        oc.resolve(id);
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        oc.rejectUnmet(id);
    }
}
