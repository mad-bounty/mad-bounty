// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Regression tests for the R1/B3 adversarial findings, all fixed:
///   C-1  pool-poison permanent launch DoS  -> realignment (0.3% tier only, Genesis swaps to p0)
///   C-2  buyback always reverts             -> 7-field SwapRouter02 ABI
///   H-1  minOut ignores own price impact    -> whole-balance spend + sqrtPriceLimitX96 bound
///   H-2  run() dead at reserve > $100k      -> core capped at LP_BUCKET - MIN_LADDER (45M)
///   B3-P1 run() gas > Base per-tx cap       -> preStage()
/// Runs against a Base MAINNET fork with the real Uniswap contracts.
import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Genesis} from "../src/v2/token/Genesis.sol";
import {BuybackBurner} from "../src/v2/token/BuybackBurner.sol";
import {IUniswapV3Pool, IFeeRouterToken} from "../src/v2/token/interfaces/ITokenLane.sol";
import {TickMath} from "../src/v2/token/vendor/TickMath.sol";

interface IFactory { function createPool(address,address,uint24) external returns (address);
    function getPool(address,address,uint24) external view returns (address); }
interface IPool {
    function initialize(uint160) external;
    function mint(address recipient, int24 lo, int24 hi, uint128 amount, bytes calldata data) external returns (uint256, uint256);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 limit, bytes calldata data) external returns (int256, int256);
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
    function token0() external view returns (address);
    function tickSpacing() external view returns (int24);
    function liquidity() external view returns (uint128);
}

/// Stand-in router holding the reserve, as in ForkGenesis.t.sol.
contract MockRouter {
    address public usdc; address public sink; address public core;
    bool public launched;
    uint256 public externalFunders = 3; uint256 public externalNetFees;
    uint256 public allocationTotal = 5_000_000e18;
    mapping(address => uint256) public allocationOf;
    constructor(address u) { usdc = u; }
    function setSink(address s) external { sink = s; }
    function launch() external returns (uint256 out) {
        require(msg.sender == sink && !launched); launched = true;
        out = IERC20(usdc).balanceOf(address(this)); IERC20(usdc).transfer(sink, out);
    }
    function pullBuyback() external returns (uint256 out) {
        require(msg.sender == sink && launched);
        out = IERC20(usdc).balanceOf(address(this)); IERC20(usdc).transfer(sink, out);
    }
}

/// Attacker that mints raw V3 liquidity and pays in callbacks (USDC-only poison).
contract Poisoner {
    address usdc;
    constructor(address u) { usdc = u; }
    function poison(address pool, int24 lo, int24 hi, uint128 liq) external { IPool(pool).mint(address(this), lo, hi, liq, ""); }
    function uniswapV3MintCallback(uint256 a0, uint256 a1, bytes calldata) external {
        address t0 = IPool(msg.sender).token0();
        if (a0 > 0) IERC20(t0).transfer(msg.sender, a0);
        if (a1 > 0) IERC20(t0 == usdc ? address(0) : usdc).transfer(msg.sender, a1);
    }
    function uniswapV3SwapCallback(int256 a0, int256 a1, bytes calldata) external {
        address t0 = IPool(msg.sender).token0();
        if (a0 > 0) IERC20(t0).transfer(msg.sender, uint256(a0));
        if (a1 > 0) IERC20(t0 == usdc ? address(0) : usdc).transfer(msg.sender, uint256(a1));
    }
}

