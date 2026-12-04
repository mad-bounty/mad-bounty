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

    // ── constants ────────────────────────────────────────────────────────────

    uint32  private constant TWAP_PERIOD = 1800;   // 30 minutes
    uint256 private constant COOLDOWN    = 7 days;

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
        uint256 usdcAmt = IGenesisBurner(genesis).forwardBuyback();
        if (usdcAmt == 0) return;

        // Consume the cooldown only when actually buying, and lock it before the swap
        // (the unguarded external call). forwardBuyback cannot reenter: Genesis holds a
        // transient reentrancy lock across it, so an empty pull costs no cooldown slot.
        lastBuyback = block.timestamp;

        IUniswapV3Pool pool_ = IUniswapV3Pool(IGenesisBurner(genesis).pool());

        // 30-min TWAP; reverts TwapNotReady if the pool history is insufficient.
        int24   tickAvg      = _twapTick(pool_);
        uint160 sqrtPriceX96 = TickMath.getSqrtRatioAtTick(tickAvg);
        uint256 quoteOut     = _quote(pool_, sqrtPriceX96, usdcAmt);
        uint256 minOut       = quoteOut * 98 / 100;

        IERC20(usdc).forceApprove(address(swapRouter), usdcAmt);

        swapRouter.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn:           usdc,
                tokenOut:          address(mad),
                fee:               pool_.fee(),
                recipient:         address(this),
                amountIn:          usdcAmt,
                amountOutMinimum:  minOut,
                sqrtPriceLimitX96: 0,
                deadline:          block.timestamp
            })
        );

        // Burn all MAD held — sweeps any residual dust from prior rounds too.
        uint256 totalBurn = mad.balanceOf(address(this));
        mad.burn(totalBurn);

        emit Buyback(usdcAmt, totalBurn);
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
            // tickCumulatives[1] = cumulative at "now", [0] = at 1800 s ago
            return int24(
                (tickCumulatives[1] - tickCumulatives[0]) /
                int56(int32(TWAP_PERIOD))
            );
        } catch {
            revert TwapNotReady();
        }
    }

    /// @dev Quotes amountIn of USDC → MAD using the TWAP sqrt price.
    ///      Direction depends on which token is token0 in the pool.
    function _quote(
        IUniswapV3Pool pool_,
        uint160 sqrtPriceX96,
        uint256 amountIn
    ) internal view returns (uint256) {
        uint256 s   = uint256(sqrtPriceX96);
        uint256 Q96 = 1 << 96;

        if (usdc == pool_.token0()) {
            // USDC = token0, MAD = token1
            // price (token1/token0) = s^2 / Q96^2
            // amountOut = amountIn * s^2 / Q96^2 (two-step to avoid phantom overflow)
            return FullMath.mulDiv(FullMath.mulDiv(amountIn, s, Q96), s, Q96);
        } else {
            // USDC = token1, MAD = token0
            // price (token0/token1) = Q96^2 / s^2
            // amountOut = amountIn * Q96^2 / s^2
            return FullMath.mulDiv(FullMath.mulDiv(amountIn, Q96, s), Q96, s);
        }
    }
}
