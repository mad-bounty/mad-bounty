// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FeeRouter} from "../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../src/v2/MADBountyCoreV2.sol";
import {Genesis} from "../src/v2/token/Genesis.sol";
import {BuybackBurner} from "../src/v2/token/BuybackBurner.sol";
import {ICoreToken, IFeeRouterToken, ISwapRouter02} from "../src/v2/token/interfaces/ITokenLane.sol";
import {TickMath} from "../src/v2/token/vendor/TickMath.sol";

// ====================================================================== real-mainnet interfaces

interface IUniFactory {
    function getPool(address a, address b, uint24 fee) external view returns (address);
    function createPool(address a, address b, uint24 fee) external returns (address);
}

interface IUniPool {
    function token0() external view returns (address);
    function fee() external view returns (uint24);
    function liquidity() external view returns (uint128);
    function initialize(uint160 sqrtPriceX96) external;
    function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16 cardNext, uint8, bool);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external returns (int256, int256);
}

interface IPOSM {
    struct MintParams {
        address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper;
        uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min;
        address recipient; uint256 deadline;
    }
    function mint(MintParams calldata) external payable returns (uint256, uint128, uint256, uint256);
    function ownerOf(uint256) external view returns (address);
    function positions(uint256) external view returns (uint96, address, address, address, uint24, int24, int24, uint128,
        uint256, uint256, uint128, uint128);
}

/// @dev The REAL SwapRouter02 ABI (IV3SwapRouter): 7 fields, no deadline. Selector 0x04e45aaf.
interface IRealSwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn; address tokenOut; uint24 fee; address recipient;
        uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

interface IPoolCard { function increaseObservationCardinalityNext(uint16) external; }

// ====================================================================== test helpers

/// @dev Moves the price of an EMPTY pool (no liquidity) to `target` for free: a zero-liquidity swap steps straight
///      to the limit and owes nothing. This is the "realign" anyone can do after a hostile initialize.
contract Realigner {
    function realign(IUniPool p, uint160 target) external {
        (uint160 cur,,,,,,) = p.slot0();
        p.swap(address(this), target < cur, 1, target, "");
    }
    function uniswapV3SwapCallback(int256, int256, bytes calldata) external {}
}

/// @dev Exposes the 8-field (v1 SwapRouter) exactInputSingle that BuybackBurner calls and forwards it to the real
///      SwapRouter02. Only used to prove the rest of the buyback path (TWAP, quote, swap, burn) on the real pool.
contract SwapRouter02Shim {
    IRealSwapRouter02 public immutable real;
    constructor(address r) { real = IRealSwapRouter02(r); }
    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external returns (uint256) {
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        IERC20(p.tokenIn).approve(address(real), p.amountIn);
        return real.exactInputSingle(IRealSwapRouter02.ExactInputSingleParams(
            p.tokenIn, p.tokenOut, p.fee, p.recipient, p.amountIn, p.amountOutMinimum, p.sqrtPriceLimitX96));
    }
}

// ====================================================================== base