contract ForkRegressionR1 is Test {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant FACT = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address constant POSM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address constant SR02 = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address treasury = address(0x7EA);
    MockRouter r; Genesis g; address mad;

    function _deploy(uint256 reserve) internal {
        vm.createSelectFork("https://mainnet.base.org", 66121445);
        r = new MockRouter(USDC);
        g = new Genesis(IFeeRouterToken(address(r)), treasury, FACT, POSM, SR02);
        r.setSink(address(g));
        deal(USDC, address(r), reserve);
        vm.prank(treasury); g.arm(true);
        mad = g.token();
    }

    // ---------------------------------------------------------------- C-1: poison all 3 tiers, realign() then run() launches
    function test_F1_poolPoison_realigns() public {
        _deploy(10_000e6);
        Poisoner atk = new Poisoner(USDC);
        deal(USDC, address(atk), 30e6);
        uint24[3] memory tiers = [uint24(3000), uint24(500), uint24(10000)];
        for (uint256 i; i < 3; ++i) {
            address p = IFactory(FACT).createPool(mad, USDC, tiers[i]);
            int24 s = IPool(p).tickSpacing();
            bool madIs0 = mad < USDC;
            if (madIs0) {
                IPool(p).initialize(TickMath.getSqrtRatioAtTick(-338474 + 69080));
                atk.poison(p, (-400000 / s) * s, (-300000 / s) * s, 1e9);
            } else {
                IPool(p).initialize(TickMath.getSqrtRatioAtTick(338473 - 69080));
                atk.poison(p, (300000 / s) * s, (400000 / s) * s, 1e9);
            }
        }
        // IMD-2: run() no longer realigns in-tx (exceeds 2^24 gas with dust positions).
        // Chunk the realignment via realign() until the pool is back at p0, then run().
        bool madIs0 = mad < USDC;
        uint160 sqrtP0 = madIs0 ? Genesis(payable(address(g))).SQRT_P0_MAD0() : Genesis(payable(address(g))).SQRT_P0_USDC0();
        vm.expectRevert(Genesis.PoolHostile.selector);
        g.run();
        while (!g.realignDone()) {
            g.realign(sqrtP0);
        }
        g.run();
        assertTrue(g.executed());
        IUniswapV3Pool p = IUniswapV3Pool(g.pool());
        (, int24 t,,,,,) = p.slot0();
        assertApproxEqAbs(int256(t), (mad < USDC ? int256(-338474) : int256(338473)), 2, "realigned to p0");
    }

    /// Mainnet sequence under attack: all tiers poisoned, then realign() chunks, preStage() steps, then run().
    /// Every single call must fit Base's per-tx cap of 2^24 gas (EIP-7825).
    function test_F1_poisoned_preStage_run_eachTxUnderCap() public {
        _deploy(10_000e6);
        Poisoner atk = new Poisoner(USDC);
        deal(USDC, address(atk), 30e6);
        bool madIs0 = mad < USDC;
        uint24[3] memory tiers = [uint24(3000), uint24(500), uint24(10000)];
        for (uint256 i; i < 3; ++i) {
            address p = IFactory(FACT).createPool(mad, USDC, tiers[i]);
            int24 s = IPool(p).tickSpacing();
            if (madIs0) {
                IPool(p).initialize(TickMath.getSqrtRatioAtTick(-338474 + 69080));
                atk.poison(p, (-400000 / s) * s, (-300000 / s) * s, 1e9);
            } else {
                IPool(p).initialize(TickMath.getSqrtRatioAtTick(338473 - 69080));
                atk.poison(p, (300000 / s) * s, (400000 / s) * s, 1e9);
            }
        }
        uint256 cap = 1 << 24;
        uint256 maxStep;
        // IMD-2: chunk the realignment before preStage/run
        uint160 sqrtP0 = madIs0 ? Genesis(payable(address(g))).SQRT_P0_MAD0() : Genesis(payable(address(g))).SQRT_P0_USDC0();
        while (!g.realignDone()) {
            uint256 g0 = gasleft();
            g.realign(sqrtP0);
            uint256 used = g0 - gasleft();
            if (used > maxStep) maxStep = used;
        }
        while (!g.preStageDone()) {
            uint256 g0 = gasleft();
            g.preStage();
            uint256 used = g0 - gasleft();
            if (used > maxStep) maxStep = used;
        }
        uint256 r0 = gasleft();
        g.run();
        uint256 runGas = r0 - gasleft();
        console2.log("max step gas (realign/preStage)", maxStep);
        console2.log("run() gas (poisoned, realigned)", runGas);
        console2.log("MAD sold realigning", g.realignMadSpent());
        assertLt(maxStep, cap, "each step fits the Base tx cap");
        assertLt(runGas, cap, "run() fits the Base tx cap");
        (, int24 t,,,,,) = IUniswapV3Pool(g.pool()).slot0();
        assertApproxEqAbs(int256(t), madIs0 ? int256(-338474) : int256(338473), 2, "at p0");
    }

    // ---------------------------------------------------------------- B3-P1: preStage() + run() fits the Base tx gas cap
    function test_preStage_runFitsTxGasCap() public {
        _deploy(10_000e6);
        while (!g.preStageDone()) g.preStage();
        uint256 gasBefore = gasleft();
        g.run();
        uint256 used = gasBefore - gasleft();
        assertLt(used, 2_000_000, "run() must fit comfortably under the 2^24 Base cap");
        assertTrue(g.executed());
    }

    function test_preStage_idempotent() public {
        _deploy(10_000e6);
        while (!g.preStageDone()) g.preStage();
        vm.expectRevert(Genesis.AlreadyPreStaged.selector);
        g.preStage();
    }

    // ---------------------------------------------------------------- H-2: reserve > $100k, run() succeeds, ladder >= MIN_LADDER
    function test_F5_largeReserve_runSucceeds() public {
        _deploy(150_000e6);
        while (!g.preStageDone()) g.preStage();
        g.run();
        assertTrue(g.executed());
        assertGt(g.ladderTokenId(), 0, "ladder minted");
        (,,,,, int24 lo,, uint128 ladderLiquidity,,,,) =
            _posmPositions(g.ladderTokenId());
        assertGt(ladderLiquidity, 0, "ladder has real liquidity");
        console2.logInt(lo);
    }

    function _posmPositions(uint256 tokenId) internal view returns (uint96, address, address, address, uint24, int24, int24, uint128, uint256, uint256, uint128, uint128) {
        // 12-tuple via a low-level call to POSM
        (bool ok, bytes memory data) = POSM.staticcall(abi.encodeWithSignature(
            "positions(uint256)", tokenId));
        require(ok, "positions() failed");
        return abi.decode(data, (uint96, address, address, address, uint24, int24, int24, uint128, uint256, uint256, uint128, uint128));
    }

    // ---------------------------------------------------------------- C-2: buyback uses the real Base SwapRouter02 (7-field ABI)
    function test_F2_buyback_realSwapRouter02_burns() public {
        _deploy(10_000e6);
        while (!g.preStageDone()) g.preStage();
        g.run();
        // Post-launch fees accrue to the router.
        vm.warp(block.timestamp + 2 hours); vm.roll(block.number + 100);
        deal(USDC, address(r), 500e6);
        BuybackBurner b = BuybackBurner(g.burner());
        uint256 supplyBefore = _madSupply();
        // With the C-2 fix the selector matches; the TWAP reverts until 30 min pass.
        vm.warp(block.timestamp + 30 minutes); vm.roll(block.number + 100);
        b.buyback();
        assertLt(_madSupply(), supplyBefore, "MAD was bought and burned via the REAL SwapRouter02");
        assertEq(IERC20(USDC).balanceOf(address(b)), 0, "burner holds no USDC after");
    }

    /// H-1 regression (was: a $2k+ buyback failed its own 2% floor and locked up forever). A $5,000 buyback
    /// against the $10k core position now partially fills up to the 2% price band, never reverts, and the
    /// unfilled USDC stays in the burner for the next round.
    function test_F3_largeBuyback_partialFill_noRevert() public {
        _deploy(10_000e6);
        while (!g.preStageDone()) g.preStage();
        g.run();
        IUniswapV3Pool p = IUniswapV3Pool(g.pool());
        (uint160 spBefore,,,,,,) = p.slot0();
        vm.warp(block.timestamp + 31 minutes); vm.roll(block.number + 150);
        deal(USDC, address(r), 5_000e6);
        BuybackBurner b = BuybackBurner(g.burner());
        uint256 s0 = _madSupply();
        b.buyback();
        uint256 burned = s0 - _madSupply();
        uint256 left = IERC20(USDC).balanceOf(address(b));
        (uint160 spAfter,,,,,,) = p.slot0();
        console2.log("sqrtPrice ratio after/before x1e6", uint256(spAfter) * 1e6 / uint256(spBefore));
        console2.log("burned MAD", burned / 1e18);
        console2.log("USDC left for next round", left / 1e6);
        assertGt(burned, 0, "bought and burned");
        assertGt(left, 0, "partial fill: remainder kept");
        // execution bounded at 2% in PRICE from the TWAP: sqrtPrice in [sqrt(.98), sqrt(1.02)] of the TWAP price.
        // The TWAP reference is getSqrtRatioAtTick(avg tick), a whole tick at or below spot, so allow one tick
        // (sqrt 1.0001 ~ 0.005%) of slack against spot.
        uint256 hi = uint256(spBefore) * 101001 / 100000;
        uint256 lo = uint256(spBefore) * 98989 / 100000;
        assertTrue(uint256(spAfter) <= hi && uint256(spAfter) >= lo, "price moved <= 2%");
    }

    function _madSupply() internal view returns (uint256) {
        (bool ok, bytes memory data) = mad.staticcall(abi.encodeWithSignature("totalSupply()"));
        require(ok);
        return abi.decode(data, (uint256));
    }
}
