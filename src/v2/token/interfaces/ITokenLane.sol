// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Frozen interface set for the MAD token lane (docs/token/GENESIS-DESIGN.md).
/// Lanes import from here only; changes need orchestrator sign-off.

interface IFeeRouterToken {
    function launch() external returns (uint256 out);
    function pullBuyback() external returns (uint256 out);
    function allocationOf(address) external view returns (uint256);
    function allocationTotal() external view returns (uint256);
    function externalFunders() external view returns (uint256);
    function externalNetFees() external view returns (uint256);
    function core() external view returns (address);
    function sink() external view returns (address);
    function usdc() external view returns (address);
    function launched() external view returns (bool);
}

interface ICoreToken {
    /// @dev MUST mirror MADBountyCoreV2.Params field-for-field (ABI-identical). Asset: 0 = USDC, 1 = MAD.
    struct Params {
        address verifier;
        address claimAuthorizer;
        uint96 reward;
        uint96 deposit;
        uint32 workWindow;
        uint32 reviewWindow;
        uint64 openUntil;
        bytes32 specHash;
        bytes encKey;
        bytes verifierInit;
        uint8 asset;
        address funder;
        address referrer;
        uint256 parentId;
    }
    function post(Params calldata p) external returns (uint256 id);
    function cancel(uint256 id) external;
}

interface IUniswapV3Factory {
    function getPool(address a, address b, uint24 fee) external view returns (address pool);
    function createPool(address a, address b, uint24 fee) external returns (address pool);
}

interface IUniswapV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function fee() external view returns (uint24);
    function tickSpacing() external view returns (int24);
    function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex,
        uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data) external returns (int256 amount0, int256 amount1);
    function liquidity() external view returns (uint128);
    function initialize(uint160 sqrtPriceX96) external;
    function increaseObservationCardinalityNext(uint16 observationCardinalityNext) external;
    function observe(uint32[] calldata secondsAgos) external view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function observations(uint256 index) external view returns (uint32 blockTimestamp, int56 tickCumulative,
        uint160 secondsPerLiquidityCumulativeX128, bool initialized);
}

interface IUniswapV3PositionManager {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }
    function mint(MintParams calldata params) external payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }
    function collect(CollectParams calldata params) external payable returns (uint256 amount0, uint256 amount1);
    function positions(uint256 tokenId) external view returns (uint96 nonce, address operator, address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity, uint256 feeGrowthInside0LastX128, uint256 feeGrowthInside1LastX128, uint128 tokensOwed0, uint128 tokensOwed1);
}

/// @dev Base SwapRouter02 (0x2626…e481) uses the V2 exactInputSingle ABI (7 fields, selector 0x04e45aaf).
/// The V1 form (8 fields with `deadline`, selector 0x414bf389) does NOT exist on Base SwapRouter02.
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IMADToken {
    function totalSupply() external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
    function burn(uint256) external;
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}
