// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Genesis} from "../../../src/v2/token/Genesis.sol";
import {MADToken} from "../../../src/v2/token/MADToken.sol";
import {ICoreToken, IFeeRouterToken} from "../../../src/v2/token/interfaces/ITokenLane.sol";
import {MockUSDC, MockRouter, MockFactory, MockPOSM, MockCore, MockPool} from "./Genesis.t.sol";

/// @dev Drives every post-genesis path with bounded random inputs and tracks ghost totals.
contract GenesisHandler is Test {
    Genesis public g;
    MADToken public mad;
    MockUSDC public usdc;
    MockRouter public router;
    MockCore public core;
    address public treasury;
    address[] public users;
    uint256[] public openIds;

    uint256 public ghostUserClaimed;
    uint256 public ghostTeamClaimed;
    uint256 public ghostEcoPaidOut;        // MAD that left eco bounties to workers (net eco spend)
    uint256 public ghostSweptBurned;
    uint256 public ghostBuybackForwarded;
    uint256 public lastUserLiability;
    bool public liabilityIncreased;
    uint256 public calls;

    constructor(Genesis g_, MockRouter r, MockCore c, address t, address[] memory u) {
        g = g_; router = r; core = c; treasury = t; users = u;
        mad = MADToken(g.token());
        usdc = MockUSDC(r.usdc());
        lastUserLiability = g.userLiability();
    }

    function _after() internal {
        uint256 l = g.userLiability();
        if (l > lastUserLiability) liabilityIncreased = true;
        lastUserLiability = l;
        ++calls;
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 120 days));
        _after();
    }

    function mintFees(uint256 amt) external {
        usdc.mint(address(router), bound(amt, 1, 100_000e6));
        _after();
    }

    function forwardBuyback() external {
        vm.prank(g.burner());
        ghostBuybackForwarded += g.forwardBuyback();
        _after();
    }

    function claim(uint256 who) external {
        address u = users[bound(who, 0, users.length - 1)];
        if (g.swept()) return;
        vm.prank(u);
        ghostUserClaimed += g.claim();
        _after();
    }

    function teamClaim() external {
        ghostTeamClaimed += g.teamClaim();
        _after();
    }

    function sweep() external {
        if (g.swept() || block.timestamp < g.genesisAt() + 180 days) return;
        uint256 l = g.userLiability();
        g.sweep();
        ghostSweptBurned += l;
        _after();
    }

    /// Attempts any reward size, including ones that would dip into user/team MAD; reverts are tolerated.
    function postEco(uint256 reward) external {
        reward = bound(reward, 1, 25_000_000e18);
        ICoreToken.Params memory p;
        p.verifier = address(0xBEEF);
        p.reward = uint96(reward);
        p.openUntil = uint64(block.timestamp + 7 days);
        vm.prank(treasury);
        try g.postEcosystemBounty(p) returns (uint256 id) { openIds.push(id); } catch {}
        _after();
    }

    function resolveEco(uint256 idx, bool pay) external {
        if (openIds.length == 0) return;
        idx = bound(idx, 0, openIds.length - 1);
        uint256 id = openIds[idx];
        openIds[idx] = openIds[openIds.length - 1];
        openIds.pop();
        (, uint256 reward,) = core.bounties(id);
        if (pay) { core.payOut(id, address(0xD00D)); ghostEcoPaidOut += reward; }
        else core.cancel(id);
        _after();
    }
}

