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
        p.increaseObservationCardinalityNext(CARDINALITY);

        (, int24 cur,,,,,) = p.slot0();
        int24 s = p.tickSpacing();
        int24 t0 = madIs0 ? TICK_P0_MAD0 : TICK_P0_USDC0;

        // Core: whole reserve + reserve/p0 MAD over [p0/100, 100 p0], bounds snapped outward.
        uint256 madCoreDesired = usdcIn * MAD_PER_USDC_UNIT;
        if (madCoreDesired > LP_BUCKET) madCoreDesired = LP_BUCKET;
        uint256 madCore;
        (coreTokenId, madCore) = _mint(p, madIs0, _floor(t0 - TICKS_100X, s), _ceil(t0 + TICKS_100X, s),
            madCoreDesired, usdcIn);

        // Ladder: rest of the 50M, MAD only. The range sits strictly on MAD's side of the current tick and ends at
        // 100 p0 (snapped inward). MAD = token0 -> range above the tick; USDC = token0 -> below it.
        uint256 madLadder = LP_BUCKET - madCore;
        if (madLadder != 0) {
            (int24 lo, int24 hi) = madIs0
                ? (_floor(cur, s) + s, _floor(t0 + TICKS_100X, s))
                : (_ceil(t0 - TICKS_100X, s), _floor(cur, s));
            (ladderTokenId, madLadder) = _mint(p, madIs0, lo, hi, madLadder, 0);
        }

        lpDust = LP_BUCKET - madCore - madLadder;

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

    /// @dev Tier scan [0.3%, 0.05%, 1%]. A tier is usable if its pool is absent (create + init at p0), uninitialised
    ///      (init at p0) or already within 1 tick of p0. Otherwise it is skipped; all hostile -> PoolHostile.
    function _securePool() internal returns (IUniswapV3Pool, bool madIs0) {
        address m = address(_mad);
        address u = address(usdc);
        madIs0 = m < u;
        uint160 sqrtP0 = madIs0 ? SQRT_P0_MAD0 : SQRT_P0_USDC0;
        int24 t0 = madIs0 ? TICK_P0_MAD0 : TICK_P0_USDC0;
        uint24[3] memory tiers = [uint24(3000), uint24(500), uint24(10000)];
        for (uint256 i; i < 3; ++i) {
            address a = uniV3Factory.getPool(m, u, tiers[i]);
            if (a == address(0)) {
                a = uniV3Factory.createPool(m, u, tiers[i]);
                IUniswapV3Pool(a).initialize(sqrtP0);
            } else {
                (uint160 sp, int24 t,,,,,) = IUniswapV3Pool(a).slot0();
                if (sp == 0) {
                    IUniswapV3Pool(a).initialize(sqrtP0);
                } else if (t > t0 + 1 || t < t0 - 1) {
                    continue;
                }
            }
            emit PoolSecured(a, tiers[i], madIs0);
            return (IUniswapV3Pool(a), madIs0);
        }
        revert PoolHostile();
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
