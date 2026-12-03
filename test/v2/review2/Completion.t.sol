// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CoreV2Base} from "../CoreV2.t.sol";
import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {MADReceiptsV2} from "../../../periphery/src/v2/MADReceiptsV2.sol";

/// Focused continuation of Phase 4 cross-check #2; no token-contract claims.
contract Completion is CoreV2Base {
    function setUp() public { vm.warp(1_000_000); _deploy(); }

    // §12.2/12.6: an agent posting with a separate funder cannot inherit its fee weight.
    function test_OK_receiptsWeightActualFunderNotPosterOrVerifier() public {
        MADReceiptsV2 receipts = new MADReceiptsV2(core);
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.funder = funder;
        uint256 dl = _now() + 1 days;
        bytes memory sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        vm.prank(agent); uint256 id = core.postFor(p, dl, sig);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        vm.prank(stranger); receipts.record(id);
        assertEq(receipts.usdcFeePaid(funder), 5e6);
        assertEq(receipts.usdcFeePaid(agent), 0);
        assertEq(receipts.usdcFeePaid(verifier), 0);
        assertEq(receipts.posterStats(funder, MADBountyCoreV2.Asset.USDC).posted, 1);
        assertEq(receipts.postedForOthers(agent, MADBountyCoreV2.Asset.USDC), 1);
        assertEq(receipts.workerStats(worker, MADBountyCoreV2.Asset.USDC).feePaid, 5e6);
        _conserve();
    }

    // §12.6: fees are weighted by USDC alone, regardless of equal numeric MAD-token fees.
    function test_OK_madFeeAndUnpaidUSDCOutcomesNeverAddUSDCWeight() public {
        MADReceiptsV2 receipts = new MADReceiptsV2(core);
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(500e18, 50e18);
        p.asset = MADBountyCoreV2.Asset.MAD;
        uint256 madId = _postP(p);
        _claimSubmit(madId);
        vm.prank(verifier); core.settle(madId, true, 0);
        vm.prank(stranger); receipts.record(madId);
        assertEq(receipts.posterStats(agent, MADBountyCoreV2.Asset.MAD).feePaid, 25e18);
        assertEq(receipts.usdcFeePaid(agent), 0);

        uint256 burned = _post(100e6, 10e6);
        _claimSubmit(burned);
        vm.prank(verifier); core.settle(burned, false, 0);
        vm.warp(_b(burned).deadline + 1);
        vm.prank(stranger); core.finalizeReject(burned);
        vm.prank(stranger); receipts.record(burned);
        assertEq(receipts.usdcFeePaid(agent), 0);

        uint256 cancelled = _post(100e6, 10e6);
        vm.prank(agent); core.cancel(cancelled);
        receipts.record(cancelled);
        assertEq(receipts.usdcFeePaid(agent), 0);
        _conserve();
    }

    // Permissionless exits: a caller cannot force a different outcome by starving the router hook;
    // an inadequate gas budget reverts atomically, while a normal keeper completes settlement.
    function test_OK_lowGasTimeoutIsAtomicAndKeeperCanComplete() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.warp(_b(id).deadline + 1);
        uint256 balance = usdc.balanceOf(worker);
        vm.prank(stranger);
        (bool low,) = address(core).call{gas: 130_000}(abi.encodeCall(core.payOnTimeout, (id)));
        assertFalse(low, "low gas must not cause partial settlement");
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Submitted));
        assertEq(usdc.balanceOf(worker), balance);
        vm.prank(stranger); core.payOnTimeout(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
        assertEq(_b(id).feePaid, 5e6);
        assertEq(usdc.balanceOf(worker) - balance, 105e6);
        _conserve();
    }

    // No router hook on reject/expiry: any outsider can finalize even with a cold FeeRouter.
    function test_OK_outsiderFinalizesRejectAndExpiredWithoutRouterHook() public {
        uint256 rejected = _post(100e6, 10e6);
        _claimSubmit(rejected);
        vm.prank(verifier); core.settle(rejected, false, 0);
        vm.warp(_b(rejected).deadline + 1);
        vm.prank(stranger); core.finalizeReject(rejected);
        assertEq(uint8(_state(rejected)), uint8(MADBountyCoreV2.State.Burned));
        assertEq(usdc.balanceOf(BURN), 110e6);
        uint256 expired = _post(100e6, 10e6);
        vm.warp(_b(expired).openUntil + 1);
        vm.prank(stranger); core.refundExpired(expired);
        assertEq(uint8(_state(expired)), uint8(MADBountyCoreV2.State.Cancelled));
        _conserve();
    }
}
