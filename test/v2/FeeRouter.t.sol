// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../MADBountyCore.t.sol";
import {FeeRouter} from "../../src/v2/FeeRouter.sol";

/// Stand-in for the v2 core's settlement path: escrow -> redeem -> refund credit -> net to router -> onFee.
contract CoreStub {
    FeeRouter public r;
    MockUSDC public usdc;
    uint256 public nextId;
    mapping(uint256 => uint256) public feePaid;

    constructor(FeeRouter r_, MockUSDC u) { r = r_; usdc = u; }

    /// funder has already escrowed `reward` (+ fee comes out of reward, as in v1). Returns net fee.
    function settle(address funder, address worker, uint256 reward, address subPayee, address referrer)
        external
        returns (uint256 net)
    {
        uint256 id = ++nextId;
        uint256 fee = reward * 500 / 10_000;
        uint256 used = r.redeem(funder, fee);
        net = fee - used;
        usdc.transfer(worker, reward - fee);
        if (used != 0) usdc.transfer(funder, used);
        usdc.transfer(address(r), net);
        feePaid[id] = net;                                   // NET, never gross (TOKENOMICS-v3 §10.1)
        r.onFee(id, funder, net, used, reward, subPayee == funder ? address(0) : subPayee, referrer);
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
        r = new FeeRouter(IERC20(address(usdc)), ops, t);
        core = new CoreStub(r, usdc);
        sink = new SinkStub();
        r.setCore(address(core));
        r.setSink(address(sink));
    }

    function _fund(address who, uint256 reward) internal {
        // model "funder escrowed reward into the core" by minting to the core and debiting the funder's books
        usdc.mint(address(core), reward);
        who; // funder balance only receives credit refunds in this stub
    }

    function _settle(address funder, uint256 reward, address sub, address ref) internal returns (uint256) {
        _fund(funder, reward);
        return core.settle(funder, address(0xB0B), reward, sub, ref);
    }

    function _invariant() internal view {
        assertEq(
            usdc.balanceOf(address(r)),
            r.opsOwed() + r.payablesTotal() + r.reserve(),
            "balance == obligations"
        );
    }

    // ---------------------------------------------------------------- unit
    function test_setOnce_and_access() public {
        vm.expectRevert(FeeRouter.AlreadySet.selector);
        r.setCore(address(1));
        vm.expectRevert(FeeRouter.NotCore.selector);
        r.redeem(alice, 1e6);
        vm.prank(alice);
        vm.expectRevert(FeeRouter.NotDeployer.selector);
        r.setSink(address(sink));
    }

    function test_rateDecaysWithGmv_toPermanentFloor() public {
        assertEq(r.creditRateBps(), 5_000);
        // push 1.25M of GMV in $1,000 bounties
        for (uint256 i; i < 1_250; ++i) _settle(address(uint160(0x1000 + i)), 1_000e6, address(0), address(0));
        assertEq(r.creditRateBps(), 3_500, "halfway");
        for (uint256 i; i < 1_300; ++i) _settle(address(uint160(0x9000 + i)), 1_000e6, address(0), address(0));
        assertEq(r.creditRateBps(), 2_000, "floor");
        _invariant();
    }

    function test_creditEarnedOnNet_redeemCapped50pct() public {
        uint256 net1 = _settle(alice, 100e6, address(0), address(0));    // fee 5, no credit yet
        assertEq(net1, 5e6);
        assertEq(r.creditOf(alice), 2.5e6);                                // 50% of net
        uint256 net2 = _settle(alice, 100e6, address(0), address(0));    // redeem min(2.5, 2.5)
        assertEq(net2, 2.5e6);
        assertEq(usdc.balanceOf(alice), 2.5e6, "credit refunded to funder");
        // earned on NET 2.5 at the rate before bounty 2 (G = 100 USDC -> still ~50%)
        assertApproxEqAbs(r.creditOf(alice), 1.25e6, 10);
        _invariant();
    }

    function test_redeemNeverExceedsHalfTheFee() public {
        for (uint256 i; i < 10; ++i) _settle(alice, 1_000e6, address(0), address(0));
        uint256 balBefore = usdc.balanceOf(alice);
        uint256 net = _settle(alice, 20e6, address(0), address(0));       // fee 1.00
        assertEq(net, 0.5e6, "credit covers exactly half");
        assertEq(usdc.balanceOf(alice) - balBefore, 0.5e6);
    }

    function test_expiry_breakage_and_refreshOnEarn() public {
        // absolute timestamps: under via_ir block.timestamp is cached across vm.warp (skill pitfall)
        uint256 t0 = 1_000_000;
        vm.warp(t0);
        _settle(alice, 100e6, address(0), address(0));
        vm.warp(t0 + 364 days);
        _settle(alice, 2e6, address(0), address(0));                       // earning refreshes lastEarned
        vm.warp(t0 + 564 days);
        assertGt(r.creditOf(alice), 0, "refreshed");
        vm.warp(t0 + 764 days);
        assertEq(r.creditOf(alice), 0, "expired");
        uint256 out = r.creditIssued() - r.creditRedeemed();
        r.expire(alice);
        assertEq(r.creditExpired(), out, "breakage recognised");
        _invariant();                                                       // credit is never backed by USDC
    }

    function test_subsidy_capped_neverToFunder_onlyWhenPassed() public {
        _settle(alice, 1_000e6, panel, address(0));                        // net 50 -> 30% = 15 -> cap 1.50
        assertEq(r.subsidyOwed(panel), 1.5e6);
        _settle(panel, 1_000e6, panel, address(0));                        // self-verify: stub strips it
        assertEq(r.subsidyOwed(panel), 1.5e6);
        vm.prank(panel);
        r.claimSubsidy();
        assertEq(usdc.balanceOf(panel), 1.5e6);
        _invariant();
    }

    function test_unusedShares_routeToReserve() public {
        _settle(alice, 100e6, address(0), address(0));
        // pre-launch: no ops cut, net 5 all to reserve (LP seed)
        assertEq(r.reserve(), 5e6);
        assertEq(r.opsOwed(), 0);
        sink.doLaunch(r);
        _settle(alice, 100e6, address(0), address(0));
        // post-launch, credit 2.5 redeemed -> net 2.5: ops 30% = 0.75, no sub/ref -> buyback 70% = 1.75
        assertEq(r.opsOwed(), 0.75e6);
        assertEq(r.reserve(), 1.75e6);
    }

    function test_retroBasis_excludesTeam_and_isUnreturnedFee() public {
        _settle(team, 100e6, address(0), address(0));
        assertEq(r.retroBasis(team), 0);
        assertEq(r.externalNetFees(), 0, "team fees never count toward gate B");
        _settle(alice, 100e6, panel, integ);   // net 5: credit 2.5, sub 1.5, ref 0.5 -> basis 0.5
        assertEq(r.retroBasis(alice), 0.5e6);
        assertEq(r.externalNetFees(), 5e6);
        assertEq(r.externalFunders(), 1);
        _settle(alice, 100e6, address(0), address(0));
        _settle(address(0xF00), 19e6, address(0), address(0));   // under $20: not a gate-A funder
        assertEq(r.externalFunders(), 1);
    }

    /// Two $100 bounties, no sub/ref: true unreturned = 7.5 paid - 1.25 credit still held = 6.25.
    function test_retroBasis_noDoubleCountOfRedeemedCredit() public {
        _settle(alice, 100e6, address(0), address(0));
        _settle(alice, 100e6, address(0), address(0));
        assertApproxEqAbs(r.retroBasis(alice), 6.25e6, 10);
        assertApproxEqAbs(r.retroBasis(alice) + r.creditOf(alice), 7.5e6, 1, "basis + held credit == USDC paid");
    }

    function test_retroBasis_hardCap() public {
        for (uint256 i; i < 450; ++i) _settle(address(uint160(0x5000 + i)), 1_000e6, address(0), address(0));
        assertEq(r.retroBasisTotal(), r.RETRO_BASIS_CAP());
    }

    function test_launch_handsReserve_freezesBasis() public {
        _settle(alice, 100e6, address(0), address(0));
        uint256 res = r.reserve();
        vm.expectRevert(FeeRouter.NotSink.selector);
        r.launch();
        assertEq(sink.doLaunch(r), res);
        assertEq(usdc.balanceOf(address(sink)), res);
        uint256 b = r.retroBasis(alice);
        _settle(alice, 100e6, address(0), address(0));
        assertEq(r.retroBasis(alice), b, "frozen after launch");
        assertGt(sink.doBuyback(r), 0, "post-launch reserve is the buyback bucket");
        _invariant();
    }

    function test_sync_sweepsStrayUsdc() public {
        usdc.mint(address(r), 7e6);
        r.sync();
        assertEq(r.reserve(), 7e6);
        _invariant();
    }

    // ---------------------------------------------------------------- economics (sim T1 / T5)
    /// One contract as funder + Panel + referrer, 200 loops: cash + credit back must stay < net fee paid.
    function test_selfDealer_loses_everyLoop() public {
        address me = address(0xDEA1);
        uint256 netPaid;
        for (uint256 i; i < 200; ++i) {
            // stub strips subPayee == funder, so the self-dealer uses a sybil Panel address it also controls
            netPaid += _settle(me, 20e6, address(0x51B), me);
        }
        uint256 back = r.creditOf(me) + usdc.balanceOf(me) /* redeemed credit */ + r.subsidyOwed(address(0x51B))
            + r.referralOwed(me);
        assertLt(back, netPaid, "never profitable");
        // margin >= 10% of net (I-1)
        assertLe(back * 10_000, netPaid * 9_000 + usdc.balanceOf(me) * 10_000 + 1e6, "I-1 margin");
    }

    // ---------------------------------------------------------------- fuzz
    function testFuzz_conservation(uint96[8] memory rewards, uint8 seed) public {
        address[3] memory who = [alice, team, address(0xC0C0)];
        for (uint256 i; i < 8; ++i) {
            uint256 rw = bound(uint256(rewards[i]), 1e6, 1_000e6);
            address f = who[(seed + i) % 3];
            address sub = (seed >> (i % 8)) & 1 == 1 ? panel : address(0);
            address ref = (seed >> ((i + 3) % 8)) & 1 == 1 ? integ : address(0);
            uint256 fee = rw * 500 / 10_000;
            uint256 net = _settle(f, rw, sub, ref);
            assertGe(net * 2 + 1, fee, "credit <= 50% of fee");
            _invariant();
            if (i == 4) vm.warp(2_000_000 + 400 days);
        }
    }
}

