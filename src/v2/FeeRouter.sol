// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title FeeRouter (MAD Bounty v2 treasury) — fee credit ledger + USDC fee split. SPEC IMPLEMENTATION, NOT DEPLOYED.
/// @notice Design: docs/proposals/TOKENOMICS-v3-RND.md rev 2, §5 and §15. Numbers: token-sim/sim_v3.py.
///
/// Settlement sequence the v2 core runs inside `_accept` (only on an accepted/timeout/reverse Paid):
///   1. used = router.redeem(funder, fee)        credit burns down, capped at C_CAP_BPS of this fee
///   2. core pays `used` USDC back to the funder from the bounty vault, `fee - used` to this router
///   3. router.onFee(...)                        books the net fee into buckets, earns new credit on NET
///   The core wraps 1 and 3 in try/catch so the router can never freeze a bounty. If 3 fails, the USDC is
///   unallocated and `sync()` (permissionless) sweeps it into the reserve/buyback bucket.
///
/// Credit is a DISCOUNT LEDGER, not a USDC liability: it is redeemed out of the funder's own escrow at
/// settlement, so no USDC in this contract ever backs it. Invariant (tested):
///   usdc.balanceOf(this) == opsOwed + Σ subsidyOwed + Σ referralOwed + reserve   (after sync)
contract FeeRouter {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ parameters (immutable by design)
    uint256 public constant BPS = 10_000;
    uint256 public constant R_MAX_BPS = 5_000;          // credit rate at G = 0, earned on NET fee
    uint256 public constant R_FLOOR_BPS = 2_000;        // permanent floor
    uint256 public constant G_END = 2_500_000e6;        // cumulative Paid GMV (USDC 6dp) where the floor is reached
    uint256 public constant C_CAP_BPS = 5_000;          // max share of a single fee that credit may cover
    uint256 public constant EXPIRY = 365 days;          // credit expires 365 days after the address LAST earned
    uint256 public constant SUB_BPS = 3_000;            // Panel-verdict subsidy share of net fee
    uint256 public constant SUB_CAP = 1_500_000;        // $1.50 cap per verdict
    uint256 public constant REF_BPS = 1_000;            // integrator (referrer) share of net fee
    uint256 public constant OPS_BPS = 3_000;            // team cash line
    uint256 public constant RETRO_BASIS_CAP = 10_000e6; // $10,000 of basis = 10M MAD at p0 $0.001 (BOTH caps fixed)
    // Invariant I-1 (sim T1): R_MAX + SUB + REF <= 9_000 — a one-contract self-dealer always loses >= 10% of net fee.

    IERC20 public immutable usdc;
    address public immutable deployer;
    address public immutable ops;
    address public core;      // set once
    address public sink;      // set once: the token Genesis contract; receives reserve at launch
    bool public launched;

    // ------------------------------------------------------------------ state
    struct Credit { uint128 amount; uint64 lastEarned; }
    mapping(address => Credit) internal _credit;
    mapping(address => bool) public isTeam;            // excluded from retro basis (disclosure, not security)

    uint256 public gmvPaid;                            // Σ reward of Paid bounties
    uint256 public creditIssued;
    uint256 public creditRedeemed;
    uint256 public creditExpired;                      // breakage, recognised lazily

    uint256 public opsOwed;
    uint256 public reserve;                            // pre-launch: LP seed reserve; post-launch: buyback bucket
    mapping(address => uint256) public subsidyOwed;
    mapping(address => uint256) public referralOwed;
    uint256 public payablesTotal;                      // Σ subsidyOwed + Σ referralOwed (for the invariant)

    mapping(address => uint256) public retroBasis;     // USDC the funder paid and did NOT get back, pre-launch
    uint256 public retroBasisTotal;
    uint256 public externalNetFees;                    // Σ net fee from non-team funders: locked gate leg B, on-chain
    mapping(address => bool) public countedFunder;
    uint256 public externalFunders;                    // distinct non-team funders with a Paid bounty >= $20: gate leg A

    event CoreSet(address core);
    event SinkSet(address sink);
    event Redeemed(address indexed funder, uint256 fee, uint256 used);
    event FeeBooked(uint256 indexed id, address indexed funder, uint256 net, uint256 creditEarned,
                    uint256 sub, uint256 ref, uint256 opsCut, uint256 toReserve, uint256 basis);
    event CreditExpired(address indexed who, uint256 amount);
    event Synced(uint256 amount);
    event Launched(uint256 reserveOut, uint256 retroBasisTotal);

    error NotCore();
    error NotDeployer();
    error AlreadySet();
    error NotSink();
    error BadParam();

    modifier onlyCore() { if (msg.sender != core) revert NotCore(); _; }

    constructor(IERC20 usdc_, address ops_, address[] memory team) {
        if (address(usdc_) == address(0) || ops_ == address(0)) revert BadParam();
        usdc = usdc_;
        ops = ops_;
        deployer = msg.sender;
        for (uint256 i; i < team.length; ++i) isTeam[team[i]] = true;
    }

    function setCore(address core_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (core != address(0) || core_ == address(0)) revert AlreadySet();
        core = core_;
        emit CoreSet(core_);
    }

    /// @notice One-time: the Genesis contract that will pair `reserve` into the locked LP. Must have code.
    function setSink(address sink_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (sink != address(0) || sink_.code.length == 0) revert AlreadySet();
        sink = sink_;
        emit SinkSet(sink_);
    }

    // ------------------------------------------------------------------ credit views
    function creditRateBps() public view returns (uint256) {
        uint256 g = gmvPaid > G_END ? G_END : gmvPaid;
        return R_MAX_BPS - (R_MAX_BPS - R_FLOOR_BPS) * g / G_END;
    }

    function creditOf(address who) public view returns (uint256) {
        Credit memory c = _credit[who];
        if (c.amount == 0 || block.timestamp > uint256(c.lastEarned) + EXPIRY) return 0;
        return c.amount;
    }

    function creditOutstanding() external view returns (uint256) {
        return creditIssued - creditRedeemed - creditExpired; // includes expired-but-not-yet-swept
    }

    /// @notice Permissionless: recognise an expired balance as breakage.
    function expire(address who) public {
        Credit storage c = _credit[who];
        if (c.amount != 0 && block.timestamp > uint256(c.lastEarned) + EXPIRY) {
            uint256 a = c.amount;
            c.amount = 0;
            creditExpired += a;
            emit CreditExpired(who, a);
        }
    }

    // ------------------------------------------------------------------ core hooks
    /// @return used credit applied to this fee (<= C_CAP_BPS of fee). The core refunds it to the funder.
    function redeem(address funder, uint256 fee) external onlyCore returns (uint256 used) {
        expire(funder);
        uint256 bal = _credit[funder].amount;
        uint256 cap = fee * C_CAP_BPS / BPS;
        used = bal < cap ? bal : cap;
        if (used != 0) {
            _credit[funder].amount = uint128(bal - used);
            creditRedeemed += used;
        }
        emit Redeemed(funder, fee, used);
    }

    /// @param net        USDC the core just transferred here (fee - used). Also the core's feePaid[id].
    /// @param used       credit redeemed on this bounty (returned by `redeem` in the same tx)
    /// @param reward     bounty reward, for the GMV counter
    /// @param subPayee   Panel verifier to subsidise, or address(0). Core passes non-zero only when
    ///                   resolvedBy == verdict AND verifier is a registered Panel AND verifier != funder.
    /// @param referrer   integrator from Params, or address(0)
    function onFee(uint256 id, address funder, uint256 net, uint256 used, uint256 reward, address subPayee, address referrer)
        external
        onlyCore
    {
        uint256 rate = creditRateBps();            // rate at G before this bounty
        gmvPaid += reward;

        uint256 earned = net * rate / BPS;         // on NET: credit never earns credit (sim T3)
        if (earned != 0) {
            expire(funder);
            Credit storage c = _credit[funder];
            c.amount += uint128(earned);
            c.lastEarned = uint64(block.timestamp);
            creditIssued += earned;
        }

        uint256 sub;
        if (subPayee != address(0)) {
            sub = net * SUB_BPS / BPS;
            if (sub > SUB_CAP) sub = SUB_CAP;
            subsidyOwed[subPayee] += sub;
        }
        uint256 ref;
        if (referrer != address(0)) {
            ref = net * REF_BPS / BPS;
            referralOwed[referrer] += ref;
        }
        payablesTotal += sub + ref;
        uint256 opsCut = launched ? net * OPS_BPS / BPS : 0;   // pre-launch every unpaid cent seeds the LP reserve
        opsOwed += opsCut;
        uint256 toReserve = net - sub - ref - opsCut;  // >= 30% of net; unused sub/ref shares land here
        reserve += toReserve;

        // Retro basis: fee the funder paid and did not get back. Credit is subtracted when EARNED; redeeming it
        // later lowers `net` a second time, so add `used` back (otherwise redeemed credit is double counted).
        // Σ basis = Σ net + Σ used - Σ earned - Σ sub - Σ ref  <=  reserve (pre-launch), since Σ used <= Σ earned.
        uint256 basis;
        if (!isTeam[funder]) {
            externalNetFees += net;
            if (reward >= 20e6 && !countedFunder[funder]) { countedFunder[funder] = true; ++externalFunders; }
        }
        if (!launched && !isTeam[funder]) {
            uint256 back = earned + sub + ref;
            basis = net + used > back ? net + used - back : 0;
            uint256 room = RETRO_BASIS_CAP - retroBasisTotal;
            if (basis > room) basis = room;
            retroBasis[funder] += basis;
            retroBasisTotal += basis;
        }
        emit FeeBooked(id, funder, net, earned, sub, ref, opsCut, toReserve, basis);
    }

    // ------------------------------------------------------------------ USDC out (pull)
    function claimOps() external { uint256 a = opsOwed; opsOwed = 0; usdc.safeTransfer(ops, a); }

    function claimSubsidy() external {
        uint256 a = subsidyOwed[msg.sender]; subsidyOwed[msg.sender] = 0; payablesTotal -= a;
        usdc.safeTransfer(msg.sender, a);
    }

    function claimReferral() external {
        uint256 a = referralOwed[msg.sender]; referralOwed[msg.sender] = 0; payablesTotal -= a;
        usdc.safeTransfer(msg.sender, a);
    }

    /// @notice Sweep USDC that arrived without a booking (failed onFee, direct transfer) into `reserve`.
    function sync() external {
        uint256 accounted = opsOwed + payablesTotal + reserve;
        uint256 bal = usdc.balanceOf(address(this));
        if (bal > accounted) { reserve += bal - accounted; emit Synced(bal - accounted); }
    }

    /// @notice Genesis: freeze retro basis and hand the reserve to the sink (it pairs it into the locked LP).
    function launch() external returns (uint256 out) {
        if (msg.sender != sink) revert NotSink();
        if (launched) revert AlreadySet();
        launched = true;
        out = reserve; reserve = 0;
        usdc.safeTransfer(sink, out);
        emit Launched(out, retroBasisTotal);
    }

    /// @notice Post-launch: the sink's buyback module pulls the bucket (market-buy + burn, slippage-bounded there).
    function pullBuyback() external returns (uint256 out) {
        if (msg.sender != sink || !launched) revert NotSink();
        out = reserve; reserve = 0;
        usdc.safeTransfer(sink, out);
    }
}
