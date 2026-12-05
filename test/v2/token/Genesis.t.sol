// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Genesis} from "../../../src/v2/token/Genesis.sol";
import {MADToken} from "../../../src/v2/token/MADToken.sol";
import {ICoreToken, IFeeRouterToken, IUniswapV3PositionManager} from "../../../src/v2/token/interfaces/ITokenLane.sol";
import {TickMath} from "../../../src/v2/token/vendor/TickMath.sol";
import {LiquidityAmounts} from "../../../src/v2/token/vendor/LiquidityAmounts.sol";

// ====================================================================== mocks

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 a) external { _mint(to, a); }
}

/// @dev Mirrors FeeRouter's launch/pullBuyback/allocation surface. `reserve` is the router's USDC balance.
contract MockRouter {
    address public usdc;
    address public sink;
    address public core;
    bool public launched;
    uint256 public externalFunders;
    uint256 public externalNetFees;
    uint256 public allocationTotal;
    mapping(address => uint256) public allocationOf;

    constructor(address usdc_) { usdc = usdc_; }
    function setSink(address s) external { sink = s; }
    function setCore(address c) external { core = c; }
    function setGate(uint256 funders, uint256 netFees) external { externalFunders = funders; externalNetFees = netFees; }
    function setAllocation(address who, uint256 a) external {
        allocationTotal = allocationTotal - allocationOf[who] + a;
        allocationOf[who] = a;
    }

    function launch() external returns (uint256 out) {
        require(msg.sender == sink, "NotSink");
        require(!launched, "Closed");
        launched = true;
        out = IERC20(usdc).balanceOf(address(this));
        IERC20(usdc).transfer(sink, out);
    }

    function pullBuyback() external returns (uint256 out) {
        require(msg.sender == sink && launched, "NotSink");
        out = IERC20(usdc).balanceOf(address(this));
        IERC20(usdc).transfer(sink, out);
    }
}

contract MockPool {
    address public token0;
    address public token1;
    uint24 public fee;
    int24 public tickSpacing;
    uint160 public sqrtPriceX96;
    int24 public tick;
    uint16 public cardinalityNext = 1;
    uint128 public liquidity;

    constructor(address a, address b, uint24 f, int24 s) { token0 = a; token1 = b; fee = f; tickSpacing = s; }

    function initialize(uint160 p) external {
        require(sqrtPriceX96 == 0, "AI");
        _set(p);
    }
    /// @dev Test hook: an attacker moved the price.
    function forcePrice(uint160 p) external { _set(p); }
    function _set(uint160 p) internal { sqrtPriceX96 = p; tick = TickMath.getTickAtSqrtRatio(p); }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (sqrtPriceX96, tick, 0, 1, cardinalityNext, 0, true);
    }
    function increaseObservationCardinalityNext(uint16 n) external { if (n > cardinalityNext) cardinalityNext = n; }
    function addLiquidity(uint128 l) external { liquidity += l; }
    /// @dev Zero-liquidity swap: price moves straight to the limit, nothing is owed. Still invokes the
    ///      callback (with zero deltas) so the caller-guard path is exercised.
    function swap(address, bool, int256, uint160 limit, bytes calldata d) external returns (int256, int256) {
        _set(limit);
        IGenesisSwapCb(msg.sender).uniswapV3SwapCallback(0, 0, d);
        return (0, 0);
    }
}

interface IGenesisSwapCb { function uniswapV3SwapCallback(int256, int256, bytes calldata) external; }

contract MockFactory {
    mapping(bytes32 => address) internal pools;

    function _key(address a, address b, uint24 f) internal pure returns (bytes32) {
        (address x, address y) = a < b ? (a, b) : (b, a);
        return keccak256(abi.encode(x, y, f));
    }
    function getPool(address a, address b, uint24 f) external view returns (address) { return pools[_key(a, b, f)]; }
    function createPool(address a, address b, uint24 f) public returns (address p) {
        require(pools[_key(a, b, f)] == address(0), "exists");
        int24 s = f == 500 ? int24(10) : f == 3000 ? int24(60) : f == 10000 ? int24(200) : int24(0);
        require(s != 0, "fee");
        (address x, address y) = a < b ? (a, b) : (b, a);
        p = address(new MockPool(x, y, f, s));
        pools[_key(a, b, f)] = p;
    }
}

