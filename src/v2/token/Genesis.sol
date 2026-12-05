// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {
    IFeeRouterToken,
    ICoreToken,
    IUniswapV3Factory,
    IUniswapV3Pool,
    IUniswapV3PositionManager,
    ISwapRouter02,
    IMADToken
} from "./interfaces/ITokenLane.sol";
import {MADToken} from "./MADToken.sol";
import {BuybackBurner} from "./BuybackBurner.sol";

/// @title Genesis
/// @notice Holds the whole MAD supply from birth and runs the one-time token launch (docs/token/GENESIS-DESIGN.md).
///         Buckets: 50M liquidity (core + ladder positions), 10M early users (allocation from the FeeRouter, unused
///         part burned at run), 20M team (36 months incl. 12-month cliff, paid to treasury), 20M ecosystem
///         (treasury-posted MAD bounties, cumulative net spend <= 20M x elapsed / 48 months).
///         No owner and no setters. The position NFTs can never leave this contract and no liquidity can be removed.
contract Genesis is ReentrancyGuardTransient {

    /// @dev Required so the canonical Uniswap v3 NonfungiblePositionManager can deliver LP NFTs to this
    ///      contract via mint(). The standard V3 POSM uses plain `_mint` (not `_safeMint`), so this callback
    ///      is never triggered in practice, but implementing it removes the assumption from the deployment
    ///      path and future-proofs against POSM variants that use `_safeMint`.
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ constants
    uint256 public constant SUPPLY = 100_000_000e18;
    uint256 public constant LP_BUCKET = 50_000_000e18;
    /// @dev Minimum MAD reserved for the ladder position. Caps the core position at LP_BUCKET - MIN_LADDER (H-2).
    uint256 public constant MIN_LADDER = 5_000_000e18;
    uint256 public constant USER_CAP = 10_000_000e18;   // == FeeRouter.ALLOC_CAP
    uint256 public constant TEAM_BUCKET = 20_000_000e18;
    uint256 public constant ECO_BUCKET = 20_000_000e18;

    /// @dev p0 = 0.002 USDC per MAD; MAD (18dp) per raw USDC unit (6dp) = 1e12 / 0.002 = 5e14.
    uint256 public constant MAD_PER_USDC_UNIT = 5e14;
    uint160 public constant SQRT_P0_MAD0 = 3543191142285914205922;                   // MAD = token0
    int24 public constant TICK_P0_MAD0 = -338474;
    uint160 public constant SQRT_P0_USDC0 = 1771595571142957102961017161607260065;   // USDC = token0
    int24 public constant TICK_P0_USDC0 = 338473;
    int24 public constant TICKS_100X = 46054;            // log_1.0001(100)
    uint16 public constant CARDINALITY = 1000;

    uint256 public constant USER_VEST = 30 days;
    uint256 public constant SWEEP_AFTER = 180 days;
    uint256 public constant TEAM_CLIFF = 365 days;
    uint256 public constant TEAM_VEST = 3 * 365 days;
    uint256 public constant ECO_VEST = 48 * 30 days;
    /// @dev IMD-3: total LP-bucket MAD the chunked realign() may sell before run(). The old
    ///      budget (45M) let a pre-placed ~p0 flat position absorb ~40M MAD at launch price,
    ///      starving the core/ladder LP. 5M caps worst-case extraction; beyond this run() is
    ///      intended to revert PoolHostile.
    uint256 public constant REALIGN_MAX   = 5_000_000e18;
    /// @dev Maximum MAD per realign() call. 1M MAD keeps each tx well under the 2^24 gas cap
    ///      even with dense tick spacing (worst measured: ~500 dust positions = ~20M gas total,
    ///      so 5 chunks of 1M + 5 preStage steps are sufficient).
    uint256 public constant REALIGN_CHUNK = 1_000_000e18;

    // ------------------------------------------------------------------ immutables
    IFeeRouterToken public immutable router;
    address public immutable treasury;
    IUniswapV3Factory public immutable uniV3Factory;
    IUniswapV3PositionManager public immutable positionManager;
    IERC20 public immutable usdc;
    MADToken private immutable _mad;
    BuybackBurner private immutable _burner;

    // ------------------------------------------------------------------ state
    bool public armed;
    bool public armedLegC;
    uint64 public armTimestamp;
    bool public executed;
    bool public preStageDone;            // cardinality reached CARDINALITY via preStage() steps
    uint256 public realignMadSpent;      // LP-bucket MAD sold via realign() calls (capped at REALIGN_MAX)
    uint256 public realignUsdc;          // USDC received via realign() calls (paired into core at run())
    bool public realignDone;             // set true once pool is confirmed within +/-1 tick of p0
    address private _realignPool;        // only pool allowed to call uniswapV3SwapCallback, during realign
    bool public swept;
    uint64 public genesisAt;
    address private _pool;
    uint256 public coreTokenId;
    uint256 public ladderTokenId;

    uint256 public userLiability;                       // unclaimed user allocation (MAD)
    mapping(address => uint256) public claimed;          // user MAD claimed so far
    uint256 public teamClaimed;
    uint256 public ecoPostedGross;                       // informational: total MAD ever posted as eco bounties
    uint256 public lpDust;                               // liquidity-bucket MAD the position manager did not take

    // ------------------------------------------------------------------ events
    event Armed(bool legC, uint256 at);
    event PreStaged(address indexed pool);
    event PoolRealigned(address indexed pool, uint256 madSpent, uint256 usdcReceived, bool done);
    event PoolSecured(address indexed pool, uint24 fee, bool token0IsMad);
    event Ran(address indexed pool, uint256 usdcIn, uint256 coreTokenId, uint256 ladderTokenId, uint256 madCore,
        uint256 madLadder, uint256 usdcToBurner, uint256 allocationBurned);
    event Claimed(address indexed user, uint256 amount);
    event Swept(uint256 burned);
    event TeamClaimed(uint256 amount);
    event EcosystemBountyPosted(uint256 indexed id, uint256 reward);
    event EcosystemBountyCancelled(uint256 indexed id);
    event FeesCollected(uint256 indexed tokenId, uint256 amount0, uint256 amount1);
    event BuybackForwarded(uint256 pulled, uint256 forwarded);

    // ------------------------------------------------------------------ errors
    error NotTreasury();
    error NotBurner();
    error AlreadyArmed();
    error NotArmed();
    error AlreadyRun();
    error NotRun();
    error GateClosed();
    error PoolHostile();
    error NotAllowed();
    error AlreadyPreStaged();
    error TooEarly();
    error AlreadySwept();
    error OverCap();
    error Insolvent();
    error BadParam();

    modifier onlyTreasury() {
        if (msg.sender != treasury) revert NotTreasury();
        _;
    }

    modifier afterRun() {
        if (!executed) revert NotRun();
        _;
    }

    /// @param router_ FeeRouter whose `sink` is this contract's (CREATE2-predicted) address.
    /// @param treasury_ Team treasury: arms, posts ecosystem bounties, receives team MAD and LP fees.
    /// @param uniV3Factory_ Uniswap V3 factory.
    /// @param positionManager_ Uniswap V3 NonfungiblePositionManager.
    /// @param swapRouter_ SwapRouter02, handed to the BuybackBurner.
    constructor(IFeeRouterToken router_, address treasury_, address uniV3Factory_, address positionManager_,
        address swapRouter_)
    {
        if (address(router_) == address(0) || treasury_ == address(0) || uniV3Factory_ == address(0)
            || positionManager_ == address(0) || swapRouter_ == address(0)) revert BadParam();
        router = router_;
        treasury = treasury_;
        uniV3Factory = IUniswapV3Factory(uniV3Factory_);
        positionManager = IUniswapV3PositionManager(positionManager_);
        address usdc_ = router_.usdc();
        if (usdc_ == address(0)) revert BadParam();
        usdc = IERC20(usdc_);
        MADToken m = new MADToken();                     // mints the full supply to this contract
        _mad = m;
        _burner = new BuybackBurner(address(this), IMADToken(address(m)), ISwapRouter02(swapRouter_), usdc_);
    }

    // ------------------------------------------------------------------ views

    /// @notice The MAD token (read by MADBountyCoreV2.setMad through router.sink()).
    function token() external view returns (address) { return address(_mad); }

    /// @notice The MAD/USDC pool secured by run(); zero before run() succeeds.
    function pool() external view returns (address) { return _pool; }

    /// @notice The BuybackBurner deployed by this contract.
    function burner() external view returns (address) { return address(_burner); }

    /// @notice Team MAD not yet paid to the treasury.
    function teamUnclaimed() public view returns (uint256) { return TEAM_BUCKET - teamClaimed; }

    /// @notice User MAD vested for `user` and not yet claimed.
    function claimable(address user) public view returns (uint256) {
        if (!executed || swept) return 0;
        uint256 e = block.timestamp - genesisAt;
        if (e > USER_VEST) e = USER_VEST;
        uint256 vested = router.allocationOf(user) * e / USER_VEST;
        uint256 c = claimed[user];
        return vested > c ? vested - c : 0;
    }

    /// @notice Team MAD vested so far: 0 before the 12-month cliff, then 20M x elapsed / 36 months, capped.
    function teamVested() public view returns (uint256) {
        if (!executed) return 0;
        uint256 e = block.timestamp - genesisAt;
        if (e < TEAM_CLIFF) return 0;
        if (e >= TEAM_VEST) return TEAM_BUCKET;
        return TEAM_BUCKET * e / TEAM_VEST;
    }

    /// @notice Cumulative net ecosystem spend allowed so far: 20M x elapsed / 48 months, capped.
    function ecoCap() public view returns (uint256) {
        if (!executed) return 0;
        uint256 e = block.timestamp - genesisAt;
        if (e >= ECO_VEST) return ECO_BUCKET;
        return ECO_BUCKET * e / ECO_VEST;
    }

    /// @notice MAD held here that belongs to neither users nor team (eco bucket incl. refunds and LP dust).
    function ecoAvailable() public view returns (uint256) {
        return _mad.balanceOf(address(this)) - userLiability - teamUnclaimed();
    }

    // ------------------------------------------------------------------ launch

    /// @notice Treasury only, once. Attests the off-chain gate legs; `legC` = design-partner leg met.
    function arm(bool legC) external onlyTreasury {
        if (armed) revert AlreadyArmed();
        armed = true;
        armedLegC = legC;
        armTimestamp = uint64(block.timestamp);
        emit Armed(legC, block.timestamp);
    }

    uint16 public constant CARDINALITY_STEP = 200;   // ~4.4M gas per step on Base, under the 2^24 tx cap

    /// @notice Anyone, after arm, before run. Creates the 0.3% MAD/USDC pool at p0 if it does not exist (or
    ///         initialises it) and grows its observation cardinality by up to CARDINALITY_STEP per call. Call
    ///         repeatedly until `preStageDone`. Required on Base: raising cardinality 1 -> 1000 in one tx costs
    ///         ~22M gas, above the 2^24 per-tx cap (EIP-7825). With preStageDone, run() costs ~1.2M gas.
    function preStage() external nonReentrant {
        if (!armed) revert NotArmed();
        if (executed) revert AlreadyRun();
        if (preStageDone) revert AlreadyPreStaged();
        address m = address(_mad);
        address u = address(usdc);
        uint160 sqrtP0 = m < u ? SQRT_P0_MAD0 : SQRT_P0_USDC0;
        address a = uniV3Factory.getPool(m, u, 3000);
        if (a == address(0)) {
            a = uniV3Factory.createPool(m, u, 3000);
            IUniswapV3Pool(a).initialize(sqrtP0);
        } else {
            (uint160 sp,,,,,,) = IUniswapV3Pool(a).slot0();
            if (sp == 0) IUniswapV3Pool(a).initialize(sqrtP0);
            // A hostile price is left for run() to realign; cardinality growth does not depend on price.
        }
        (,,,, uint16 next,,) = IUniswapV3Pool(a).slot0();
        uint256 target = uint256(next) + CARDINALITY_STEP;
        if (target >= CARDINALITY) target = CARDINALITY;
        if (target > next) IUniswapV3Pool(a).increaseObservationCardinalityNext(uint16(target));
        if (target >= CARDINALITY) preStageDone = true;
        emit PreStaged(a);
    }

    /// @notice Anyone, after arm, before run, repeatable. Moves a front-run 0.3% pool back toward p0 in
    ///         bounded chunks so no single tx crosses too many initialised ticks (IMD-2: ~500 dust
    ///         USDC-only positions made the old in-run() realignment swap exceed the 2^24 per-tx gas cap,
    ///         permanently blocking the launch for $0.26). Each call sells at most REALIGN_CHUNK MAD with
    ///         the price limit at the caller-chosen `limit`, which must move the price strictly toward p0
    ///         and stay within the p0+/-1% band. Cumulative MAD sold is capped at REALIGN_MAX (IMD-3);
    ///         proceeds (realignUsdc) are paired into the core LP at run(), not sent to the burner.
    ///         Pre-launch only Genesis holds MAD, so any liquidity crossed is USDC-only: Genesis sells
    ///         at >= p0 (gaining USDC) or crosses empty ticks for free.
    function realign(uint160 limit) external nonReentrant {
        if (!armed) revert NotArmed();
        if (executed) revert AlreadyRun();
        address m = address(_mad);
        address u = address(usdc);
        bool madIs0 = m < u;
        uint160 sqrtP0 = madIs0 ? SQRT_P0_MAD0 : SQRT_P0_USDC0;
        int24 t0 = madIs0 ? TICK_P0_MAD0 : TICK_P0_USDC0;
        address a = uniV3Factory.getPool(m, u, 3000);
        if (a == address(0)) revert BadParam();          // no pool: preStage() creates it at p0
        (uint160 sp, int24 t,,,,,) = IUniswapV3Pool(a).slot0();
        if (sp == 0) revert BadParam();                    // uninitialised: preStage() initialises at p0
        if (t <= t0 + 1 && t >= t0 - 1) {
            realignDone = true;
            emit PoolRealigned(a, 0, 0, true);
            return;
        }
        if (realignDone) {
            // pool re-poisoned after realign — accept and re-realign
            realignDone = false;
        }
        bool zeroForOne = t > t0;                          // higher tick: token0 price must fall
        // Limit must move the price strictly toward p0.
        if (zeroForOne) {
            if (limit >= sp) revert BadParam();            // must be below current price
        } else {
            if (limit <= sp) revert BadParam();            // must be above current price
        }
        // Cross only ticks between spot and the limit; the caller picks how far per chunk.
        uint256 chunk = REALIGN_MAX - realignMadSpent;
        if (chunk > REALIGN_CHUNK) chunk = REALIGN_CHUNK;
        if (chunk == 0) revert PoolHostile();              // IMD-3 cap exhausted while still off p0
        uint256 usdcBefore = usdc.balanceOf(address(this));
        uint256 madBefore = IERC20(m).balanceOf(address(this));
        _realignPool = a;
        IUniswapV3Pool(a).swap(address(this), zeroForOne, int256(chunk), limit, "");
        _realignPool = address(0);
        uint256 madAfter = IERC20(m).balanceOf(address(this));
        uint256 usdcAfter = usdc.balanceOf(address(this));
        // A zero-liquidity pool costs no MAD (price moves through empty ticks for free).
        uint256 madDelta = madBefore > madAfter ? madBefore - madAfter : 0;
        realignMadSpent += madDelta;
        if (usdcAfter > usdcBefore) realignUsdc += usdcAfter - usdcBefore;
        uint256 usdcDelta = usdcAfter > usdcBefore ? usdcAfter - usdcBefore : 0;
        (, int24 tAfter,,,,,) = IUniswapV3Pool(a).slot0();
        if (tAfter <= t0 + 1 && tAfter >= t0 - 1) {
            realignDone = true;
            emit PoolRealigned(a, madDelta, usdcDelta, true);
            return;
        }
        if (realignMadSpent >= REALIGN_MAX) revert PoolHostile();
        emit PoolRealigned(a, madDelta, usdcDelta, false);
    }

    /// @notice Anyone, after arm, once on success. Requires gate leg A (>= 3 external funders), B (>= $1000 external
    ///         net fees) or C (armed). Pulls the router reserve, secures a MAD/USDC pool at p0, mints the core and
    ///         ladder positions, sends leftover USDC to the burner and burns the unallocated user bucket.
    ///         A revert leaves no state changed, so run() can be retried (e.g. after a pool front-run).
    function run() external nonReentrant {
        if (!armed) revert NotArmed();
        if (executed) revert AlreadyRun();
        if (router.externalFunders() < 3 && router.externalNetFees() < 1000e6 && !armedLegC) revert GateClosed();

        uint256 usdcIn = router.launch();
        (IUniswapV3Pool p, bool madIs0) = _securePool();
        _pool = address(p);
        if (!preStageDone) p.increaseObservationCardinalityNext(CARDINALITY);

        (, int24 cur,,,,,) = p.slot0();
        int24 s = p.tickSpacing();
        int24 t0 = madIs0 ? TICK_P0_MAD0 : TICK_P0_USDC0;

        // Core: whole reserve + reserve/p0 MAD over [p0/100, 100 p0], bounds snapped outward.
        // IMD-3: realign proceeds are paired into the core LP, not passed to the burner.
        uint256 usdcForCore = usdcIn + realignUsdc;
        uint256 madCoreDesired = usdcForCore * MAD_PER_USDC_UNIT;
        // H-2 fix: cap the core position so the ladder always gets at least MIN_LADDER MAD.
        // Excess USDC (if reserve > $100k) is routed to the burner by the leftover-USDC path below.
        uint256 lpLeft = LP_BUCKET - realignMadSpent;   // MAD sold while realigning came out of the LP bucket
        if (madCoreDesired + MIN_LADDER > lpLeft) madCoreDesired = lpLeft > MIN_LADDER ? lpLeft - MIN_LADDER : 0;
        uint256 madCore;
        (coreTokenId, madCore) = _mint(p, madIs0, _floor(t0 - TICKS_100X, s), _ceil(t0 + TICKS_100X, s),
            madCoreDesired, usdcForCore);

        // Ladder: rest of the 50M, MAD only. The range sits strictly on MAD's side of the current tick and ends at
        // 100 p0 (snapped inward). MAD = token0 -> range above the tick; USDC = token0 -> below it.
        uint256 madLadder = lpLeft - madCore;
        if (madLadder != 0) {
            (int24 lo, int24 hi) = madIs0
                ? (_floor(cur, s) + s, _floor(t0 + TICKS_100X, s))
                : (_ceil(t0 - TICKS_100X, s), _floor(cur, s));
            (ladderTokenId, madLadder) = _mint(p, madIs0, lo, hi, madLadder, 0);
        }

        lpDust = lpLeft - madCore - madLadder;

        uint256 usdcLeft = usdc.balanceOf(address(this));
        if (usdcLeft != 0) usdc.safeTransfer(address(_burner), usdcLeft);

        uint256 alloc = router.allocationTotal();
        if (alloc > USER_CAP) revert BadParam();
        userLiability = alloc;
        uint256 unused = USER_CAP - alloc;
        if (unused != 0) _mad.burn(unused);

        executed = true;
        genesisAt = uint64(block.timestamp);
        emit Ran(address(p), usdcIn, coreTokenId, ladderTokenId, madCore, madLadder, usdcLeft, unused);
    }

    /// @dev IMD-2: realignment is now done via the permissionless realign() step before run().
    ///      _securePool() only verifies the pool exists, is initialised, and is within 1 tick of p0.
    ///      If realign() was not called on a hostile pool, run() reverts PoolHostile.
    function _securePool() internal returns (IUniswapV3Pool p, bool madIs0) {
        address m = address(_mad);
        address u = address(usdc);
        madIs0 = m < u;
        uint160 sqrtP0 = madIs0 ? SQRT_P0_MAD0 : SQRT_P0_USDC0;
        int24 t0 = madIs0 ? TICK_P0_MAD0 : TICK_P0_USDC0;

        address a = uniV3Factory.getPool(m, u, 3000);
        if (a == address(0)) {
            a = uniV3Factory.createPool(m, u, 3000);
            IUniswapV3Pool(a).initialize(sqrtP0);
        } else {
            (uint160 sp, int24 t,,,,,) = IUniswapV3Pool(a).slot0();
            if (sp == 0) {
                IUniswapV3Pool(a).initialize(sqrtP0);
            } else if (t > t0 + 1 || t < t0 - 1) {
                // IMD-2: a hostile pool must be realigned via realign() before run().
                // The old in-run swap crossed all initialised ticks in one tx, which
                // exceeds the 2^24 per-tx gas cap with ~500 dust positions ($0.26).
                revert PoolHostile();
            }
        }
        emit PoolSecured(a, 3000, madIs0);
        return (IUniswapV3Pool(a), madIs0);
    }
    /// @dev Uniswap V3 swap callback for the realign() swap only.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
        if (msg.sender != _realignPool || _realignPool == address(0)) revert NotAllowed();
        IUniswapV3Pool p = IUniswapV3Pool(msg.sender);
        if (amount0Delta > 0) IERC20(p.token0()).safeTransfer(msg.sender, uint256(amount0Delta));
        if (amount1Delta > 0) IERC20(p.token1()).safeTransfer(msg.sender, uint256(amount1Delta));
    }

    function _mint(IUniswapV3Pool p, bool madIs0, int24 lo, int24 hi, uint256 madAmt, uint256 usdcAmt)
        internal
        returns (uint256 id, uint256 madUsed)
    {
        address pm = address(positionManager);
        IERC20(address(_mad)).forceApprove(pm, madAmt);
        if (usdcAmt != 0) usdc.forceApprove(pm, usdcAmt);
        uint256 a0;
        uint256 a1;
        (id,, a0, a1) = positionManager.mint(IUniswapV3PositionManager.MintParams({
            token0: madIs0 ? address(_mad) : address(usdc),
            token1: madIs0 ? address(usdc) : address(_mad),
            fee: p.fee(),
            tickLower: lo,
            tickUpper: hi,
            amount0Desired: madIs0 ? madAmt : usdcAmt,
            amount1Desired: madIs0 ? usdcAmt : madAmt,
            amount0Min: 0,           // price checked within 1 tick of p0 in this same transaction
            amount1Min: 0,
            recipient: address(this),
            deadline: block.timestamp
        }));
        madUsed = madIs0 ? a0 : a1;
        IERC20(address(_mad)).forceApprove(pm, 0);
        if (usdcAmt != 0) usdc.forceApprove(pm, 0);
    }

    /// @dev Round down / up to a multiple of `s` (toward -inf / +inf).
    function _floor(int24 t, int24 s) internal pure returns (int24) {
        int24 r = t % s;
        return (t < 0 && r != 0) ? t - r - s : t - r;
    }

    function _ceil(int24 t, int24 s) internal pure returns (int24) {
        return -_floor(-t, s);
    }

    // ------------------------------------------------------------------ users

    /// @notice Pays the caller's vested allocation: allocationOf x min(elapsed, 30d) / 30d minus what was claimed.
    /// @return amount MAD paid (0 if nothing vested since the last claim).
    function claim() external nonReentrant afterRun returns (uint256 amount) {
        if (swept) revert AlreadySwept();
        amount = claimable(msg.sender);
        if (amount == 0) return 0;
        claimed[msg.sender] += amount;
        userLiability -= amount;
        IERC20(address(_mad)).safeTransfer(msg.sender, amount);
        emit Claimed(msg.sender, amount);
    }

    /// @notice Anyone, once, from 180 days after genesis: burns the unclaimed user allocation (and nothing else).
    function sweep() external nonReentrant afterRun {
        if (block.timestamp < genesisAt + SWEEP_AFTER) revert TooEarly();
        if (swept) revert AlreadySwept();
        swept = true;
        uint256 amt = userLiability;
        userLiability = 0;
        if (amt != 0) _mad.burn(amt);
        emit Swept(amt);
    }

    // ------------------------------------------------------------------ team

    /// @notice Anyone: pays the treasury the team MAD vested and not yet claimed.
    /// @return amount MAD paid to the treasury.
    function teamClaim() external nonReentrant afterRun returns (uint256 amount) {
        amount = teamVested() - teamClaimed;
        if (amount == 0) return 0;
        teamClaimed += amount;
        IERC20(address(_mad)).safeTransfer(treasury, amount);
        emit TeamClaimed(amount);
    }

    /// @notice Treasury only: cancel an open ecosystem bounty (before any work is submitted). The refund
    ///         (reward + deposit) returns to Genesis automatically via the core's cancel path (funder = 0
    ///         means refunds go to the poster, which is Genesis). The eco budget headroom is restored
    ///         implicitly because ecoAvailable() reads the balance, which rises on the refund.
    function cancelEcosystemBounty(uint256 id) external nonReentrant onlyTreasury afterRun {
        ICoreToken(router.core()).cancel(id);
        emit EcosystemBountyCancelled(id);
    }

    // ------------------------------------------------------------------ ecosystem

    /// @notice Treasury only: posts a MAD bounty on the core with this contract as poster and funder, so refunds
    ///         come back here. Forces asset = MAD, funder = 0, referrer = 0, parentId = 0. Requires the reward to
    ///         fit in the eco bucket (never user or team MAD) and the cumulative net eco spend to stay within
    ///         20M x elapsed / 48 months. Refunds restore headroom automatically.
    /// @return id The core bounty id.
    function postEcosystemBounty(ICoreToken.Params calldata p) external nonReentrant onlyTreasury afterRun
        returns (uint256 id)
    {
        uint256 reward = p.reward;
        if (reward == 0) revert BadParam();
        uint256 avail = ecoAvailable();
        if (reward > avail) revert Insolvent();
        // Net spent after this post = (ECO_BUCKET + lpDust) - (avail - reward) must stay <= ecoCap(). LP dust sits
        // in `avail` but is excluded from the eco budget, so it can never widen the cap.
        if (ECO_BUCKET + lpDust + reward > ecoCap() + avail) revert OverCap();

        ICoreToken.Params memory q = p;
        q.asset = 1;
        q.funder = address(0);
        q.referrer = address(0);
        q.parentId = 0;

        address core = router.core();
        IERC20 m = IERC20(address(_mad));
        uint256 before = m.balanceOf(address(this));
        m.forceApprove(core, reward);
        id = ICoreToken(core).post(q);
        m.forceApprove(core, 0);
        if (before - m.balanceOf(address(this)) != reward) revert BadParam();
        ecoPostedGross += reward;
        emit EcosystemBountyPosted(id, reward);
    }

    // ------------------------------------------------------------------ LP fees / buyback

    /// @notice Anyone: collects both positions' trading fees to the treasury. Liquidity is never touched.
    function collectFees() external nonReentrant afterRun {
        _collect(coreTokenId);
        if (ladderTokenId != 0) _collect(ladderTokenId);
    }

    function _collect(uint256 id) internal {
        (uint256 a0, uint256 a1) = positionManager.collect(IUniswapV3PositionManager.CollectParams({
            tokenId: id, recipient: treasury, amount0Max: type(uint128).max, amount1Max: type(uint128).max
        }));
        emit FeesCollected(id, a0, a1);
    }

    /// @notice Burner only: pulls the post-launch fee reserve from the router and sends all USDC held here to the
    ///         burner.
    /// @return forwarded USDC sent to the burner.
    function forwardBuyback() external nonReentrant afterRun returns (uint256 forwarded) {
        if (msg.sender != address(_burner)) revert NotBurner();
        uint256 pulled = router.pullBuyback();
        forwarded = usdc.balanceOf(address(this));
        if (forwarded != 0) usdc.safeTransfer(msg.sender, forwarded);
        emit BuybackForwarded(pulled, forwarded);
    }
}