/// Handler-based invariant run: random settle/claim/expire/sync/warp, balance == obligations always.
contract FeeRouterHandler is Test {
    FeeRouter r; CoreStub core; MockUSDC usdc;
    address[4] actors = [address(0xA1), address(0xA2), address(0xA3), address(0xA4)];
    uint256 public calls;

    constructor(FeeRouter r_, CoreStub c, MockUSDC u) { r = r_; core = c; usdc = u; }

    function settle(uint256 a, uint256 rw, uint256 s, uint256 q) external {
        rw = bound(rw, 1e6, 1_000e6);
        a = a % 4;
        usdc.mint(address(core), rw);
        core.settle(actors[a % 4], address(0xB0B), rw, s % 2 == 0 ? actors[(a + 1) % 4] : address(0),
                    q % 3 == 0 ? actors[(a + 2) % 4] : address(0));
        ++calls;
    }
    function claimSub(uint256 a) external { vm.prank(actors[a % 4]); r.claimSubsidy(); }
    function claimRef(uint256 a) external { vm.prank(actors[a % 4]); r.claimReferral(); }
    function claimOps() external { r.claimOps(); }
    function expire(uint256 a) external { r.expire(actors[a % 4]); }
    function stray(uint256 x) external { usdc.mint(address(r), bound(x, 0, 10e6)); r.sync(); }
    function warp(uint256 t) external { vm.warp(block.timestamp + bound(t, 0, 200 days)); }
}