/// @dev Liquidity-limited mint using the real Uniswap math, minimal ERC721 ownership, and fee accrual for collect.
///      Exposes no transfer path for Genesis to call; `transferFrom` exists only to show Genesis never calls it.
contract MockPOSM {
    struct Pos { address pool; int24 lo; int24 hi; uint128 liq; uint256 owed0; uint256 owed1; }
    MockFactory public factory;
    uint256 public nextId = 1;
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => Pos) public pos;
    mapping(uint256 => address) public tok0;
    mapping(uint256 => address) public tok1;
    uint256 public usdcHeld;   // informational

    constructor(MockFactory f) { factory = f; }

    function mint(IUniswapV3PositionManager.MintParams calldata p)
        external payable returns (uint256 id, uint128 liq, uint256 a0, uint256 a1)
    {
        require(p.token0 < p.token1, "order");
        require(p.tickLower < p.tickUpper, "ticks");
        address pl = factory.getPool(p.token0, p.token1, p.fee);
        require(pl != address(0), "pool");
        int24 s = MockPool(pl).tickSpacing();
        require(p.tickLower % s == 0 && p.tickUpper % s == 0, "spacing");
        require(p.tickLower >= TickMath.MIN_TICK && p.tickUpper <= TickMath.MAX_TICK, "range");
        uint160 sp = MockPool(pl).sqrtPriceX96();
        uint160 sa = TickMath.getSqrtRatioAtTick(p.tickLower);
        uint160 sb = TickMath.getSqrtRatioAtTick(p.tickUpper);
        liq = LiquidityAmounts.getLiquidityForAmounts(sp, sa, sb, p.amount0Desired, p.amount1Desired);
        require(liq > 0, "zero liquidity");
        (a0, a1) = LiquidityAmounts.getAmountsForLiquidity(sp, sa, sb, liq);
        require(a0 >= p.amount0Min && a1 >= p.amount1Min, "slippage");
        if (a0 != 0) IERC20(p.token0).transferFrom(msg.sender, address(this), a0);
        if (a1 != 0) IERC20(p.token1).transferFrom(msg.sender, address(this), a1);
        id = nextId++;
        ownerOf[id] = p.recipient;
        pos[id] = Pos(pl, p.tickLower, p.tickUpper, liq, 0, 0);
        tok0[id] = p.token0;
        tok1[id] = p.token1;
        MockPool(pl).addLiquidity(liq);
    }

    /// @dev Test hook: fees accrue (the tokens must already be held here).
    function accrue(uint256 id, uint256 f0, uint256 f1) external { pos[id].owed0 += f0; pos[id].owed1 += f1; }

    function collect(IUniswapV3PositionManager.CollectParams calldata c)
        external payable returns (uint256 a0, uint256 a1)
    {
        require(msg.sender == ownerOf[c.tokenId], "not owner");
        Pos storage q = pos[c.tokenId];
        a0 = q.owed0; a1 = q.owed1;
        q.owed0 = 0; q.owed1 = 0;
        if (a0 != 0) IERC20(tok0[c.tokenId]).transfer(c.recipient, a0);
        if (a1 != 0) IERC20(tok1[c.tokenId]).transfer(c.recipient, a1);
    }

    function transferFrom(address from, address to, uint256 id) external {
        require(msg.sender == ownerOf[id] && from == ownerOf[id], "not owner");
        ownerOf[id] = to;
    }
}

/// @dev Minimal core: post pulls the reward from the poster; cancel refunds; payOut sends it to a worker.
contract MockCore {
    struct B { address poster; uint256 reward; bool open; }
    address public mad;
    uint256 public nextId = 1;
    mapping(uint256 => B) public bounties;
    uint256 public outstanding;
    ICoreToken.Params public last;

    constructor(address mad_) { mad = mad_; }

    function post(ICoreToken.Params calldata p) external returns (uint256 id) {
        require(p.asset == 1 && p.funder == address(0) && p.referrer == address(0) && p.parentId == 0, "params");
        id = nextId++;
        bounties[id] = B(msg.sender, p.reward, true);
        outstanding += p.reward;
        last = p;
        require(IERC20(mad).transferFrom(msg.sender, address(this), p.reward), "pull");
    }

    function cancel(uint256 id) external {
        B storage b = bounties[id];
        require(b.open, "state");
        b.open = false;
        outstanding -= b.reward;
        IERC20(mad).transfer(b.poster, b.reward);
    }

    function payOut(uint256 id, address worker) external {
        B storage b = bounties[id];
        require(b.open, "state");
        b.open = false;
        outstanding -= b.reward;
        IERC20(mad).transfer(worker, b.reward);
    }
}

