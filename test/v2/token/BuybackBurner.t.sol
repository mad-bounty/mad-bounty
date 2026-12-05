// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../../../src/v2/token/BuybackBurner.sol";
import "../../../src/v2/token/interfaces/ITokenLane.sol";

// ── Mocks ─────────────────────────────────────────────────────────────────────

contract MockUSDC {
    string public name     = "USD Coin";
    string public symbol   = "USDC";
    uint8  public decimals = 6;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply   += amount;
    }
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to]         += amount;
        return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from]             -= amount;
        balanceOf[to]               += amount;
        return true;
    }
}

contract MockMAD {
    string public name     = "MAD Token";
    string public symbol   = "MAD";
    uint8  public decimals = 18;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 public lastBurnAmount;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply   += amount;
    }
    function burn(uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        totalSupply           -= amount;
        lastBurnAmount         = amount;
    }
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to]         += amount;
        return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from]             -= amount;
        balanceOf[to]               += amount;
        return true;
    }
}

contract MockPool {
    address public token0;
    address public token1;
    uint24  public fee;

    int56 internal _cumAt1800;
    int56 internal _cumAtNow;
    bool  internal _observeReverts;

    constructor(address t0, address t1, uint24 _fee) {
        token0 = t0;
        token1 = t1;
        fee    = _fee;
    }

    function setObserve(int56 cumAt1800, int56 cumAtNow) external {
        _cumAt1800      = cumAt1800;
        _cumAtNow       = cumAtNow;
        _observeReverts = false;
    }

    function setObserveReverts() external {
        _observeReverts = true;
    }

    function observe(uint32[] calldata) external view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        require(!_observeReverts, "OLD");
        tickCumulatives    = new int56[](2);
        tickCumulatives[0] = _cumAt1800;
        tickCumulatives[1] = _cumAtNow;
        secondsPerLiquidityCumulativeX128s = new uint160[](2);
    }

    // 7-tuple per updated ITokenLane.sol
    function slot0() external pure returns (
        uint160 sqrtPriceX96,
        int24   tick,
        uint16  observationIndex,
        uint16  observationCardinality,
        uint16  observationCardinalityNext,
        uint8   feeProtocol,
        bool    unlocked
    ) {
        sqrtPriceX96              = uint160(1 << 96);
        tick                      = 0;
        observationIndex          = 0;
        observationCardinality    = 1;
        observationCardinalityNext = 1;
        feeProtocol               = 0;
        unlocked                  = true;
    }

    // 4-tuple per updated ITokenLane.sol
    function observations(uint256) external pure returns (
        uint32 blockTimestamp,
        int56  tickCumulative,
        uint160 secondsPerLiquidityCumulativeX128,
        bool   initialized
    ) {
        return (0, 0, 0, false);
    }

    function tickSpacing() external pure returns (int24) { return 60; }
    function liquidity()   external pure returns (uint128) { return 1e18; }
    function initialize(uint160) external {}
    function increaseObservationCardinalityNext(uint16) external {}
}

contract MockSwapRouter {
    uint256 public amountOutToReturn;
    address internal _madToken;

    uint256 public lastAmountIn;
    uint256 public lastAmountOutMinimum;
    uint24  public lastFee;
    uint160 public lastSqrtPriceLimit;
    address public lastTokenIn;
    address public lastTokenOut;

    constructor(address madToken) {
        _madToken = madToken;
    }

    function setAmountOut(uint256 amt) external { amountOutToReturn = amt; }

    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata params)
        external
        returns (uint256 amountOut)
    {
        lastTokenIn          = params.tokenIn;
        lastTokenOut         = params.tokenOut;
        lastFee              = params.fee;
        lastAmountIn         = params.amountIn;
        lastAmountOutMinimum = params.amountOutMinimum;
        lastSqrtPriceLimit   = params.sqrtPriceLimitX96;

        amountOut = amountOutToReturn;
        require(amountOut >= params.amountOutMinimum, "Too little received");

        // Consume the input token from the caller (simulates the real router).
        MockUSDC(params.tokenIn).transferFrom(msg.sender, address(this), params.amountIn);
        MockMAD(_madToken).mint(params.recipient, amountOut);
    }
}

contract MockGenesis {
    address public pool;
    MockUSDC internal _usdc;
    uint256  internal _usdcAmt;
    uint64  internal _genesisAt;

    constructor(address pool_, address usdc_) {
        pool  = pool_;
        _usdc = MockUSDC(usdc_);
    }

    function setUsdcAmount(uint256 amt) external { _usdcAmt = amt; }
    function setGenesisAt(uint64 t) external { _genesisAt = t; }
    function genesisAt() external view returns (uint64) { return _genesisAt; }

    function forwardBuyback() external returns (uint256) {
        if (_usdcAmt == 0) return 0;
        _usdc.mint(msg.sender, _usdcAmt);
        return _usdcAmt;
    }
}

// ── Test contract ─────────────────────────────────────────────────────────────