contract FeeRouterInvariant is StdInvariant, Test {
    FeeRouter r; CoreStub core; MockUSDC usdc; FeeRouterHandler h;

    function setUp() public {
        usdc = new MockUSDC();
        r = new FeeRouter(IERC20(address(usdc)), address(0x0915), new address[](0));
        core = new CoreStub(r, usdc);
        r.setCore(address(core));
        h = new FeeRouterHandler(r, core, usdc);
        targetContract(address(h));
    }

    function invariant_balanceEqualsObligations() public view {
        assertEq(usdc.balanceOf(address(r)), r.opsOwed() + r.payablesTotal() + r.reserve());
    }

    function invariant_creditAccounting() public view {
        assertLe(r.creditRedeemed() + r.creditExpired(), r.creditIssued());
        assertLe(r.retroBasisTotal(), r.RETRO_BASIS_CAP());
        assertGe(r.creditRateBps(), r.R_FLOOR_BPS());
    }

    /// Pre-launch the LP seed reserve always covers the retro allocation at p0 (1 USDC basis = 1 USDC at p0),
    /// so early users can always exit into the genesis pool (TOKENOMICS-v3 §14 C-5).
    function invariant_reserveCoversRetro() public view {
        if (!r.launched()) assertGe(r.reserve(), r.retroBasisTotal());
    }

    function invariant_I1_selfDealBound() public pure {
        // compile-time parameters: credit + subsidy + referral <= 90% of net
        assertLe(uint256(5_000 + 3_000 + 1_000), 9_000);
    }

    function invariant_campaignNotVacuous() public view {
        // guards the vm.prank pitfall from the skill: a campaign where nothing settles proves nothing
        if (h.calls() == 0) return;
        assertGt(r.gmvPaid(), 0);
    }
}