// ====================================================================== base

abstract contract GenesisBase is Test {
    address constant TREASURY = address(0x7EA5);
    address constant SWAP_ROUTER = address(0x5A9);
    address constant USDC_LOW = address(0x0000000000000000000000000000000000001000);
    address constant USDC_HIGH = address(0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF);

    uint256 constant RESERVE = 10_000e6;
    uint256 constant ALICE_ALLOC = 3_000_000e18;
    uint256 constant BOB_ALLOC = 1_000_000e18;

    MockUSDC usdc;
    MockRouter router;
    MockFactory factory;
    MockPOSM posm;
    MockCore core;
    Genesis g;
    MADToken mad;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    /// @param usdcLow true -> USDC sorts below MAD (USDC = token0); false -> MAD = token0.
    function _deploy(bool usdcLow) internal {
        address u = usdcLow ? USDC_LOW : USDC_HIGH;
        deployCodeTo("Genesis.t.sol:MockUSDC", u);
        usdc = MockUSDC(u);
        router = new MockRouter(u);
        factory = new MockFactory();
        posm = new MockPOSM(factory);
        g = new Genesis(IFeeRouterToken(address(router)), TREASURY, address(factory), address(posm), SWAP_ROUTER);
        mad = MADToken(g.token());
        router.setSink(address(g));
        core = new MockCore(address(mad));
        router.setCore(address(core));
        assertEq(address(usdc) < address(mad), usdcLow, "token order");
        usdc.mint(address(router), RESERVE);
        router.setAllocation(alice, ALICE_ALLOC);
        router.setAllocation(bob, BOB_ALLOC);
    }

    function _armRun() internal {
        vm.prank(TREASURY);
        g.arm(true);
        g.run();
    }

    function _ecoParams(uint96 reward) internal view returns (ICoreToken.Params memory p) {
        p.verifier = address(0xBEEF);
        p.reward = reward;
        p.deposit = reward / 10;
        p.workWindow = 1 days;
        p.reviewWindow = 1 days;
        p.openUntil = uint64(block.timestamp + 7 days);
        p.specHash = keccak256("spec");
        p.asset = 0;                 // Genesis forces 1
        p.funder = address(0xBAD);   // forced to 0
        p.referrer = address(0xBAD); // forced to 0
        p.parentId = 7;              // forced to 0
    }

    function _post(uint256 reward) internal returns (uint256 id) {
        vm.prank(TREASURY);
        id = g.postEcosystemBounty(_ecoParams(uint96(reward)));
    }
}

// ====================================================================== unit tests

