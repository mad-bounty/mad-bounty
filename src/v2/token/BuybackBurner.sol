// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "./interfaces/ITokenLane.sol";
import "./vendor/FullMath.sol";
import "./vendor/TickMath.sol";

/// @notice Minimal Genesis interface used by BuybackBurner only.
interface IGenesisBurner {
    function forwardBuyback() external returns (uint256 usdc);
    function pool() external view returns (address);
    /// @notice Timestamp when Genesis.run() succeeded; 0 before launch.
    function genesisAt() external view returns (uint64);
}

/// @title BuybackBurner
/// @notice Pulls USDC from Genesis via forwardBuyback(), swaps to MAD on Uniswap V3,
///         burns all MAD received (plus any residual balance). Enforces a 7-day cooldown
///         and a 30-minute TWAP-based 2 % slippage floor.
contract BuybackBurner {
    using SafeERC20 for IERC20;

    // ── events / errors ──────────────────────────────────────────────────────

    event Buyback(uint256 usdcSpent, uint256 madBurned);
    error TwapNotReady();
    error TwapWindow();

    // ── constants ────────────────────────────────────────────────────────────

    uint32  private constant TWAP_PERIOD  = 1800;   // 30 minutes
    uint256 private constant COOLDOWN     = 7 days;
    /// @dev IMD-4: a fill covering less than MIN_FILL_BPS of pulled USDC does not lock
    ///      the cooldown. An attacker who pins spot just inside the 2 % limit spends a
    ///      few dollars per week in fees but fills only dust; without this guard they
    ///      freeze the buyback sink for 7 days per attempt.
    uint256 private constant MIN_FILL_BPS = 2000;   // 20 %

    // ── immutables ───────────────────────────────────────────────────────────

    address       public immutable genesis;
    IMADToken     public immutable mad;
    ISwapRouter02 public immutable swapRouter;
    address       public immutable usdc;

    // ── state ────────────────────────────────────────────────────────────────

    uint256 public lastBuyback;

    // ── constructor ──────────────────────────────────────────────────────────

    constructor(
        address       genesis_,
        IMADToken     mad_,
        ISwapRouter02 router_,
        address       usdc_
    ) {
        genesis    = genesis_;
        mad        = mad_;
        swapRouter = router_;
        usdc       = usdc_;
    }

    // ── external ─────────────────────────────────────────────────────────────

    function buyback() external {
        require(block.timestamp >= lastBuyback + COOLDOWN, "Cooldown");

        // IMD-1: the TWAP window must be entirely post-launch. Before launch the pool
        // had no MAD liquidity, so anyone could pin it to any price for free, making
        // the 2 % limit up to ~100x off spot in the first buyback block.
        uint64 launchedAt = IGenesisBurner(genesis).genesisAt();
        if (launchedAt == 0 || block.timestamp < uint256(launchedAt) + TWAP_PERIOD) revert TwapWindow();

        IUniswapV3Pool pool_ = IUniswapV3Pool(IGenesisBurner(genesis).pool());

        // 30-min TWAP; reverts TwapNotReady if the pool history is insufficient.
        int24   tickAvg      = _twapTick(pool_);
        uint160 sqrtPriceX96 = TickMath.getSqrtRatioAtTick(tickAvg);
        // H-1: bound the EXECUTION price, not just the output. The swap stops once the
        // price is 2 % worse than the 30-min TWAP; anything unfilled stays here for the
        // next round. sqrt(1.02) ~= 1.00995, sqrt(0.98) ~= 0.98995. Buying MAD raises
        // its price: MAD = token0 → sqrtPrice rises; USDC = token0 → sqrtPrice falls.
        bool madIs0 = address(mad) < usdc;
        uint160 limitPrice = madIs0
            ? uint160(FullMath.mulDiv(sqrtPriceX96, 100995, 100000))
            : uint160(FullMath.mulDiv(sqrtPriceX96, 98995, 100000));

        // IMD-5: if spot is already at or beyond limitPrice the router reverts 'SPL'
        // (it requires the limit strictly beyond the current price). Return early
        // so nothing is spent and the cooldown is not consumed.
        (uint160 spot,,,,,,) = pool_.slot0();
        if (madIs0 ? spot >= limitPrice : spot <= limitPrice) return;

        // CEI (R2-B1, decision 12-05): lock cooldown before external calls.
        lastBuyback = block.timestamp;
        IGenesisBurner(genesis).forwardBuyback();
        // Spend the whole balance (forwarded reserve + run() dust + any unfilled remainder): H-1, L-1.
        uint256 totalUsdc = IERC20(usdc).balanceOf(address(this));
        if (totalUsdc == 0) return;

        IERC20(usdc).forceApprove(address(swapRouter), totalUsdc);

        // C-2 fix: Base SwapRouter02 uses the 7-field V2 ABI (no deadline).
        swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn:           usdc,
                tokenOut:          address(mad),
                fee:               pool_.fee(),
                recipient:         address(this),
                amountIn:          totalUsdc,
                amountOutMinimum:  0,     // price limit is the bound; partial fills allowed
                sqrtPriceLimitX96: limitPrice
            })
        );

        IERC20(usdc).forceApprove(address(swapRouter), 0);
        uint256 spent = totalUsdc - IERC20(usdc).balanceOf(address(this));

        // IMD-4: roll back cooldown when fill is below the MIN_FILL_BPS threshold.
        if (spent * 10_000 < totalUsdc * MIN_FILL_BPS) lastBuyback = 0;

        // Burn all MAD held — sweeps any residual dust from prior rounds too.
        uint256 totalBurn = mad.balanceOf(address(this));
        mad.burn(totalBurn);

        emit Buyback(spent, totalBurn);
    }

    // ── internal ─────────────────────────────────────────────────────────────

    /// @dev Returns the 30-min time-weighted average tick.
    ///      Reverts TwapNotReady if pool_.observe() reverts (window too short).
    function _twapTick(IUniswapV3Pool pool_) internal view returns (int24) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_PERIOD; // 1800 s ago
        secondsAgos[1] = 0;           // now

        try pool_.observe(secondsAgos) returns (
            int56[] memory tickCumulatives,
            uint160[] memory
        ) {
            return int24(
                (tickCumulatives[1] - tickCumulatives[0]) /
                int56(int32(TWAP_PERIOD))
            );
        } catch {
            revert TwapNotReady();
        }
    }
}