contract GenesisInvariantTest is StdInvariant, Test {
    address constant TREASURY = address(0x7EA5);
    uint256 constant RESERVE = 25_000e6;

    MockUSDC usdc;
    MockRouter router;
    MockFactory factory;
    MockPOSM posm;
    MockCore core;
    Genesis g;
    MADToken mad;
    GenesisHandler h;

    uint256 coreId;
    uint256 ladderId;
    uint256 madInLp;
    uint256 burnedAtRun;
    uint256 usdcPlaced;

    function setUp() public {
        usdc = new MockUSDC();
        router = new MockRouter(address(usdc));
        factory = new MockFactory();
        posm = new MockPOSM(factory);
        g = new Genesis(IFeeRouterToken(address(router)), TREASURY, address(factory), address(posm), address(0x5A9));
        mad = MADToken(g.token());
        router.setSink(address(g));
        core = new MockCore(address(mad));
        router.setCore(address(core));
        usdc.mint(address(router), RESERVE);

        address[] memory users = new address[](4);
        uint256[4] memory allocs = [uint256(2_500_000e18), 1_000_000e18, 333_333e18, 1e18];
        for (uint256 i; i < 4; ++i) {
            users[i] = address(uint160(0x1000 + i));
            router.setAllocation(users[i], allocs[i]);
        }

        // IMD-2 fix: hostile pools must be realigned via realign() before run().
        // The 0.3% pool at a wrong price is realigned here using the new step.
        uint24[3] memory tiers = [uint24(3000), uint24(500), uint24(10000)];
        address[3] memory pools;
        for (uint256 i; i < 3; ++i) {
            pools[i] = factory.createPool(address(mad), address(usdc), tiers[i]);
            MockPool(pools[i]).initialize(uint160(1 << 96));
        }
        vm.prank(TREASURY);
        g.arm(false);
        router.setGate(0, 0);
        vm.expectRevert(Genesis.GateClosed.selector);
        g.run();
        assertFalse(g.executed());
        assertEq(g.genesisAt(), 0);
        assertEq(g.pool(), address(0));
        assertEq(mad.balanceOf(address(g)), 100_000_000e18);
        assertEq(usdc.balanceOf(address(router)), RESERVE);
        // realign the 0.3% pool before run() (IMD-2: run() no longer does in-tx realignment)
        // Pick sqrtP0 based on token order: MAD=token0 uses SQRT_P0_MAD0, USDC=token0 uses SQRT_P0_USDC0.
        uint160 sqrtP0 = address(mad) < address(usdc) ? g.SQRT_P0_MAD0() : g.SQRT_P0_USDC0();
        g.realign(sqrtP0);
        assertTrue(g.realignDone());
        router.setGate(3, 0);
        g.run();
        assertEq(g.pool(), pools[0], "0.3% tier realigned and used");

        coreId = g.coreTokenId();
        ladderId = g.ladderTokenId();
        madInLp = mad.balanceOf(address(posm));
        burnedAtRun = 100_000_000e18 - mad.totalSupply();
        usdcPlaced = usdc.balanceOf(address(posm)) + usdc.balanceOf(g.burner());
        // Invariant 4: every USDC pulled by launch() is in the pool or the burner.
        assertEq(usdcPlaced, RESERVE);
        assertEq(usdc.balanceOf(address(g)), 0);

        h = new GenesisHandler(g, router, core, TREASURY, users);
        targetContract(address(h));
    }

    /// Invariant 1: every MAD is accounted for; total supply only falls by burns Genesis made.
    function invariant_supplyConservation() public view {
        uint256 supply = mad.totalSupply();
        uint256 burned = 100_000_000e18 - supply;
        assertEq(burned, burnedAtRun + h.ghostSweptBurned(), "burned");
        assertEq(
            h.ghostUserClaimed() + h.ghostTeamClaimed() + h.ghostEcoPaidOut() + core.outstanding() + madInLp
                + mad.balanceOf(address(g)) + burned,
            100_000_000e18,
            "buckets"
        );
        assertEq(g.teamClaimed(), h.ghostTeamClaimed());
    }

    function invariant_userLiabilityDecreasing() public view {
        assertFalse(h.liabilityIncreased());
        assertEq(g.userLiability() + h.ghostUserClaimed() + h.ghostSweptBurned(), router.allocationTotal());
    }

    /// Invariant 2: the eco path can never reach user or team MAD.
    function invariant_ecoNeverTouchesTeamOrUser() public view {
        assertLe(g.teamUnclaimed() + g.userLiability(), mad.balanceOf(address(g)));
        // net eco spend never exceeds the eco bucket or the time cap
        assertLe(h.ghostEcoPaidOut() + core.outstanding(), g.ecoCap());
    }

    /// Invariant 3: both LP NFTs stay with Genesis and their MAD never leaves the position manager.
    function invariant_lpNftsHeld() public view {
        assertEq(posm.ownerOf(coreId), address(g));
        assertEq(posm.ownerOf(ladderId), address(g));
        assertEq(mad.balanceOf(address(posm)), madInLp);
    }

    /// Invariant 4: launch USDC stays placed; later router fees all go to the burner.
    function invariant_usdcPlaced() public view {
        assertEq(usdc.balanceOf(address(g)), 0);
        assertEq(usdc.balanceOf(address(posm)) + usdc.balanceOf(g.burner()), usdcPlaced + h.ghostBuybackForwarded());
    }
}