contract GenesisTest is GenesisBase {
    function setUp() public { _deploy(false); }

    // ---------------------------------------------------------- deploy

    function test_constructor_mintsAllToGenesis() public view {
        assertEq(mad.totalSupply(), 100_000_000e18);
        assertEq(mad.balanceOf(address(g)), 100_000_000e18);
        assertEq(mad.name(), "MAD");
        assertEq(mad.symbol(), "MAD");
        assertEq(mad.decimals(), 18);
        assertTrue(g.burner() != address(0));
        assertEq(g.pool(), address(0));
        assertEq(address(g.usdc()), address(usdc));
    }

    // ---------------------------------------------------------- arm / run

    function test_arm_accessControl() public {
        vm.expectRevert(Genesis.NotTreasury.selector);
        g.arm(true);
        vm.prank(TREASURY);
        g.arm(false);
        assertTrue(g.armed());
        assertFalse(g.armedLegC());
        assertEq(g.armTimestamp(), block.timestamp);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.AlreadyArmed.selector);
        g.arm(true);
    }

    function test_run_requiresArm() public {
        router.setGate(10, 1e12);
        vm.expectRevert(Genesis.NotArmed.selector);
        g.run();
    }

    function test_run_gateClosed() public {
        vm.prank(TREASURY);
        g.arm(false);
        router.setGate(2, 999e6);
        vm.expectRevert(Genesis.GateClosed.selector);
        g.run();
    }

    function test_run_gateLegA() public {
        vm.prank(TREASURY);
        g.arm(false);
        router.setGate(3, 0);
        g.run();
        assertTrue(g.executed());
    }

    function test_run_gateLegB() public {
        vm.prank(TREASURY);
        g.arm(false);
        router.setGate(0, 1000e6);
        g.run();
        assertTrue(g.executed());
    }

    function test_run_gateLegC() public {
        vm.prank(TREASURY);
        g.arm(true);
        g.run();
        assertTrue(g.executed());
    }

    // ------------------------------------------------------------------ preStage (B3-P1 fix)
    function test_preStage_requiresArm() public {
        vm.expectRevert(Genesis.NotArmed.selector);
        g.preStage();
    }

    function _preStageAll() internal returns (uint256 calls) {
        while (!g.preStageDone()) { g.preStage(); ++calls; }
    }

    function test_preStage_stepsToCardinality() public {
        vm.prank(TREASURY); g.arm(true);
        g.preStage();
        assertFalse(g.preStageDone(), "one step is not enough");
        uint256 n = 1 + _preStageAll();
        assertEq(n, 5, "1 -> 1000 in steps of 200");
        assertEq(MockPool(factory.getPool(address(mad), address(usdc), 3000)).cardinalityNext(), 1000);
    }

    function test_preStage_idempotentReverts() public {
        vm.prank(TREASURY); g.arm(true);
        _preStageAll();
        vm.expectRevert(Genesis.AlreadyPreStaged.selector);
        g.preStage();
    }

    function test_preStage_thenRunSucceeds() public {
        vm.prank(TREASURY); g.arm(true);
        _preStageAll();
        g.run();
        assertTrue(g.executed());
    }

    function test_preStage_notNeeded_runStillWorks() public {
        // preStage() is not mandatory in the mock environment (no gas cap)
        vm.prank(TREASURY); g.arm(true);
        g.run();
        assertTrue(g.executed());
        assertFalse(g.preStageDone()); // was never called
    }

    function test_run_setsGenesisAt() public {
        vm.warp(1_800_000_000);
        _armRun();
        assertEq(g.genesisAt(), 1_800_000_000);
        assertEq(g.userLiability(), ALICE_ALLOC + BOB_ALLOC);
    }

    function test_run_idempotent() public {
        _armRun();
        vm.expectRevert(Genesis.AlreadyRun.selector);
        g.run();
    }

    function test_run_launchRevertBubbles() public {
        vm.prank(TREASURY);
        g.arm(true);
        vm.prank(address(g));
        router.launch();   // router already launched -> Genesis' call reverts, nothing set
        vm.expectRevert();
        g.run();
        assertFalse(g.executed());
    }

    /// C-1 / IMD-2: hostile pool must be realigned via realign() before run().
    function test_run_realignsHostilePool() public {
        uint160 wrong = 3543191142285914205922 * 2;   // 4x price
        uint24[3] memory tiers = [uint24(3000), uint24(500), uint24(10000)];
        address p3000;
        for (uint256 i; i < 3; ++i) {
            address pa = factory.createPool(address(mad), address(usdc), tiers[i]);
            MockPool(pa).initialize(wrong);
            if (i == 0) p3000 = pa;
        }
        vm.prank(TREASURY);
        g.arm(true);
        // run() without realign() must revert PoolHostile (IMD-2)
        vm.expectRevert(Genesis.PoolHostile.selector);
        g.run();
        // realign the 0.3% pool, then run() succeeds
        g.realign(g.SQRT_P0_MAD0());
        assertTrue(g.realignDone());
        g.run();
        assertTrue(g.executed());
        assertEq(g.pool(), p3000, "always the 0.3% tier");
        assertEq(MockPool(p3000).tick(), g.TICK_P0_MAD0(), "realigned to p0");
        assertEq(g.realignMadSpent(), 0, "zero-liquidity realign costs no MAD");
    }

    /// C-1: the swap callback only pays the pool being realigned, and only during run().
    function test_swapCallback_rejectsStrangers() public {
        vm.expectRevert(Genesis.NotAllowed.selector);
        g.uniswapV3SwapCallback(1e18, 1e18, "");
        _armRun();
        vm.prank(g.pool());
        vm.expectRevert(Genesis.NotAllowed.selector);
        g.uniswapV3SwapCallback(1e18, 0, "");
    }

    /// M-1 / IMD-2: a hostile 0.3% pool must be realigned via realign() before run().
    function test_run_neverFallsBackToOtherTier() public {
        address p3000 = factory.createPool(address(mad), address(usdc), 3000);
        MockPool(p3000).initialize(1 << 96);
        vm.prank(TREASURY);
        g.arm(true);
        vm.expectRevert(Genesis.PoolHostile.selector);
        g.run();
        g.realign(g.SQRT_P0_MAD0());
        assertTrue(g.realignDone());
        g.run();
        assertEq(MockPool(g.pool()).fee(), 3000);
        assertEq(MockPool(g.pool()).tick(), g.TICK_P0_MAD0());
    }

    /// Pitfall 3: created but uninitialised pool -> initialised at p0 and used.
    function test_run_usesUninitialisedPool() public {
        address p3000 = factory.createPool(address(mad), address(usdc), 3000);
        _armRun();
        assertEq(g.pool(), p3000);
        assertEq(MockPool(p3000).sqrtPriceX96(), g.SQRT_P0_MAD0());
    }

    /// Pitfall 3: pre-initialised within 1 tick of p0 -> accepted.
    function test_run_acceptsPoolAtP0() public {
        address p3000 = factory.createPool(address(mad), address(usdc), 3000);
        MockPool(p3000).initialize(g.SQRT_P0_MAD0());
        _armRun();
        assertEq(g.pool(), p3000);
    }

    function test_run_positionsAndAccounting() public {
        _armRun();
        MockPool p = MockPool(g.pool());
        assertEq(p.fee(), 3000);
        assertEq(p.tick(), g.TICK_P0_MAD0());
        assertEq(p.cardinalityNext(), 1000);
        // NFTs held by Genesis
        assertEq(posm.ownerOf(g.coreTokenId()), address(g));
        assertEq(posm.ownerOf(g.ladderTokenId()), address(g));
        // all USDC placed (pitfall 7): pool position + burner, nothing left in Genesis
        assertEq(usdc.balanceOf(address(g)), 0);
        assertEq(usdc.balanceOf(address(posm)) + usdc.balanceOf(g.burner()), RESERVE);
        assertGt(usdc.balanceOf(address(posm)), RESERVE * 99 / 100);
        // MAD: 50M liquidity bucket in positions + dust; unused allocation burned
        uint256 unused = 10_000_000e18 - ALICE_ALLOC - BOB_ALLOC;
        assertEq(mad.totalSupply(), 100_000_000e18 - unused);
        assertEq(mad.balanceOf(address(posm)) + g.lpDust(), 50_000_000e18);
        assertLt(g.lpDust(), 1e18);
        assertEq(mad.balanceOf(address(g)), 40_000_000e18 + ALICE_ALLOC + BOB_ALLOC + g.lpDust());
        // ladder is MAD-only (pitfall 4)
        (, int24 lo, int24 hi,,,) = posm.pos(g.ladderTokenId());
        assertGt(lo, p.tick());
        assertEq(lo % 60, 0);
        assertEq(hi % 60, 0);
        (, int24 clo, int24 chi,,,) = posm.pos(g.coreTokenId());
        assertLe(clo, g.TICK_P0_MAD0() - 46054);
        assertGe(chi, g.TICK_P0_MAD0() + 46054);
    }

    function test_run_fullAllocationBurnsNothing() public {
        router.setAllocation(alice, 9_000_000e18);   // + bob 1M = 10M
        _armRun();
        assertEq(mad.totalSupply(), 100_000_000e18);
    }

    // ---------------------------------------------------------- claim

    function test_claim_beforeRun() public {
        vm.prank(alice);
        vm.expectRevert(Genesis.NotRun.selector);
        g.claim();
    }

    function test_claim_t0() public {
        _armRun();
        vm.prank(alice);
        assertEq(g.claim(), 0);
        assertEq(mad.balanceOf(alice), 0);
    }

    function test_claim_t15d() public {
        _armRun();
        vm.warp(block.timestamp + 15 days);
        vm.prank(alice);
        assertEq(g.claim(), ALICE_ALLOC / 2);
        assertEq(mad.balanceOf(alice), ALICE_ALLOC / 2);
        assertEq(g.userLiability(), ALICE_ALLOC / 2 + BOB_ALLOC);
    }

    function test_claim_t30d() public {
        _armRun();
        vm.warp(g.genesisAt() + 15 days);
        vm.prank(alice);
        g.claim();
        vm.warp(g.genesisAt() + 30 days);
        vm.prank(alice);
        assertEq(g.claim(), ALICE_ALLOC / 2);
        assertEq(mad.balanceOf(alice), ALICE_ALLOC);
    }

    function test_claim_t31d() public {
        _armRun();
        vm.warp(g.genesisAt() + 31 days);
        vm.prank(alice);
        assertEq(g.claim(), ALICE_ALLOC);
        vm.warp(g.genesisAt() + 365 days);
        vm.prank(alice);
        assertEq(g.claim(), 0);
    }

    function test_claim_doubleClaim() public {
        _armRun();
        vm.warp(block.timestamp + 10 days);
        vm.startPrank(alice);
        uint256 first = g.claim();
        assertEq(first, ALICE_ALLOC / 3);
        assertEq(g.claim(), 0);
        vm.stopPrank();
    }

    function test_claim_noAllocation() public {
        _armRun();
        vm.warp(block.timestamp + 30 days);
        vm.prank(address(0xCAFE));
        assertEq(g.claim(), 0);
    }

    // ---------------------------------------------------------- sweep

    function test_sweep_before180d() public {
        _armRun();
        vm.warp(block.timestamp + 180 days - 1);
        vm.expectRevert(Genesis.TooEarly.selector);
        g.sweep();
    }

    function test_sweep_after180d() public {
        _armRun();
        vm.warp(block.timestamp + 20 days);
        vm.prank(alice);
        g.claim();
        vm.warp(g.genesisAt() + 180 days);
        uint256 liab = g.userLiability();
        assertEq(liab, ALICE_ALLOC / 3 + BOB_ALLOC);
        uint256 supply = mad.totalSupply();
        g.sweep();
        assertEq(mad.totalSupply(), supply - liab);
        assertEq(g.userLiability(), 0);
        vm.expectRevert(Genesis.AlreadySwept.selector);
        g.sweep();
        vm.prank(bob);
        vm.expectRevert(Genesis.AlreadySwept.selector);
        g.claim();
    }

    function test_sweep_doesNotBurnTeamOrEco() public {
        _armRun();
        vm.warp(g.genesisAt() + 400 days);
        uint256 id = _post(1_000_000e18);
        uint256 teamPaid = g.teamClaim();
        assertGt(teamPaid, 0);
        uint256 teamLeft = g.teamUnclaimed();
        uint256 ecoBefore = g.ecoAvailable();
        g.sweep();
        assertEq(g.teamUnclaimed(), teamLeft);
        assertEq(g.ecoAvailable(), ecoBefore);
        assertEq(mad.balanceOf(address(g)), teamLeft + ecoBefore);
        // team still fully claimable afterwards; eco refund still returns
        core.cancel(id);
        assertEq(g.ecoAvailable(), ecoBefore + 1_000_000e18);
        vm.warp(g.genesisAt() + 3 * 365 days);
        assertEq(g.teamClaim(), teamLeft);
        assertEq(mad.balanceOf(TREASURY), 20_000_000e18);
    }

    // ---------------------------------------------------------- team

    function test_teamClaim_beforeCliff() public {
        _armRun();
        vm.warp(g.genesisAt() + 365 days - 1);
        assertEq(g.teamClaim(), 0);
        assertEq(mad.balanceOf(TREASURY), 0);
    }

    function test_teamClaim_atCliff() public {
        _armRun();
        vm.warp(g.genesisAt() + 365 days);
        uint256 expected = uint256(20_000_000e18) * 365 days / (3 * 365 days);
        assertEq(g.teamClaim(), expected);
        assertEq(mad.balanceOf(TREASURY), expected);
    }

    function test_teamClaim_midVest() public {
        _armRun();
        vm.warp(g.genesisAt() + 365 days);
        g.teamClaim();
        vm.warp(g.genesisAt() + 730 days);
        uint256 expected = uint256(20_000_000e18) * 730 days / (3 * 365 days);
        assertEq(g.teamVested(), expected);
        g.teamClaim();
        assertEq(mad.balanceOf(TREASURY), expected);
        assertEq(g.teamClaimed(), expected);
    }

    function test_teamClaim_full() public {
        _armRun();
        vm.warp(g.genesisAt() + 3 * 365 days);
        assertEq(g.teamClaim(), 20_000_000e18);
        vm.warp(g.genesisAt() + 10 * 365 days);
        assertEq(g.teamClaim(), 0);
        assertEq(mad.balanceOf(TREASURY), 20_000_000e18);
        assertEq(g.teamUnclaimed(), 0);
    }

    // ---------------------------------------------------------- ecosystem

    function test_postEcosystemBounty_accessControl() public {
        _armRun();
        vm.warp(g.genesisAt() + 100 days);
        ICoreToken.Params memory p = _ecoParams(1e18);
        vm.expectRevert(Genesis.NotTreasury.selector);
        g.postEcosystemBounty(p);
        vm.prank(alice);
        vm.expectRevert(Genesis.NotTreasury.selector);
        g.postEcosystemBounty(p);
    }

    function test_postEcosystemBounty_forcesParams() public {
        _armRun();
        vm.warp(g.genesisAt() + 100 days);
        _post(1000e18);
        (,,,,,,,,,, uint8 asset, address funder, address referrer, uint256 parentId) = core.last();
        assertEq(asset, 1);
        assertEq(funder, address(0));
        assertEq(referrer, address(0));
        assertEq(parentId, 0);
        assertEq(mad.allowance(address(g), address(core)), 0);
    }

    function test_postEcosystemBounty_cap() public {
        _armRun();
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(1));
        // 12 of 48 months (30-day months) -> 5M
        vm.warp(g.genesisAt() + 360 days);
        assertEq(g.ecoCap(), 5_000_000e18);
        _post(3_000_000e18);
        _post(2_000_000e18);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(1));
        // 24 months -> 10M; 5M more
        vm.warp(g.genesisAt() + 720 days);
        _post(5_000_000e18);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(1));
    }

    function test_postEcosystemBounty_beforeRun() public {
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.NotRun.selector);
        g.postEcosystemBounty(_ecoParams(1e18));
    }

    function test_postEcosystemBounty_refundReturns() public {
        _armRun();
        vm.warp(g.genesisAt() + 360 days);
        uint256 id = _post(5_000_000e18);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(1e18));
        uint256 bal = mad.balanceOf(address(g));
        core.cancel(id);
        assertEq(mad.balanceOf(address(g)), bal + 5_000_000e18);
        _post(5_000_000e18);   // headroom restored
        // a paid-out bounty does NOT restore headroom
        uint256 id3;
        vm.warp(g.genesisAt() + 720 days);
        id3 = _post(5_000_000e18);
        core.payOut(id3, alice);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(1));
    }

    function test_postEcosystemBounty_dustDoesNotWidenCap() public {
        _armRun();
        assertGt(g.lpDust(), 0);
        vm.warp(g.genesisAt() + 48 * 30 days);
        _post(20_000_000e18);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(1));
    }

    /// Pitfall 6: with eco fully spent, user and team MAD are still held, and eco cannot touch them however large
    /// the cap is; after users and team drain fully, eco is still limited to its own bucket.
    function test_postEcosystemBounty_bucketGuard() public {
        _armRun();
        vm.warp(g.genesisAt() + 48 * 30 days);       // cap = 20M
        uint256 id = _post(20_000_000e18);
        core.payOut(id, address(0xD00D));             // eco bucket gone for good
        // remaining balance: users + team + dust
        assertEq(mad.balanceOf(address(g)), g.userLiability() + g.teamUnclaimed() + g.lpDust());
        ICoreToken.Params memory pUser = _ecoParams(uint96(g.userLiability()));
        ICoreToken.Params memory pDust = _ecoParams(uint96(g.lpDust() + 1));
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.Insolvent.selector);  // user MAD is not eco MAD
        g.postEcosystemBounty(pUser);
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.Insolvent.selector);
        g.postEcosystemBounty(pDust);
        // user + team buckets still fully payable
        vm.prank(alice);
        assertEq(g.claim(), ALICE_ALLOC);
        vm.prank(bob);
        assertEq(g.claim(), BOB_ALLOC);
        assertEq(g.teamClaim(), 20_000_000e18);
        assertEq(g.userLiability(), 0);
        assertEq(g.teamUnclaimed(), 0);
        assertEq(mad.balanceOf(address(g)), g.lpDust());
        vm.prank(TREASURY);
        vm.expectRevert();
        g.postEcosystemBounty(_ecoParams(1));
    }

    function test_postEcosystemBounty_bucketGuard_drainUsersTeamFirst() public {
        _armRun();
        vm.warp(g.genesisAt() + 48 * 30 days);
        vm.prank(alice);
        g.claim();
        vm.prank(bob);
        g.claim();
        g.teamClaim();
        assertEq(g.ecoAvailable(), 20_000_000e18 + g.lpDust());
        vm.prank(TREASURY);
        vm.expectRevert(Genesis.OverCap.selector);
        g.postEcosystemBounty(_ecoParams(uint96(20_000_000e18 + 1)));
        _post(20_000_000e18);
    }

    // ---------------------------------------------------------- fees / buyback / NFTs

    function test_collectFees_toTreasury() public {
        _armRun();
        uint256 c = g.coreTokenId();
        uint256 l = g.ladderTokenId();
        // fees sit in the POSM: add extra tokens there so they are distinct from principal
        usdc.mint(address(posm), 50e6);
        deal(address(mad), address(posm), mad.balanceOf(address(posm)) + 300e18, false);
        bool madIs0 = address(mad) < address(usdc);
        posm.accrue(c, madIs0 ? 100e18 : 30e6, madIs0 ? 30e6 : 100e18);
        posm.accrue(l, madIs0 ? 200e18 : 20e6, madIs0 ? 20e6 : 200e18);
        vm.prank(alice);
        g.collectFees();
        assertEq(usdc.balanceOf(TREASURY), 50e6);
        assertEq(mad.balanceOf(TREASURY), 300e18);
        assertEq(posm.ownerOf(c), address(g));
        assertEq(posm.ownerOf(l), address(g));
    }

    function test_forwardBuyback_onlyBurner() public {
        _armRun();
        vm.expectRevert(Genesis.NotBurner.selector);
        g.forwardBuyback();
        usdc.mint(address(router), 777e6);
        address b = g.burner();
        uint256 before = usdc.balanceOf(b);
        vm.prank(b);
        assertEq(g.forwardBuyback(), 777e6);
        assertEq(usdc.balanceOf(b), before + 777e6);
        assertEq(usdc.balanceOf(address(g)), 0);
    }

    function test_forwardBuyback_beforeRun() public {
        vm.prank(g.burner());
        vm.expectRevert(Genesis.NotRun.selector);
        g.forwardBuyback();
    }

    /// Invariant 3: Genesis exposes no selector that could move an NFT or remove liquidity.
    function test_noLiquidityExitSelectors() public {
        _armRun();
        bytes4[6] memory sels = [
            bytes4(keccak256("transferFrom(address,address,uint256)")),
            bytes4(keccak256("safeTransferFrom(address,address,uint256)")),
            bytes4(keccak256("approve(address,uint256)")),
            bytes4(keccak256("setApprovalForAll(address,bool)")),
            bytes4(keccak256("decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))")),
            bytes4(keccak256("burn(uint256)"))
        ];
        for (uint256 i; i < sels.length; ++i) {
            (bool ok,) = address(g).call(abi.encodeWithSelector(sels[i], address(1), address(2), g.coreTokenId()));
            assertFalse(ok);
        }
    }
}

