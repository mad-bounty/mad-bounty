// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../MADBountyCore.t.sol";
import {FeeRouter} from "../../src/v2/FeeRouter.sol";

/// Stand-in for the v2 core settlement path (rev 3, no credit): full fee to router, then onFee.
contract CoreStub {
    FeeRouter public r;
    MockUSDC public usdc;
    uint256 public nextId;
    mapping(uint256 => uint256) public feePaid;

    constructor(FeeRouter r_, MockUSDC u) { r = r_; usdc = u; }

    function settle(address funder, address worker, uint256 reward, address referrer)
        external
        returns (uint256 fee)
    {
        uint256 id = ++nextId;
        fee = reward * 500 / 10_000;
        usdc.transfer(worker, reward - fee);
        usdc.transfer(address(r), fee);
        feePaid[id] = fee;
        r.onFee(id, funder, fee, reward, referrer);
    }
}

contract SinkStub {
    function doLaunch(FeeRouter r) external returns (uint256) { return r.launch(); }
    function doBuyback(FeeRouter r) external returns (uint256) { return r.pullBuyback(); }
}

contract FeeRouterTest is Test {
    MockUSDC usdc;
    FeeRouter r;
    CoreStub core;
    SinkStub sink;
    address ops = address(0x0915);
    address team = address(0x7EA);
    address alice = address(0xA11CE);
    address panel = address(0x9A9E1);
    address integ = address(0x1A7E6);

    function setUp() public {
        usdc = new MockUSDC();
        address[] memory t = new address[](1);
        t[0] = team;
        sink = new SinkStub();
        r = new FeeRouter(IERC20(address(usdc)), ops, t, address(sink));
        core = new CoreStub(r, usdc);
        r.setCore(address(core));
    }

    function _settle(address funder, uint256 reward, address ref) internal returns (uint256) {
        usdc.mint(address(core), reward);
        return core.settle(funder, address(0xB0B), reward, ref);
    }

    function _fillReserve() internal {
        // $10k reserve = $200k of GMV at 5%, no sub/ref
        for (uint256 i; i < 200; ++i) _settle(address(uint160(0x4000 + i)), 1_000e6, address(0));
    }

    function _invariant() internal view {
        assertEq(usdc.balanceOf(address(r)), r.opsOwed() + r.payablesTotal() + r.reserve(), "balance == obligations");
    }

    function test_setOnce_and_access() public {
        vm.expectRevert(FeeRouter.AlreadySet.selector);
        r.setCore(address(1));
        vm.expectRevert(FeeRouter.NotCore.selector);
        r.onFee(1, alice, 1, 1, address(0));
        vm.prank(alice);
        vm.expectRevert(FeeRouter.NotDeployer.selector);
        r.setCore(address(2));
        assertEq(r.sink(), address(sink), "sink fixed at construction, no setter");
    }

    /// onFee refuses to book USDC that never arrived (a faulty core can't mint unbacked allocation).
    function test_onFee_requiresBacking() public {
        vm.prank(address(core));
        vm.expectRevert(FeeRouter.Unbacked.selector);
        r.onFee(1, alice, 5e6, 100e6, address(0));
    }

    // ------------------------------------------------------------------ sunset (V2-SPEC G-1)
    function test_sunset_tooEarly_thenRefundsAtP0() public {
        _settle(alice, 100e6, integ);                 // reserve 4.5, alice 2,250 MAD
        _settle(team, 100e6, address(0));             // +5 reserve, no allocation
        vm.expectRevert(FeeRouter.TooEarly.selector);
        r.sunset();
        vm.warp(r.SUNSET_AT());
        r.sunset();
        assertEq(r.reserve(), 4.5e6, "reserve == allocation x P0");
        assertEq(r.opsOwed(), 5e6, "team-funded remainder to ops");
        vm.prank(alice); r.claimRefund();
        assertEq(usdc.balanceOf(alice), 4.5e6, "exact USDC backing returned");
        vm.prank(alice);
        vm.expectRevert(FeeRouter.NothingToRefund.selector);
        r.claimRefund();
        vm.expectRevert(FeeRouter.Closed.selector);
        sink.doLaunch(r);
        _invariant();
    }

    function test_sunset_afterwards_feesGoToOps_noAllocation() public {
        vm.warp(r.SUNSET_AT());
        r.sunset();
        _settle(alice, 100e6, integ);
        assertEq(r.allocationOf(alice), 0);
        assertEq(r.opsOwed(), 4.5e6);
        assertEq(r.reserve(), 0);
        usdc.mint(address(r), 1e6); r.sync();
        assertEq(r.opsOwed(), 5.5e6, "stray USDC never inflates the refund pool");
        _invariant();
    }

    function test_noSunsetAfterLaunch() public {
        _fillReserve();
        sink.doLaunch(r);
        vm.warp(r.SUNSET_AT());
        vm.expectRevert(FeeRouter.Closed.selector);
        r.sunset();
    }

    function test_noUsdcBackToFunder_fullFeeToReserve_preLaunch() public {
        uint256 fee = _settle(alice, 100e6, address(0));
        assertEq(fee, 5e6);
        assertEq(usdc.balanceOf(alice), 0, "no credit, no rebate");
        assertEq(r.reserve(), 5e6);
        assertEq(r.opsOwed(), 0, "no ops cut before launch");
        assertEq(r.allocationOf(alice), 2_500e18, "$5 / $0.002 = 2,500 MAD");
        _invariant();
    }

    function test_referral_paysOnce_andExcludesCash() public {
        _settle(alice, 100e6, integ);   // fee 5: ref 0.5 -> 4.5 to reserve
        assertEq(r.referralOwed(integ), 0.5e6);
        assertEq(r.reserve(), 4.5e6);
        assertEq(r.allocationOf(alice), 2_250e18, "$4.5 / $0.002");
        vm.prank(integ); r.claimReferral();
        assertEq(usdc.balanceOf(integ), 0.5e6);
        _invariant();
    }

    /// A funder that names itself as referrer gets nothing back (the obvious self-deal is blocked).
    function test_selfReferral_paysNothing() public {
        _settle(alice, 100e6, alice);
        assertEq(r.referralOwed(alice), 0);
        assertEq(r.reserve(), 5e6);
    }

    function test_noVerifierSubsidyInV2() public {
        // v2 pays Panel verifiers nothing: the protocol has no registry, so a subsidy would be self-servable.
        _settle(alice, 1_000e6, address(0));
        assertEq(usdc.balanceOf(panel), 0);
        assertEq(r.reserve(), 50e6, "the whole fee minus referral funds the reserve pre-launch");
    }

    function test_team_noAllocation_noGate() public {
        _settle(team, 100e6, address(0));
        assertEq(r.allocationOf(team), 0);
        assertEq(r.externalNetFees(), 0);
        assertEq(r.reserve(), 5e6, "team fees still fund the LP");
    }

    function test_gateCounters() public {
        _settle(alice, 100e6, address(0));
        _settle(alice, 100e6, address(0));
        _settle(address(0xF00), 19e6, address(0));
        assertEq(r.externalFunders(), 1, "distinct, >= $20 only");
        assertEq(r.externalNetFees(), 10.95e6);
    }

    function test_launchBlockedBelowTarget() public {
        _settle(alice, 1_000e6, address(0));
        assertFalse(r.reserveReady());
        vm.expectRevert(FeeRouter.BelowTarget.selector);
        sink.doLaunch(r);
        vm.expectRevert(FeeRouter.NotSink.selector);
        r.launch();
    }

    function test_launch_atTarget_thenOpsAndBuyback() public {
        _fillReserve();
        assertTrue(r.reserveReady());
        uint256 a = r.allocationTotal();
        assertEq(a, 5_000_000e18, "$10k / $0.002 = 5M MAD");
        assertEq(sink.doLaunch(r), 10_000e6);
        _settle(alice, 100e6, address(0));
        assertEq(r.opsOwed(), 1.5e6, "30% ops post-launch");
        assertEq(r.reserve(), 3.5e6, "70% buyback");
        assertEq(r.allocationOf(alice), 0, "no allocation after launch");
        assertEq(r.allocationTotal(), a, "frozen");
        assertEq(sink.doBuyback(r), 3.5e6);
        _invariant();
    }

    function test_allocationCap() public {
        // 10M MAD cap = $20k of basis = $400k GMV
        for (uint256 i; i < 450; ++i) _settle(address(uint160(0x5000 + i)), 1_000e6, address(0));
        assertEq(r.allocationTotal(), r.ALLOC_CAP());
        assertGt(r.reserve(), 20_000e6, "fees beyond the cap still deepen the LP");
    }

    function test_sync() public {
        usdc.mint(address(r), 7e6);
        r.sync();
        assertEq(r.reserve(), 7e6);
        _invariant();
    }

    /// Self-dealer as funder + Panel sybil + referrer: USDC back + MAD at P0 == fee paid, never more.
    function test_selfDealer_breaksEvenAtP0_neverProfits() public {
        address me = address(0xDEA1);
        address sybil = address(0x51B);
        uint256 paid;
        for (uint256 i; i < 200; ++i) paid += _settle(me, 20e6, sybil);
        uint256 cashBack = r.referralOwed(sybil);
        uint256 madValue = r.allocationOf(me) * r.P0() / 1e18;
        assertLe(cashBack + madValue, paid, "value at P0 <= fee paid");
        assertApproxEqAbs(cashBack + madValue, paid, 200, "== fee (rounding only)");
    }

    function testFuzz_conservation(uint96[8] memory rewards, uint8 seed) public {
        address[3] memory who = [alice, team, address(0xC0C0)];
        for (uint256 i; i < 8; ++i) {
            uint256 rw = bound(uint256(rewards[i]), 1e6, 1_000e6);
            address ref = (seed >> ((i + 3) % 8)) & 1 == 1 ? integ : address(0);
            _settle(who[(uint256(seed) + i) % 3], rw, ref);
            _invariant();
            assertGe(r.reserve() * 1e18, r.allocationTotal() * r.P0(), "reserve backs allocation at P0");
        }
    }
}

