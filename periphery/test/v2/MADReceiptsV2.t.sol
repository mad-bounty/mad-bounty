// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {MADReceiptsV2} from "../../src/v2/MADReceiptsV2.sol";

/// Minimal ERC20 with burn (doubles as USDC and MAD).
contract RcptToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; _move(f, to, a); return true;
    }
    function burn(uint256 a) external { balanceOf[msg.sender] -= a; totalSupply -= a; }
    function _move(address f, address to, uint256 a) internal { balanceOf[f] -= a; balanceOf[to] += a; }
}

/// Stand-in Genesis sink: reports the MAD token.
contract RcptSink {
    address public token;
    constructor(address t) { token = t; }
}

/// Stand-in FeeRouter: accepts fees, books nothing. Keeps this suite independent of FeeRouter internals.
contract RcptRouter is IFeeRouterV2 {
    address public usdc;
    address public sink;
    uint256 public calls;
    constructor(address u, address s) { usdc = u; sink = s; }
    function onFee(uint256, address, uint256, uint256, address) external { calls++; }
}

contract MADReceiptsV2Test is Test {
    MADBountyCoreV2 core;
    MADReceiptsV2 rc;
    RcptToken usdc;
    RcptToken mad;
    RcptRouter router;

    address feeAdmin = makeAddr("feeAdmin");
    address agent = makeAddr("agent");
    address agent2 = makeAddr("agent2");
    address worker = makeAddr("worker");
    address worker2 = makeAddr("worker2");
    address verifier = makeAddr("verifier");
    address stranger = makeAddr("stranger");
    uint256 funderKey = 0xF00D;
    address funder;

    MADBountyCoreV2.Asset constant U = MADBountyCoreV2.Asset.USDC;
    MADBountyCoreV2.Asset constant M = MADBountyCoreV2.Asset.MAD;

    function setUp() public {
        usdc = new RcptToken();
        mad = new RcptToken();
        router = new RcptRouter(address(usdc), address(new RcptSink(address(mad))));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), router, feeAdmin, "ipfs://m2", bytes32(0));
        core.setMad(address(mad));
        rc = new MADReceiptsV2(core);
        funder = vm.addr(funderKey);
        address[6] memory who = [agent, agent2, worker, worker2, funder, stranger];
        for (uint256 i; i < who.length; ++i) {
            usdc.mint(who[i], 1_000_000e6);
            mad.mint(who[i], 10_000_000e18);
            vm.startPrank(who[i]);
            usdc.approve(address(core), type(uint256).max);
            mad.approve(address(core), type(uint256).max);
            vm.stopPrank();
        }
    }

    // ------------------------------------------------------------------ helpers

    function _p(MADBountyCoreV2.Asset a, uint96 r) internal view returns (MADBountyCoreV2.Params memory p) {
        p.verifier = verifier;
        p.reward = r;
        p.deposit = r / 10;
        p.workWindow = 1 days;
        p.reviewWindow = 1 days;
        p.openUntil = uint64(block.timestamp + 30 days);
        p.specHash = keccak256("spec");
        p.asset = a;
    }

    function _post(address who, MADBountyCoreV2.Asset a, uint96 r) internal returns (uint256 id) {
        MADBountyCoreV2.Params memory p = _p(a, r);
        vm.prank(who);
        id = core.post(p);
    }

    function _postUsdc(address who) internal returns (uint256) { return _post(who, U, 100e6); }

    function _claimSubmit(uint256 id, address w) internal {
        vm.prank(w); core.claim(id, 0, "");
        vm.prank(w); core.submit(id, keccak256("ev"));
    }

    function _accept(uint256 id, address w) internal {
        _claimSubmit(id, w);
        vm.prank(verifier); core.settle(id, true, bytes32(0));
    }

    function _rejectStand(uint256 id, address w) internal {
        _claimSubmit(id, w);
        vm.prank(verifier); core.settle(id, false, bytes32(0));
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);
    }

    function _abandon(uint256 id, address w) internal {
        vm.prank(w); core.claim(id, 0, "");
        vm.warp(block.timestamp + 1 days + 1);
        core.reclaimAbandoned(id);
    }

    function _ps(address a, MADBountyCoreV2.Asset x) internal view returns (MADReceiptsV2.PosterStats memory) {
        return rc.posterStats(a, x);
    }
    function _ws(address a, MADBountyCoreV2.Asset x) internal view returns (MADReceiptsV2.WorkerStats memory) {
        return rc.workerStats(a, x);
    }
    function _vs(address a, MADBountyCoreV2.Asset x) internal view returns (MADReceiptsV2.VerifierStats memory) {
        return rc.verifierStats(a, x);
    }

    // ------------------------------------------------------------------ guards

    function test_constructor_zeroCore() public {
        vm.expectRevert(MADReceiptsV2.BadCore.selector);
        new MADReceiptsV2(MADBountyCoreV2(address(0)));
    }

    function test_record_open_claimed_submitted_rejected_notTerminal() public {
        uint256 id = _postUsdc(agent);
        vm.expectRevert(MADReceiptsV2.NotTerminal.selector);
        rc.record(id);
        vm.prank(worker); core.claim(id, 0, "");
        vm.expectRevert(MADReceiptsV2.NotTerminal.selector);
        rc.record(id);
        vm.prank(worker); core.submit(id, keccak256("ev"));
        vm.expectRevert(MADReceiptsV2.NotTerminal.selector);
        rc.record(id);
        vm.prank(verifier); core.settle(id, false, bytes32(0));
        // Rejected is NOT terminal: the verifier can still reverse
        vm.expectRevert(MADReceiptsV2.NotTerminal.selector);
        rc.record(id);
    }

    function test_record_unknownId_notTerminal() public {
        vm.expectRevert(MADReceiptsV2.NotTerminal.selector);
        rc.record(999);
    }

    function test_record_double_reverts() public {
        uint256 id = _postUsdc(agent);
        _accept(id, worker);
        vm.prank(stranger); rc.record(id);
        vm.expectRevert(MADReceiptsV2.AlreadyRecorded.selector);
        rc.record(id);
    }

    function test_recordMany_skipsAndIsIdempotent() public {
        uint256 open = _postUsdc(agent);
        uint256 paid = _postUsdc(agent);
        _accept(paid, worker);
        uint256[] memory ids = new uint256[](4);
        ids[0] = open; ids[1] = paid; ids[2] = 999; ids[3] = paid;   // dup in the same call
        rc.recordMany(ids);
        rc.recordMany(ids);
        assertTrue(rc.recorded(paid));
        assertFalse(rc.recorded(open));
        assertEq(_ps(agent, U).posted, 1);
        assertEq(_ps(agent, U).paid, 1);
        assertEq(_ws(worker, U).paid, 1);
    }

    // ------------------------------------------------------------------ Paid paths (resolvedBy)

    function test_paid_verdict() public {
        uint256 id = _postUsdc(agent);
        _accept(id, worker);
        rc.record(id);
        MADReceiptsV2.PosterStats memory p = _ps(agent, U);
        assertEq(p.posted, 1); assertEq(p.paid, 1); assertEq(p.volumePaid, 100e6); assertEq(p.feePaid, 5e6);
        assertEq(p.distinctWorkers, 1); assertEq(p.timeouts, 0); assertEq(p.reversed, 0);
        MADReceiptsV2.WorkerStats memory w = _ws(worker, U);
        assertEq(w.paid, 1); assertEq(w.earned, 95e6); assertEq(w.feePaid, 5e6); assertEq(w.distinctPosters, 1);
        MADReceiptsV2.VerifierStats memory v = _vs(verifier, U);
        assertEq(v.judged, 1); assertEq(v.accepted, 1); assertEq(v.rejected, 0); assertEq(v.silent, 0);
        assertEq(rc.usdcFeePaid(agent), 5e6);
        assertEq(rc.firstAt(agent), block.timestamp);
    }

    function test_paid_timeout_isSilentNotJudged() public {
        uint256 id = _postUsdc(agent);
        _claimSubmit(id, worker);
        vm.warp(block.timestamp + 1 days + 1);
        core.payOnTimeout(id);
        rc.record(id);
        assertEq(_ps(agent, U).timeouts, 1);
        assertEq(_ws(worker, U).timeouts, 1);
        MADReceiptsV2.VerifierStats memory v = _vs(verifier, U);
        assertEq(v.silent, 1); assertEq(v.judged, 0); assertEq(v.accepted, 0);
    }

    function test_paid_reverse_countsReversedNotAccepted() public {
        uint256 id = _postUsdc(agent);
        _claimSubmit(id, worker);
        vm.prank(verifier); core.settle(id, false, bytes32(0));
        vm.prank(verifier); core.reverse(id, bytes32(0));
        rc.record(id);
        assertEq(_ps(agent, U).reversed, 1);
        assertEq(_ps(agent, U).paid, 1);
        assertEq(_ws(worker, U).reversed, 1);
        assertEq(_ws(worker, U).burned, 0);
        MADReceiptsV2.VerifierStats memory v = _vs(verifier, U);
        assertEq(v.reversed, 1); assertEq(v.judged, 1); assertEq(v.accepted, 0); assertEq(v.rejected, 0);
    }

    function test_paid_feeLoweredBountyUsesStoredFee() public {
        vm.prank(feeAdmin); core.lowerFee(100);
        uint256 id = _postUsdc(agent);
        _accept(id, worker);
        rc.record(id);
        assertEq(rc.usdcFeePaid(agent), 1e6);
        assertEq(_ws(worker, U).earned, 99e6);
    }

    // ------------------------------------------------------------------ Burned / Cancelled

    function test_burned_rejectStood() public {
        uint256 id = _postUsdc(agent);
        _rejectStand(id, worker);
        rc.record(id);
        MADReceiptsV2.PosterStats memory p = _ps(agent, U);
        assertEq(p.burned, 1); assertEq(p.paid, 0); assertEq(p.expiredBurned, 0);
        MADReceiptsV2.WorkerStats memory w = _ws(worker, U);
        assertEq(w.burned, 1); assertEq(w.depositBurned, 10e6); assertEq(w.paid, 0);
        MADReceiptsV2.VerifierStats memory v = _vs(verifier, U);
        assertEq(v.rejected, 1); assertEq(v.judged, 1);
        assertEq(rc.usdcFeePaid(agent), 0);
    }

    function test_cancelled_posterOnly() public {
        uint256 id = _postUsdc(agent);
        vm.prank(agent); core.cancel(id);
        rc.record(id);
        assertEq(_ps(agent, U).cancelled, 1);
        assertEq(_ps(agent, U).posted, 1);
        assertEq(_vs(verifier, U).judged, 0);
        assertEq(rc.firstAt(verifier), 0);
    }

    function test_expired_unsubmitted_isCancelled() public {
        uint256 id = _postUsdc(agent);
        vm.warp(block.timestamp + 30 days + 1);
        core.refundExpired(id);
        rc.record(id);
        assertEq(_ps(agent, U).cancelled, 1);
    }

    /// claim → submit → revision → walk away (abandon, reopens) → expire → Burned with no verdict.
    function test_expiredBurned_afterRevisionAbandon() public {
        uint256 id = _postUsdc(agent);
        _claimSubmit(id, worker);
        vm.prank(verifier); core.requestRevision(id, keccak256("fix"));
        vm.warp(block.timestamp + 1 days + 1);
        core.reclaimAbandoned(id);
        vm.warp(block.timestamp + 30 days);
        core.refundExpired(id);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Burned));
        rc.record(id);
        MADReceiptsV2.PosterStats memory p = _ps(agent, U);
        assertEq(p.expiredBurned, 1); assertEq(p.burned, 0);
        MADReceiptsV2.WorkerStats memory w = _ws(worker, U);
        assertEq(w.abandoned, 1); assertEq(w.burned, 0); assertEq(w.depositBurned, 10e6);
        assertEq(_vs(verifier, U).rejected, 0);   // no verdict ever burned it
        assertEq(_vs(verifier, U).judged, 0);
    }

    // ------------------------------------------------------------------ abandonments (cursor)

    function test_abandon_flushedAtTerminalRecord() public {
        uint256 id = _postUsdc(agent);
        _abandon(id, worker);
        _abandon(id, worker2);
        _accept(id, worker);   // worker re-claims and finishes
        rc.record(id);
        assertEq(_ws(worker, U).abandoned, 1);
        assertEq(_ws(worker2, U).abandoned, 1);
        assertEq(_ws(worker, U).paid, 1);
        assertEq(_ws(worker2, U).depositBurned, 10e6);
        assertEq(rc.abandonsRecorded(id), 2);
        assertEq(rc.pendingAbandons(id), 0);
    }

    function test_abandon_recordedWhileLive_thenNotDoubleCounted() public {
        uint256 id = _postUsdc(agent);
        _abandon(id, worker);
        assertEq(rc.pendingAbandons(id), 1);
        vm.prank(stranger); rc.recordAbandons(id);
        assertEq(_ws(worker, U).abandoned, 1);
        rc.recordAbandons(id);                    // idempotent no-op
        assertEq(_ws(worker, U).abandoned, 1);
        _abandon(id, worker2);                    // a later walk-away on the same bounty
        uint256[] memory ids = new uint256[](1); ids[0] = id;
        rc.recordMany(ids);                       // non-terminal → flushes only the new entry
        assertFalse(rc.recorded(id));
        assertEq(_ws(worker2, U).abandoned, 1);
        assertEq(_ws(worker, U).abandoned, 1);
        vm.prank(agent); core.cancel(id);         // allowed: never submitted
        rc.record(id);
        assertEq(_ws(worker, U).abandoned, 1);
        assertEq(_ws(worker2, U).abandoned, 1);
        assertEq(_ps(agent, U).cancelled, 1);
        assertEq(rc.abandonsRecorded(id), 2);
    }

    function test_abandon_sameWorkerTwice_countsTwice() public {
        uint256 id = _postUsdc(agent);
        _abandon(id, worker);
        _abandon(id, worker);
        rc.recordAbandons(id);
        assertEq(_ws(worker, U).abandoned, 2);
        assertEq(_ws(worker, U).depositBurned, 20e6);
    }

    function test_recordAbandons_noneIsNoop() public {
        uint256 id = _postUsdc(agent);
        rc.recordAbandons(id);
        rc.recordAbandons(12345);
        assertEq(rc.abandonsRecorded(id), 0);
    }

    // ------------------------------------------------------------------ asset split

    function test_madBounty_separateBucket_noUsdcFeeWeight() public {
        uint256 id = _post(agent, M, 1000e18);
        _accept(id, worker);
        rc.record(id);
        assertEq(_ps(agent, M).paid, 1);
        assertEq(_ps(agent, M).feePaid, 50e18);
        assertEq(_ws(worker, M).earned, 950e18);
        assertEq(_vs(verifier, M).accepted, 1);
        assertEq(_ps(agent, U).posted, 0);
        assertEq(_ws(worker, U).paid, 0);
        assertEq(_vs(verifier, U).judged, 0);
        assertEq(rc.usdcFeePaid(agent), 0);
    }

    function test_distinctWorkers_perAsset() public {
        uint256 a = _postUsdc(agent);
        uint256 b = _postUsdc(agent);
        uint256 c = _post(agent, M, 1000e18);
        _accept(a, worker); _accept(b, worker); _accept(c, worker);
        rc.record(a); rc.record(b); rc.record(c);
        assertEq(_ps(agent, U).distinctWorkers, 1);
        assertEq(_ps(agent, U).paid, 2);
        assertEq(_ps(agent, M).distinctWorkers, 1);
        assertEq(_ws(worker, U).distinctPosters, 1);
    }

    function test_selfDeal_flagged() public {
        uint256 id = _postUsdc(agent);
        _accept(id, agent);
        rc.record(id);
        assertEq(_ps(agent, U).selfDeals, 1);
        assertEq(_ps(agent, U).distinctWorkers, 0);
        assertEq(_ws(agent, U).selfDeals, 1);
    }

    // ------------------------------------------------------------------ funder vs poster (C7)

    function _postFor(address poster) internal returns (uint256 id) {
        MADBountyCoreV2.Params memory p = _p(U, 200e6);
        p.funder = funder;
        uint256 dl = block.timestamp + 1 hours;
        bytes32 digest = core.fundPostDigest(funder, poster, core.paramsHash(p), core.fundNonce(funder), dl);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(funderKey, digest);
        vm.prank(poster);
        id = core.postFor(p, dl, abi.encodePacked(r, s, v));
    }

    function test_postFor_statsKeyOnFunder() public {
        uint256 id = _postFor(agent2);
        _accept(id, worker);
        rc.record(id);
        assertEq(_ps(funder, U).posted, 1);
        assertEq(_ps(funder, U).paid, 1);
        assertEq(rc.usdcFeePaid(funder), 10e6);
        assertEq(_ps(agent2, U).posted, 0);
        assertEq(rc.usdcFeePaid(agent2), 0);
        assertEq(rc.postedForOthers(agent2, U), 1);
    }

    function test_postFor_workerIsPoster_isSelfDeal() public {
        uint256 id = _postFor(agent2);
        _accept(id, agent2);
        rc.record(id);
        assertEq(_ps(funder, U).selfDeals, 1);
        assertEq(_ps(funder, U).distinctWorkers, 0);
    }

    // ------------------------------------------------------------------ batch children

    function test_batchChildren_recordIndependently() public {
        MADBountyCoreV2.Params[] memory kids = new MADBountyCoreV2.Params[](3);
        for (uint256 i; i < 3; ++i) kids[i] = _p(U, 10e6);
        vm.prank(agent);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: keccak256("parent")}), kids);
        uint256 first = core.nextId() - 3;
        _accept(first, worker);
        vm.prank(agent); core.cancel(first + 1);
        uint256[] memory ids = new uint256[](3);
        ids[0] = first; ids[1] = first + 1; ids[2] = first + 2;
        rc.recordMany(ids);
        assertEq(_ps(agent, U).posted, 2);
        assertEq(_ps(agent, U).paid, 1);
        assertEq(_ps(agent, U).cancelled, 1);
        assertFalse(rc.recorded(first + 2));
    }

    // ------------------------------------------------------------------ fuzz: conservation of counts

    /// Random terminal paths: posted == paid + burned + expiredBurned + cancelled, and
    /// verifier.judged == accepted + rejected + reversed, for every run.
    function testFuzz_countsConserve(uint8[8] memory paths) public {
        uint256[] memory ids = new uint256[](8);
        for (uint256 i; i < 8; ++i) {
            uint256 id = _postUsdc(agent);
            ids[i] = id;
            uint8 k = paths[i] % 6;
            if (k == 0) _accept(id, worker);
            else if (k == 1) _rejectStand(id, worker);
            else if (k == 2) { vm.prank(agent); core.cancel(id); }
            else if (k == 3) {
                _claimSubmit(id, worker);
                vm.warp(block.timestamp + 1 days + 1);
                core.payOnTimeout(id);
            } else if (k == 4) {
                _claimSubmit(id, worker);
                vm.prank(verifier); core.settle(id, false, bytes32(0));
                vm.prank(verifier); core.reverse(id, bytes32(0));
            } else {
                _abandon(id, worker2);
                _accept(id, worker);
            }
        }
        rc.recordMany(ids);
        MADReceiptsV2.PosterStats memory p = _ps(agent, U);
        assertEq(p.posted, 8);
        assertEq(p.posted, p.paid + p.burned + p.expiredBurned + p.cancelled);
        MADReceiptsV2.VerifierStats memory v = _vs(verifier, U);
        assertEq(v.judged, v.accepted + v.rejected + v.reversed);
        assertEq(p.paid, v.accepted + v.reversed + v.silent);
        MADReceiptsV2.WorkerStats memory w = _ws(worker, U);
        assertEq(w.paid, p.paid);
        assertEq(rc.usdcFeePaid(agent), uint256(p.paid) * 5e6);
    }
}