/// Same flows with USDC = token0 (the other sort order).
contract GenesisUsdcToken0Test is GenesisBase {
    function setUp() public { _deploy(true); }

    function test_run_usdcToken0() public {
        _armRun();
        MockPool p = MockPool(g.pool());
        assertEq(p.token0(), address(usdc));
        assertEq(p.tick(), g.TICK_P0_USDC0());
        assertEq(p.sqrtPriceX96(), g.SQRT_P0_USDC0());
        (, int24 lo, int24 hi,,,) = posm.pos(g.ladderTokenId());
        assertLe(hi, p.tick());                       // ladder entirely below the tick -> MAD (token1) only
        assertGe(lo, g.TICK_P0_USDC0() - 46054);
        assertEq(usdc.balanceOf(address(g)), 0);
        assertEq(usdc.balanceOf(address(posm)) + usdc.balanceOf(g.burner()), RESERVE);
        assertEq(mad.balanceOf(address(posm)) + g.lpDust(), 50_000_000e18);
        assertLt(g.lpDust(), 1e18);
    }

    function test_run_usdcToken0_realignsHostile() public {
        address p3000 = factory.createPool(address(mad), address(usdc), 3000);
        MockPool(p3000).initialize(g.SQRT_P0_USDC0() / 3);
        vm.prank(TREASURY);
        g.arm(true);
        vm.expectRevert(Genesis.PoolHostile.selector);
        g.run();
        g.realign(g.SQRT_P0_USDC0());
        assertTrue(g.realignDone());
        g.run();
        assertEq(MockPool(g.pool()).fee(), 3000);
        assertEq(MockPool(g.pool()).tick(), g.TICK_P0_USDC0(), "realigned (USDC = token0 direction)");
    }

    function test_claimAndTeam_usdcToken0() public {
        _armRun();
        vm.warp(g.genesisAt() + 30 days);
        vm.prank(alice);
        assertEq(g.claim(), ALICE_ALLOC);
        vm.warp(g.genesisAt() + 3 * 365 days);
        assertEq(g.teamClaim(), 20_000_000e18);
    }
}