contract FeeRouterHandler is Test {
    FeeRouter r; CoreStub core; MockUSDC usdc; SinkStub sink;
    address[4] actors = [address(0xA1), address(0xA2), address(0xA3), address(0xA4)];
    uint256 public calls;
    uint256 public launches;

    constructor(FeeRouter r_, CoreStub c, MockUSDC u, SinkStub s) { r = r_; core = c; usdc = u; sink = s; }

    function settle(uint256 a, uint256 rw, uint256 s, uint256 q) external {
        a = a % 4;
        rw = bound(rw, 1e6, 1_000e6);
        usdc.mint(address(core), rw);
        core.settle(actors[a], address(0xB0B), rw, q % 3 == 0 ? actors[(a + 2) % 4] : address(0));
        ++calls;
    }
    function claimRef(uint256 a) external { vm.prank(actors[a % 4]); r.claimReferral(); }
    function claimOps() external { r.claimOps(); }
    function stray(uint256 x) external { usdc.mint(address(r), bound(x, 0, 3_000e6)); r.sync(); } // makes launch reachable
    function tryLaunch() external {
        if (!r.launched() && !r.sunsetted() && r.reserveReady()) { sink.doLaunch(r); ++launches; }
    }
    uint256 public sunsets;
    function trySunset(uint256 t) external {
        if (t % 50 != 0) return;                      // rare: most runs exercise launch
        if (r.launched() || r.sunsetted()) return;
        vm.warp(r.SUNSET_AT());
        r.sunset(); ++sunsets;
    }
    function refund(uint256 a) external {
        if (!r.sunsetted() || r.allocationOf(actors[a % 4]) == 0) return;
        vm.prank(actors[a % 4]); r.claimRefund();
    }
    function buyback() external { if (r.launched()) sink.doBuyback(r); }
}

