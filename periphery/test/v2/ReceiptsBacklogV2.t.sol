// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2} from "../../../src/v2/MADBountyCoreV2.sol";
import {MADReceiptsV2} from "../../src/v2/MADReceiptsV2.sol";
import {RcptToken, RcptSink, RcptRouter} from "./MADReceiptsV2.t.sol";

/// IMD-6 (12-04): a large abandonment backlog on one bounty must not brick record / recordAbandons /
/// recordMany. Builds N abandonments by distinct workers, then checks every entry point fits under the
/// EIP-7825 per-transaction gas cap and that bounded draining books each entry exactly once.
contract ReceiptsBacklogV2Test is Test {
    MADBountyCoreV2 core;
    MADReceiptsV2 rc;
    RcptToken usdc;
    RcptToken mad;

    address feeAdmin = makeAddr("feeAdmin");
    address agent = makeAddr("agent");
    address verifier = makeAddr("verifier");

    uint256 constant N = 200;
    uint256 constant TX_GAS_CAP = 16_777_216; // EIP-7825
    uint96 constant R = 100e6;
    uint96 constant D = 10e6;
    MADBountyCoreV2.Asset constant U = MADBountyCoreV2.Asset.USDC;

    uint256 id;

    function setUp() public {
        usdc = new RcptToken();
        mad = new RcptToken();
        RcptRouter router = new RcptRouter(address(usdc), address(new RcptSink(address(mad))));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), router, feeAdmin, "ipfs://m2", bytes32(0));
        core.setMad(address(mad));
        rc = new MADReceiptsV2(core);

        usdc.mint(agent, 1_000e6);
        vm.prank(agent); usdc.approve(address(core), type(uint256).max);

        MADBountyCoreV2.Params memory p;
        p.verifier = verifier;
        p.reward = R;
        p.deposit = D;
        p.workWindow = 1 hours;             // MIN_WORK: cheapest griefing cadence
        p.reviewWindow = 1 days;
        p.openUntil = uint64(block.timestamp + 30 days);
        p.specHash = keccak256("spec");
        p.asset = U;
        vm.prank(agent);
        id = core.post(p);

        uint256 t = block.timestamp;     // tracked locally: via_ir may cache block.timestamp across vm.warp
        for (uint256 i; i < N; ++i) {
            address w = _w(i);
            usdc.mint(w, D);
            vm.startPrank(w);
            usdc.approve(address(core), type(uint256).max);
            core.claim(id, 0, "");
            vm.stopPrank();
            t += 1 hours + 1;
            vm.warp(t);
            core.reclaimAbandoned(id);
        }
        assertEq(core.abandonCount(id), N);
        assertEq(rc.pendingAbandons(id), N);
    }

    function _w(uint256 i) internal pure returns (address) { return address(uint160(0x10000 + i)); }

    function _cancel() internal {
        vm.prank(agent); core.cancel(id);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Cancelled));
    }

    function _assertDrained() internal view {
        assertEq(rc.abandonsRecorded(id), N);
        assertEq(rc.pendingAbandons(id), 0);
        for (uint256 i; i < N; ++i) {
            MADReceiptsV2.WorkerStats memory s = rc.workerStats(_w(i), U);
            assertEq(s.abandoned, 1, "each entry booked exactly once");
            assertEq(s.depositBurned, D, "depositBurned == D per entry");
        }
    }

    /// (a) record(id) on a terminal bounty with a 200-entry backlog fits under the per-tx gas cap.
    function test_backlog_record_fitsUnderTxCap() public {
        _cancel();
        uint256 g = gasleft();
        rc.record{gas: TX_GAS_CAP}(id);
        uint256 used = g - gasleft();
        emit log_named_uint("record(id) gas with 200 pending", used);
        assertLt(used, TX_GAS_CAP);
        assertTrue(rc.recorded(id));
        assertEq(rc.posterStats(agent, U).cancelled, 1);
        // drain whatever record left pending, then everything is booked once
        while (rc.pendingAbandons(id) > 0) rc.recordAbandons{gas: TX_GAS_CAP}(id);
        _assertDrained();
    }

    /// (a') the single-arg recordAbandons(id) fits under the cap while the bounty is still live.
    function test_backlog_recordAbandons_fitsUnderTxCap() public {
        uint256 g = gasleft();
        rc.recordAbandons{gas: TX_GAS_CAP}(id);
        uint256 used = g - gasleft();
        emit log_named_uint("recordAbandons(id) gas with 200 pending", used);
        assertLt(used, TX_GAS_CAP);
        while (rc.pendingAbandons(id) > 0) rc.recordAbandons{gas: TX_GAS_CAP}(id);
        _assertDrained();
    }

    /// (a'') recordMany([id]) fits under the cap on a terminal bounty.
    function test_backlog_recordMany_fitsUnderTxCap() public {
        _cancel();
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        uint256 g = gasleft();
        rc.recordMany{gas: TX_GAS_CAP}(ids);
        uint256 used = g - gasleft();
        emit log_named_uint("recordMany([id]) gas with 200 pending", used);
        assertLt(used, TX_GAS_CAP);
        assertTrue(rc.recorded(id));
        // recordMany keeps draining a recorded bounty's backlog
        while (rc.pendingAbandons(id) > 0) rc.recordMany{gas: TX_GAS_CAP}(ids);
        _assertDrained();
    }

    /// (b)+(c) bounded drains in uneven batches book every entry exactly once, in order, cursor exact.
    function test_backlog_boundedDrain_exactOnce() public {
        uint256[5] memory batches = [uint256(0), 1, 37, 63, 500]; // 0 = no-op, 500 > remaining
        uint256 cursor;
        for (uint256 k; k < batches.length; ++k) {
            uint256 expect = batches[k];
            if (expect > N - cursor) expect = N - cursor;
            for (uint256 j; j < expect; ++j) {
                vm.expectEmit(true, true, false, true, address(rc));
                emit MADReceiptsV2.AbandonRecorded(id, cursor + j, _w(cursor + j), D);
            }
            rc.recordAbandons{gas: TX_GAS_CAP}(id, batches[k]);
            cursor += expect;
            assertEq(rc.abandonsRecorded(id), cursor, "cursor advances by exactly the booked count");
            if (cursor < N) {
                assertEq(rc.workerStats(_w(cursor), U).abandoned, 0, "next entry not yet booked");
            }
        }
        _assertDrained();
        // fully drained: further calls on every entry point are no-ops (no double count)
        rc.recordAbandons(id, 50);
        rc.recordAbandons(id);
        _cancel();
        rc.record(id);
        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        rc.recordMany(ids);
        _assertDrained();
    }
}