/// Full token-launch e2e on a Base mainnet fork with the REAL FeeRouter, MADBountyCoreV2, Genesis, Uniswap V3
/// factory / NonfungiblePositionManager / SwapRouter02 and Circle USDC. Run with
///   forge test --match-path 'test/ForkGenesis*' --fork-url https://mainnet.base.org -vv
/// (one pinned block for the whole run so the RPC cache is shared; setUp does not create its own fork).
/// The LP reserve is reached through 200 real Paid $1,000 USDC bounties (5% fee = $50 each = $10,000), not a
/// direct transfer + sync(), so allocation and gate leg A are earned exactly as on mainnet.
abstract contract ForkGenesisBase is Test {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address constant POSM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address constant SWAP_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address constant TREASURY = 0x4a1447FC0466cECFCa2966E1116204E7906B5aF7;
    uint256 constant N_BOUNTIES = 200;
    uint96 constant REWARD = 1_000e6;
    uint96 constant DEPOSIT = 100e6;

    FeeRouter router;
    MADBountyCoreV2 core;
    Genesis genesis;
    IERC20 mad;
    IERC20 usdc = IERC20(USDC);
    bool madIs0;

    address verifier = makeAddr("fork.verifier");
    address worker = makeAddr("fork.worker");
    address attacker = makeAddr("fork.attacker");
    address[3] funders;

    /// @dev Which sort order this concrete contract exercises. Reached deterministically by grinding the
    ///      Genesis CREATE2 salt (MAD = CREATE(genesis, nonce 1), so the salt picks MAD's address).
    function _wantMadIs0() internal pure virtual returns (bool);

    function setUp() public {
        require(block.chainid == 8453, "run with --fork-url https://mainnet.base.org");
        funders[0] = makeAddr("fork.funderA");
        funders[1] = makeAddr("fork.funderB");
        funders[2] = makeAddr("fork.funderC");
        _deploy(SWAP_ROUTER);
    }

    // ------------------------------------------------------------------ deploy (mirrors DeployV2Mainnet)

    function _deploy(address swapRouter) internal {
        address routerP = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        bytes memory init = abi.encodePacked(type(Genesis).creationCode,
            abi.encode(routerP, TREASURY, FACTORY, POSM, swapRouter));
        bytes32 h = keccak256(init);
        bytes32 salt;
        address gP;
        for (uint256 i; ; ++i) {
            salt = bytes32(i);
            gP = vm.computeCreate2Address(salt, h, address(this));
            if ((vm.computeCreateAddress(gP, 1) < USDC) == _wantMadIs0() && gP.code.length == 0) break;
        }
        address[] memory team = new address[](1);
        team[0] = TREASURY;
        router = new FeeRouter(IERC20(USDC), TREASURY, team, gP);
        require(address(router) == routerP, "router prediction");
        core = new MADBountyCoreV2(IERC20V2(USDC), IFeeRouterV2(address(router)), TREASURY, "ipfs://m", bytes32(0));
        router.setCore(address(core));
        genesis = new Genesis{salt: salt}(IFeeRouterToken(address(router)), TREASURY, FACTORY, POSM, swapRouter);
        require(address(genesis) == gP, "genesis prediction");
        mad = IERC20(genesis.token());
        core.setMad(address(mad));
        madIs0 = address(mad) < USDC;
        assertEq(madIs0, _wantMadIs0(), "sort order");
        assertEq(mad.totalSupply(), 100_000_000e18);
        assertEq(mad.balanceOf(address(genesis)), 100_000_000e18);
    }

    // ------------------------------------------------------------------ bounty helpers (real core, real USDC)

    function _params(uint96 reward, uint8 asset) internal view returns (MADBountyCoreV2.Params memory p) {
        p.verifier = verifier;
        p.reward = reward;
        p.deposit = reward / 10;
        p.workWindow = 1 hours;
        p.reviewWindow = 12 hours;
        p.openUntil = uint64(block.timestamp + 7 days);
        p.specHash = keccak256("fork spec");
        p.asset = MADBountyCoreV2.Asset(asset);
    }

    function _work(uint256 id) internal {
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256(abi.encode("ev", id)));
        vm.prank(verifier); core.settle(id, true, bytes32(0));
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Paid));
    }

    /// @dev One postBatch of `n` $1,000 USDC children from `funder`, each worked to Paid.
    function _paidBatch(address funder, uint256 n) internal {
        MADBountyCoreV2.Params[] memory ps = new MADBountyCoreV2.Params[](n);
        for (uint256 i; i < n; ++i) ps[i] = _params(REWARD, 0);
        deal(USDC, funder, uint256(REWARD) * n);
        vm.startPrank(funder);
        usdc.approve(address(core), type(uint256).max);
        uint256 first = core.nextId();
        core.postBatch(MADBountyCoreV2.ParentSpec(keccak256("batch")), ps);
        vm.stopPrank();
        for (uint256 i; i < n; ++i) _work(first + i);
    }

    function _paidSingle(address funder, uint96 reward) internal returns (uint256 id) {
        deal(USDC, funder, usdc.balanceOf(funder) + reward);
        vm.startPrank(funder);
        usdc.approve(address(core), type(uint256).max);
        id = core.post(_params(reward, 0));
        vm.stopPrank();
        _work(id);
    }

    /// @dev 200 Paid $1,000 bounties across 3 external funders: reserve = $10,000 = LP_TARGET, leg A = 3.
    function _driveFees() internal {
        deal(USDC, worker, 1_000e6);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);
        _paidBatch(funders[0], 67);
        _paidBatch(funders[1], 67);
        _paidBatch(funders[2], 66);
        assertEq(core.unbookedFeeTotal(), 0, "every onFee hook fit the 200k cap");
        assertEq(core.routerOwedTotal(), 0);
        assertEq(router.reserve(), 10_000e6, "reserve == LP_TARGET");
        assertTrue(router.reserveReady());
        assertEq(router.externalFunders(), 3);
        assertEq(router.externalNetFees(), 10_000e6);
        assertEq(router.allocationTotal(), 5_000_000e18, "$10k basis / $0.002 = 5M MAD");
        assertEq(router.allocationOf(funders[0]), 67 * 25_000e18);
        assertEq(usdc.balanceOf(address(router)), 10_000e6);
    }

    function _armAndRun() internal returns (uint256 gasUsed) {
        vm.prank(TREASURY); genesis.arm(true);
        uint256 g = gasleft();
        genesis.run();
        gasUsed = g - gasleft();
    }

    function _t0() internal view returns (int24) { return madIs0 ? genesis.TICK_P0_MAD0() : genesis.TICK_P0_USDC0(); }
    function _sqrtP0() internal view returns (uint160) { return madIs0 ? genesis.SQRT_P0_MAD0() : genesis.SQRT_P0_USDC0(); }

    function _assertLaunched(uint24 expectFee) internal view returns (IUniPool p) {
        assertTrue(router.launched());
        assertEq(router.reserve(), 0);
        assertTrue(genesis.executed());
        p = IUniPool(genesis.pool());
        assertEq(address(p), IUniFactory(FACTORY).getPool(address(mad), USDC, expectFee), "pool tier");
        assertEq(p.fee(), expectFee);
        assertEq(p.token0(), madIs0 ? address(mad) : USDC);
        (, int24 tick,,, uint16 cardNext,,) = p.slot0();
        int24 t0 = _t0();
        assertTrue(tick >= t0 - 1 && tick <= t0 + 1, "price within 1 tick of 0.002");
        assertEq(cardNext, 1000);
        assertGt(p.liquidity(), 0);
        // both LP NFTs held by Genesis, liquidity > 0
        IPOSM pm = IPOSM(POSM);
        assertEq(pm.ownerOf(genesis.coreTokenId()), address(genesis));
        assertEq(pm.ownerOf(genesis.ladderTokenId()), address(genesis));
        (,,,,,,, uint128 lc,,,,) = pm.positions(genesis.coreTokenId());
        (,,,,,,, uint128 ll,,,,) = pm.positions(genesis.ladderTokenId());
        assertGt(lc, 0);
        assertGt(ll, 0);
        // unused user allocation burned: 10M - 5M
        uint256 alloc = router.allocationTotal();
        assertEq(mad.totalSupply(), 100_000_000e18 - (10_000_000e18 - alloc), "unused allocation burned");
        assertEq(genesis.userLiability(), alloc);
        // Genesis keeps exactly: user liability + team 20M + eco 20M + LP dust
        assertEq(mad.balanceOf(address(genesis)), alloc + 40_000_000e18 + genesis.lpDust());
        assertEq(usdc.balanceOf(address(genesis)), 0);
    }

    // ================================================================== tests

    function test_fork_fullLaunch() public {
        _driveFees();
        uint256 g = _armAndRun();
        console2.log("madIs0", madIs0);
        console2.log("run() gas", g);
        _assertLaunched(3000);
        IUniPool p = IUniPool(genesis.pool());
        (uint160 sp,,,,,,) = p.slot0();
        assertEq(sp, _sqrtP0(), "Genesis initialised at exact p0");
        console2.log("lpDust (MAD wei)", genesis.lpDust());
        console2.log("USDC to burner", usdc.balanceOf(genesis.burner()));
        console2.log("pool USDC", usdc.balanceOf(address(p)));
        console2.log("pool MAD", mad.balanceOf(address(p)) / 1e18);
        // reserve went into the pool, leftover to the burner
        assertEq(usdc.balanceOf(address(p)) + usdc.balanceOf(genesis.burner()), 10_000e6);
        assertGe(usdc.balanceOf(address(p)), 9_990e6, "core position took ~all the reserve");
    }

    function test_fork_claims_team_eco() public {
        _driveFees();
        _armAndRun();
        uint256 t = genesis.genesisAt();
        address f = funders[0];
        uint256 a = router.allocationOf(f);

        vm.warp(t + 15 days);
        vm.prank(f); uint256 c1 = genesis.claim();
        assertEq(c1, a / 2);
        vm.warp(t + 30 days);
        vm.prank(f); uint256 c2 = genesis.claim();
        assertEq(c1 + c2, a);
        assertEq(mad.balanceOf(f), a);
        vm.warp(t + 40 days);
        vm.prank(f); assertEq(genesis.claim(), 0);

        // team: before the cliff teamClaim() does not revert, it pays 0 (spec in brief said "reverts")
        vm.warp(t + 365 days - 1);
        uint256 tb = mad.balanceOf(TREASURY);
        assertEq(genesis.teamClaim(), 0);
        assertEq(mad.balanceOf(TREASURY), tb);

        // ecosystem bounty (back at day 30 headroom is 20M*30/1440 = 416,666 MAD; at day 365 far more)
        uint256 reward = 100_000e18;
        ICoreToken.Params memory ep;
        ep.verifier = verifier;
        ep.reward = uint96(reward);
        ep.deposit = uint96(reward / 10);
        ep.workWindow = 1 hours;
        ep.reviewWindow = 12 hours;
        ep.openUntil = uint64(block.timestamp + 7 days);
        ep.specHash = keccak256("eco");
        ep.asset = 0;                 // forced to MAD by Genesis
        ep.funder = attacker;          // forced to 0
        vm.expectRevert(Genesis.NotTreasury.selector);
        genesis.postEcosystemBounty(ep);
        uint256 supplyBefore = mad.totalSupply();
        vm.prank(TREASURY); uint256 id = genesis.postEcosystemBounty(ep);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        assertEq(uint8(b.asset), 1);
        assertEq(b.funder, address(genesis));
        assertEq(b.reward, reward);
        assertEq(mad.balanceOf(address(b.vault)), reward);
        // worked to Paid by the funder who claimed MAD: 5% MAD fee burns
        vm.startPrank(f);
        mad.approve(address(core), type(uint256).max);
        core.claim(id, 0, "");
        core.submit(id, keccak256("eco-ev"));
        vm.stopPrank();
        vm.prank(verifier); core.settle(id, true, bytes32(0));
        assertEq(mad.balanceOf(f), a + reward - reward * 5 / 100);
        assertEq(mad.totalSupply(), supplyBefore - reward * 5 / 100, "MAD fee burned");

        vm.warp(t + 365 days);
        uint256 paid = genesis.teamClaim();
        assertEq(paid, uint256(20_000_000e18) * 365 days / (3 * 365 days));
        assertEq(mad.balanceOf(TREASURY) - tb, paid);
    }

    function test_fork_collectFees_toTreasury() public {
        _driveFees();
        _armAndRun();
        IUniPool p = IUniPool(genesis.pool());
        address trader = makeAddr("fork.trader");
        deal(USDC, trader, 1_000e6);
        vm.startPrank(trader);
        usdc.approve(SWAP_ROUTER, type(uint256).max);
        mad.approve(SWAP_ROUTER, type(uint256).max);
        uint256 got = IRealSwapRouter02(SWAP_ROUTER).exactInputSingle(IRealSwapRouter02.ExactInputSingleParams(
            USDC, address(mad), p.fee(), trader, 1_000e6, 0, 0));
        IRealSwapRouter02(SWAP_ROUTER).exactInputSingle(IRealSwapRouter02.ExactInputSingleParams(
            address(mad), USDC, p.fee(), trader, got / 2, 0, 0));
        vm.stopPrank();
        console2.log("MAD for $1000", got / 1e18);
        uint256 u0 = usdc.balanceOf(TREASURY);
        uint256 m0 = mad.balanceOf(TREASURY);
        genesis.collectFees();
        assertGt(usdc.balanceOf(TREASURY) - u0, 2.9e6, "~0.3% of $1000 USDC fee");
        assertGt(mad.balanceOf(TREASURY) - m0, 0, "MAD-side fee");
        // liquidity untouched
        (,,,,,,, uint128 lc,,,,) = IPOSM(POSM).positions(genesis.coreTokenId());
        assertGt(lc, 0);
        assertEq(IPOSM(POSM).ownerOf(genesis.coreTokenId()), address(genesis));
    }

    /// REAL-MAINNET FINDING: ITokenLane.ISwapRouter02.ExactInputSingleParams carries a trailing `deadline` (8 fields,
    /// selector 0x10c29d98). That signature exists on NO Uniswap router: v1 SwapRouter has deadline 5th
    /// (0x414bf389), Base's SwapRouter02 has no deadline (0x04e45aaf). So BuybackBurner.buyback() reverts against the
    /// real router. Unit tests mocked the router with the same struct and could not see this.
    function test_fork_buyback_realSwapRouter02_reverts_selectorMismatch() public {
        _driveFees();
        _armAndRun();
        uint256 t = genesis.genesisAt();
        _paidSingle(funders[1], 1_000e6);                  // post-launch fee: 70% ($35) to reserve
        assertEq(router.reserve(), 35e6);
        vm.warp(t + 31 minutes);
        // the selector BuybackBurner uses is absent on the real router
        assertEq(ISwapRouter02.exactInputSingle.selector, bytes4(0x10c29d98));
        assertEq(IRealSwapRouter02.exactInputSingle.selector, bytes4(0x04e45aaf));
        ISwapRouter02.ExactInputSingleParams memory bad;
        (bool ok,) = SWAP_ROUTER.call(abi.encodeCall(ISwapRouter02.exactInputSingle, (bad)));
        assertFalse(ok, "real SwapRouter02 has no 0x10c29d98");
        BuybackBurner bb = BuybackBurner(genesis.burner());
        vm.expectRevert();
        bb.buyback();
        assertEq(router.reserve(), 35e6, "whole tx reverted, reserve intact");
    }

    /// Same path with Genesis wired to a shim that speaks the burner's ABI and forwards to the real SwapRouter02:
    /// TWAP (real oracle), quote, swap on the real pool and burn all work.
    function test_fork_buyback_viaShim_burnsMAD() public {
        _deploy(address(new SwapRouter02Shim(SWAP_ROUTER)));
        _driveFees();
        _armAndRun();
        uint256 t = genesis.genesisAt();
        _paidSingle(funders[1], 1_000e6);
        BuybackBurner bb = BuybackBurner(genesis.burner());
        uint256 toBurner = usdc.balanceOf(address(bb));    // run() leftover sits in the burner, not swapped
        // TWAP not ready before 30 min of pool history
        vm.warp(t + 10 minutes);
        vm.expectRevert(BuybackBurner.TwapNotReady.selector);
        bb.buyback();
        vm.warp(t + 30 minutes);
        uint256 s0 = mad.totalSupply();
        bb.buyback();
        uint256 burned = s0 - mad.totalSupply();
        console2.log("buyback burned MAD", burned / 1e18);
        assertGt(burned, 35e6 * 5e14 * 97 / 100, "~$35 of MAD at p0 burned");
        assertEq(mad.balanceOf(address(bb)), 0);
        assertEq(router.reserve(), 0);
        assertEq(usdc.balanceOf(address(bb)), toBurner, "only forwarded USDC is spent");
        vm.expectRevert(bytes("Cooldown"));
        bb.buyback();
    }

    // ------------------------------------------------------------------ front-runs

    /// Attacker creates + initialises the 0.3% pool at 10x p0 before run(): run() skips it and takes 0.05%.
    function test_fork_frontrun_hostile03_fallsToNextTier() public {
        _driveFees();
        vm.startPrank(attacker);
        address p3 = IUniFactory(FACTORY).createPool(address(mad), USDC, 3000);
        IUniPool(p3).initialize(TickMath.getSqrtRatioAtTick(_t0() + 23027));
        vm.stopPrank();
        _armAndRun();
        _assertLaunched(500);
    }

    /// Attacker creates the 0.3% pool but leaves it uninitialised: Genesis initialises it at p0 and uses it.
    function test_fork_frontrun_uninitialised03_used() public {
        _driveFees();
        vm.prank(attacker); IUniFactory(FACTORY).createPool(address(mad), USDC, 3000);
        _armAndRun();
        _assertLaunched(3000);
    }

    /// All three tiers hostile: run() reverts PoolHostile with no state change; anyone realigns the empty 0.3% pool
    /// to p0 with a free zero-liquidity swap and run() then succeeds there.
    function test_fork_frontrun_allHostile_thenRealign() public {
        _driveFees();
        uint24[3] memory tiers = [uint24(3000), uint24(500), uint24(10000)];
        vm.startPrank(attacker);
        for (uint256 i; i < 3; ++i) {
            address a = IUniFactory(FACTORY).createPool(address(mad), USDC, tiers[i]);
            IUniPool(a).initialize(TickMath.getSqrtRatioAtTick(_t0() + (i == 1 ? -23027 : int24(23027))));
        }
        vm.stopPrank();
        vm.prank(TREASURY); genesis.arm(true);
        vm.expectRevert(Genesis.PoolHostile.selector);
        genesis.run();
        assertFalse(router.launched());
        assertEq(router.reserve(), 10_000e6);
        assertFalse(genesis.executed());

        Realigner r = new Realigner();
        r.realign(IUniPool(IUniFactory(FACTORY).getPool(address(mad), USDC, 3000)), _sqrtP0());
        genesis.run();
        _assertLaunched(3000);
    }

    /// Attacker initialises the 0.3% pool at exactly p0 and adds USDC-only liquidity (pre-run nobody else can hold
    /// MAD). run() takes that pool and Genesis's mint amounts are identical to a clean run: no loss.
    function test_fork_frontrun_attackerLPAtP0_noLoss() public {
        _driveFees();
        vm.prank(TREASURY); genesis.arm(true);

        uint256 snap = vm.snapshotState();
        genesis.run();
        uint256 cleanPoolUsdc = usdc.balanceOf(genesis.pool());
        uint256 cleanBurner = usdc.balanceOf(genesis.burner());
        uint256 cleanMadInPool = mad.balanceOf(genesis.pool());
        uint256 cleanDust = genesis.lpDust();
        vm.revertToState(snap);

        address p3 = IUniFactory(FACTORY).createPool(address(mad), USDC, 3000);
        vm.prank(attacker); IUniPool(p3).initialize(_sqrtP0());
        // USDC-only range on USDC's side of the price: below it if USDC = token1, above it if USDC = token0
        int24 t0 = _t0();
        (int24 lo, int24 hi) = madIs0
            ? (int24((t0 - 6000) / 60 * 60), int24((t0 - 600) / 60 * 60))
            : (int24((t0 + 600) / 60 * 60), int24((t0 + 6000) / 60 * 60));
        deal(USDC, attacker, 5_000e6);
        vm.startPrank(attacker);
        usdc.approve(POSM, type(uint256).max);
        (uint256 aid,, uint256 a0, uint256 a1) = IPOSM(POSM).mint(IPOSM.MintParams(
            madIs0 ? address(mad) : USDC, madIs0 ? USDC : address(mad), 3000, lo, hi,
            madIs0 ? 0 : 5_000e6, madIs0 ? 5_000e6 : 0, 0, 0, attacker, block.timestamp));
        vm.stopPrank();
        assertEq(madIs0 ? a1 : a0, 5_000e6, "attacker deposited USDC only");
        assertEq(madIs0 ? a0 : a1, 0);

        genesis.run();
        _assertLaunched(3000);
        assertEq(usdc.balanceOf(genesis.pool()), cleanPoolUsdc + 5_000e6);
        assertEq(usdc.balanceOf(genesis.burner()), cleanBurner, "same USDC leftover as clean run");
        assertEq(mad.balanceOf(genesis.pool()), cleanMadInPool, "same MAD in pool as clean run");
        assertEq(genesis.lpDust(), cleanDust);
        (uint160 sp,,,,,,) = IUniPool(p3).slot0();
        assertEq(sp, _sqrtP0(), "price unchanged by run");
        assertEq(IPOSM(POSM).ownerOf(aid), attacker);
    }

    // ------------------------------------------------------------------ EIP-7825 per-tx gas cap (Base Azul)

    uint256 constant TX_GAS_CAP = 16_777_216;   // 2^24, enforced on Base mainnet since the Azul hardfork

    /// REAL-MAINNET FINDING: a clean run() costs ~28M gas, almost all of it increaseObservationCardinalityNext(1000)
    /// (~1000 cold zero->nonzero SSTOREs). Base rejects any tx with gas limit > 2^24, so a clean run() can never be
    /// mined. Shown here by calling run() with the cap: it reverts (OOG) and changes nothing.
    function test_fork_run_cleanExceedsTxGasCap() public {
        _driveFees();
        vm.prank(TREASURY); genesis.arm(true);
        (bool ok,) = address(genesis).call{gas: TX_GAS_CAP}(abi.encodeCall(Genesis.run, ()));
        assertFalse(ok, "clean run() does not fit 2^24");
        assertFalse(router.launched());
        assertFalse(genesis.executed());
        // cost of the cardinality step alone, on a fresh pool
        IUniPool p = IUniPool(IUniFactory(FACTORY).createPool(address(mad), USDC, 3000));
        p.initialize(_sqrtP0());
        uint256 g = gasleft();
        IPoolCard(address(p)).increaseObservationCardinalityNext(1000);
        console2.log("cardinality 1->1000 gas", g - gasleft());
    }

    /// Workaround with no src change: anyone pre-creates the 0.3% pool at exactly p0 and grows its observation
    /// cardinality to 1000 in separate txs (each < 2^24). run() then finds a pool within 1 tick, the cardinality call
    /// is a no-op, and run() fits the cap.
    function test_fork_run_prestagedPool_fitsTxGasCap() public {
        _driveFees();
        IUniPool p = IUniPool(IUniFactory(FACTORY).createPool(address(mad), USDC, 3000));
        p.initialize(_sqrtP0());
        for (uint16 c = 250; c <= 1000; c += 250) {
            uint256 g = gasleft();
            IPoolCard(address(p)).increaseObservationCardinalityNext(c);
            assertLt(g - gasleft(), TX_GAS_CAP, "each staging tx fits");
        }
        vm.prank(TREASURY); genesis.arm(true);
        uint256 g0 = gasleft();
        (bool ok,) = address(genesis).call{gas: TX_GAS_CAP}(abi.encodeCall(Genesis.run, ()));
        uint256 used = g0 - gasleft();
        assertTrue(ok, "pre-staged run() fits 2^24");
        console2.log("pre-staged run() gas", used);
        _assertLaunched(3000);
    }

    // ------------------------------------------------------------------ misc

    function test_fork_gateAndTargetEnforced() public {
        vm.prank(TREASURY); genesis.arm(false);
        vm.expectRevert(Genesis.GateClosed.selector);
        genesis.run();
        // gate open (3 funders) but reserve < target
        deal(USDC, worker, 1_000e6);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);
        _paidSingle(funders[0], 20e6);
        _paidSingle(funders[1], 20e6);
        _paidSingle(funders[2], 20e6);
        assertEq(router.externalFunders(), 3);
        vm.expectRevert(FeeRouter.BelowTarget.selector);
        genesis.run();
        assertFalse(router.launched());
    }

    /// sync() on the real router books stray USDC into reserve pre-launch (no allocation). Mainnet reaches the
    /// reserve through real fees; this only documents the behaviour.
    function test_fork_syncBooksStrayUSDCIntoReserve() public {
        deal(USDC, address(router), 123e6);
        router.sync();
        assertEq(router.reserve(), 123e6);
        assertEq(router.allocationTotal(), 0);
    }

    function test_fork_tickConstants() public view {
        assertEq(TickMath.getTickAtSqrtRatio(genesis.SQRT_P0_MAD0()), genesis.TICK_P0_MAD0());
        assertEq(TickMath.getTickAtSqrtRatio(genesis.SQRT_P0_USDC0()), genesis.TICK_P0_USDC0());
        // p0 = 0.002 USDC/MAD: raw token1/token0 = 2e3/1e18 (MAD0) or 1e18/2e3 (USDC0)
        // scaled by 1e6 to avoid integer truncation: price x 1e24 / 2^192 ~= 2_000e6
        uint256 sp0 = genesis.SQRT_P0_MAD0();
        assertApproxEqRel(sp0 * sp0 * 1e24 / 2 ** 192, 2_000e6, 1e12);
        uint256 sp1 = genesis.SQRT_P0_USDC0();
        assertApproxEqRel((sp1 >> 48) * (sp1 >> 48) * 2_000 / 2 ** 96, 1e18, 1e12);
    }
}

/// MAD sorts below USDC (MAD = token0).
contract ForkGenesisMad0Test is ForkGenesisBase {
    function _wantMadIs0() internal pure override returns (bool) { return true; }
}

/// USDC sorts below MAD (USDC = token0).
contract ForkGenesisUsdc0Test is ForkGenesisBase {
    function _wantMadIs0() internal pure override returns (bool) { return false; }
}