contract FeeRouterInvariant is StdInvariant, Test {
    FeeRouter r; CoreStub core; MockUSDC usdc; FeeRouterHandler h; SinkStub sink;

    function setUp() public {
        usdc = new MockUSDC();
        sink = new SinkStub();
        r = new FeeRouter(IERC20(address(usdc)), address(0x0915), new address[](0), address(sink));
        core = new CoreStub(r, usdc);
        r.setCore(address(core));
        h = new FeeRouterHandler(r, core, usdc, sink);
        targetContract(address(h));
    }

    function invariant_balanceEqualsObligations() public view {
        assertEq(usdc.balanceOf(address(r)), r.opsOwed() + r.payablesTotal() + r.reserve());
    }

    /// Pre-launch every allocated MAD is backed by its fee at P0 inside the reserve.
    function invariant_reserveBacksAllocation() public view {
        if (!r.launched()) assertGe(r.reserve() * 1e18, r.allocationTotal() * r.P0());   // pre-launch AND post-sunset
        assertLe(r.allocationTotal(), r.ALLOC_CAP());
    }

    function invariant_campaignNotVacuous() public view {
        if (h.calls() == 0) return;
        assertGt(r.gmvPaid(), 0);
    }

    function afterInvariant() public view {
        console.log("settles", h.calls(), "launches", h.launches());
        console.log("sunsets", h.sunsets());
    }
}