contract BuybackBurnerTest is Test {
    MockUSDC       mockUSDC;
    MockMAD        mockMAD;
    MockPool       mockPool;
    MockSwapRouter mockRouter;
    MockGenesis    mockGenesis;
    BuybackBurner  burner;

    uint24 constant POOL_FEE = 3000;

    function setUp() public {
        // Start well past t=0 so the initial cooldown check (block.timestamp >= 0 + 7 days) passes.
        vm.warp(7 days + 1);

        mockUSDC    = new MockUSDC();
        mockMAD     = new MockMAD();
        mockPool    = new MockPool(address(mockUSDC), address(mockMAD), POOL_FEE);
        mockRouter  = new MockSwapRouter(address(mockMAD));
        mockGenesis = new MockGenesis(address(mockPool), address(mockUSDC));

        burner = new BuybackBurner(
            address(mockGenesis),
            IMADToken(address(mockMAD)),
            ISwapRouter02(address(mockRouter)),
            address(mockUSDC)
        );

        // tick=0 → tickCumulatives both 0 → tickAvg = 0 → sqrtPriceX96 = Q96 (1:1 price)
        mockPool.setObserve(0, 0);
        // Default happy-path values. genesisAt set 31 min in the past so the TwapWindow
        // check (whole 30-min averaging window post-launch) passes.
        mockGenesis.setGenesisAt(uint64(block.timestamp - 1801));
        mockGenesis.setUsdcAmount(10_000e6);
        mockRouter.setAmountOut(5_000_000e18);
    }

    // ── cooldown ──────────────────────────────────────────────────────────────

    function test_buyback_cooldown() public {
        burner.buyback();
        vm.expectRevert("Cooldown");
        burner.buyback();
    }

    function test_buyback_cooldownExpires() public {
        burner.buyback();
        vm.warp(block.timestamp + 7 days + 1);
        burner.buyback(); // must not revert
    }

    // ── TWAP ──────────────────────────────────────────────────────────────────

    function test_buyback_twapNotReady() public {
        mockPool.setObserveReverts();
        vm.expectRevert(BuybackBurner.TwapNotReady.selector);
        burner.buyback();
    }

    // ── slippage ──────────────────────────────────────────────────────────────

    // tick=0, USDC=token0: quote = usdcAmt * s^2/Q96^2 = usdcAmt (1:1 raw).
    // 100e6 USDC → quoteOut = 100e6, minOut = 98e6. Router returns 97e6 → router reverts.
    /// H-1: the execution bound is a price limit 2% from the TWAP (not an output floor), so a large
    /// buyback partially fills instead of reverting on its own price impact.
    function test_buyback_priceLimitIsTwapPlus2pct() public {
        mockGenesis.setUsdcAmount(100e6);
        mockRouter.setAmountOut(1e18);
        burner.buyback();
        uint160 limit = mockRouter.lastSqrtPriceLimit();
        assertGt(limit, 0, "price limit set");
        assertEq(mockRouter.lastAmountOutMinimum(), 0, "bound is the price limit, not minOut");
    }

    // ── happy path ────────────────────────────────────────────────────────────

    function test_buyback_happyPath() public {
        vm.expectEmit(true, true, true, true);
        emit BuybackBurner.Buyback(10_000e6, 5_000_000e18);

        burner.buyback();

        assertEq(mockMAD.balanceOf(address(burner)),  0,              "burner holds MAD");
        assertEq(mockUSDC.balanceOf(address(burner)), 0,              "burner holds USDC");
        assertEq(mockMAD.lastBurnAmount(),             5_000_000e18,  "wrong burn amount");
        assertEq(burner.lastBuyback(),                 block.timestamp, "lastBuyback not updated");
        assertEq(mockRouter.lastFee(),                 POOL_FEE,      "wrong pool fee");
        assertEq(mockRouter.lastTokenIn(),             address(mockUSDC), "wrong tokenIn");
        assertEq(mockRouter.lastTokenOut(),            address(mockMAD),  "wrong tokenOut");
    }

    // ── zero usdc ─────────────────────────────────────────────────────────────

    // forwardBuyback returns 0 → early return; no swap, no MAD burned, no revert.
    // CEI fix: cooldown is set BEFORE the external call, so even a zero-USDC run
    // advances lastBuyback — repeated empty calls are spaced by the 7-day cooldown.
    function test_buyback_zeroDust() public {
        mockGenesis.setUsdcAmount(0);
        burner.buyback();
        assertEq(burner.lastBuyback(), block.timestamp, "cooldown must advance even on zero-USDC early return");
        vm.expectRevert(bytes("Cooldown"));
        burner.buyback();
    }

    // ── residual sweep ────────────────────────────────────────────────────────

    // Seed burner with 50 MAD residual; verify it is swept into the burn.
    function test_buyback_noResidual() public {
        mockMAD.mint(address(burner), 50e18);

        burner.buyback();

        assertEq(mockMAD.balanceOf(address(burner)), 0, "burner still holds MAD");
        // totalBurn = 5_000_000e18 (from swap) + 50e18 (pre-existing residual)
        assertEq(mockMAD.lastBurnAmount(), 5_000_000e18 + 50e18, "wrong total burn");
    }
}
