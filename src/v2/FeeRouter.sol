// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title FeeRouter (MAD Bounty v2 treasury) — fee split + pre-launch MAD allocation ledger. NOT DEPLOYED.
/// @notice Design: docs/TOKENOMICS.md (canonical) + docs/V2-SPEC.md. Numbers: docs/proposals/token-sim/sim_v3.py.
///
/// Pre-launch, no USDC goes back to the funder. Each non-team funder accrues a MAD allocation = (fee not paid out
/// to anyone) / P0, and that USDC accrues to the LP reserve, which Genesis pairs with treasury MAD into the locked
/// pool. Launch needs the locked gate (checked by Genesis) AND reserve >= LP_TARGET.
///
/// Never-launch exit (V2-SPEC G-1): if there is no launch by SUNSET_AT, anyone may call `sunset()`. Every
/// allocation becomes a USDC refund at P0 (exactly what backs it), the rest of the reserve goes to ops, and all
/// later fees go to ops (minus referral). Launch and sunset are mutually exclusive.
///
/// Admin surface (V2-SPEC G-2): `sink` (Genesis) is fixed at construction — pass its CREATE2 address — with no
/// setter. `core` is set once by the deployer. `ops` and the team list are immutable.
///
/// Settlement (v2 core `_accept`, Paid by verdict/timeout/reverse, USDC bounties only):
///   vault -> router : fee ;  feePaid[id] = fee
///   try router.onFee(id, funder, fee, reward, referrer) {} catch {}   // sync() sweeps if it fails
/// `onFee` books only USDC that actually arrived (unbooked balance >= fee), so a faulty core cannot mint
/// allocation without backing.
/// Invariant (tested): usdc.balanceOf(this) == opsOwed + Σ referralOwed + reserve
interface IUnbookedFees {
    function unbookedFeeTotal() external view returns (uint256);
    /// IMD-3 (12-04): USDC the core still owes the router (failed vault->router push, retryable
    /// via core.retryFee). The USDC is in the vault, NOT the router, so sync() must not count it;
    /// only the phase gate (_noPendingFees) reads it.
    function routerOwedTotal() external view returns (uint256);
}

contract FeeRouter {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ parameters (immutable by design)
    uint256 public constant BPS = 10_000;
    uint256 public constant REF_BPS = 1_000;            // integrator (referrer) share of fee
    uint256 public constant OPS_BPS = 3_000;            // team cash line, POST-launch only
    uint256 public constant P0 = 2_000;                 // genesis price: 0.002 USDC (6dp) per MAD -> FDV $200k
    uint256 public constant ALLOC_CAP = 10_000_000e18;  // early-user bucket: 10M MAD (= $20k of basis at P0)
    uint256 public constant LP_TARGET = 10_000e6;       // reserve needed before Genesis may run
    uint256 public constant SUNSET_DELAY = 730 days;    // no launch within 24 months -> refunds
    // A self-dealer playing funder + referrer gets back ref in USDC + basis/P0 MAD == the fee at P0, never more.
    // No verifier subsidy in v2 (no reviewer registry; a subsidy invites a self-dealer to name its own panel).

    IERC20 public immutable usdc;
    address public immutable deployer;
    address public immutable ops;
    address public immutable sink;                     // Genesis (CREATE2-predicted); receives reserve at launch
    uint256 public immutable SUNSET_AT;
    address public core;                               // set once
    bool public launched;
    bool public sunsetted;

    // ------------------------------------------------------------------ state
    mapping(address => bool) public isTeam;            // earns no allocation, never counts toward the gate
    uint256 public gmvPaid;
    uint256 public opsOwed;
    uint256 public reserve;                            // pre-launch: LP seed; post-launch: buyback; post-sunset: refunds
    mapping(address => uint256) public referralOwed;
    uint256 public payablesTotal;

    mapping(address => uint256) public allocationOf;   // MAD (18dp) claimable at Genesis, or refundable after sunset
    uint256 public allocationTotal;
    uint256 public externalNetFees;                    // gate leg B
    mapping(address => bool) public countedFunder;
    uint256 public externalFunders;                    // gate leg A (Paid bounty >= $20)

    event CoreSet(address core);
    event FeeBooked(uint256 indexed id, address indexed funder, uint256 fee, uint256 ref,
                    uint256 opsCut, uint256 toReserve, uint256 madAllocated);
    event Synced(uint256 amount);
    event Launched(uint256 reserveOut, uint256 allocationTotal);
    event Sunset(uint256 refundPool, uint256 toOps);
    event Refunded(address indexed who, uint256 mad, uint256 usdcOut);

    error NotCore();
    error NotDeployer();
    error AlreadySet();
    error NotSink();
    error BadParam();
    error BelowTarget();
    error Unbacked();
    error TooEarly();
    error Closed();
    error NothingToRefund();
    error PendingFees();

    modifier onlyCore() { if (msg.sender != core) revert NotCore(); _; }

    constructor(IERC20 usdc_, address ops_, address[] memory team, address sink_) {
        if (address(usdc_) == address(0) || ops_ == address(0) || sink_ == address(0)) revert BadParam();
        usdc = usdc_;
        ops = ops_;
        sink = sink_;
        deployer = msg.sender;
        SUNSET_AT = block.timestamp + SUNSET_DELAY;
        for (uint256 i; i < team.length; ++i) isTeam[team[i]] = true;
    }

    function setCore(address core_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (core != address(0) || core_ == address(0)) revert AlreadySet();
        core = core_;
        emit CoreSet(core_);
    }

    /// @notice Reserve leg of the launch condition. The locked gate is checked by Genesis.
    function reserveReady() public view returns (bool) { return reserve >= LP_TARGET; }

    // ------------------------------------------------------------------ core hook
    /// @param fee       USDC the core just transferred here (== feePaid[id])
    /// @param referrer  integrator from Params, or address(0); ignored if it equals the funder
    function onFee(uint256 id, address funder, uint256 fee, uint256 reward, address referrer)
        external
        onlyCore
    {
        // Book only USDC that is actually here and unbooked.
        if (usdc.balanceOf(address(this)) < opsOwed + payablesTotal + reserve + fee) revert Unbacked();
        gmvPaid += reward;
        uint256 ref;
        if (referrer != address(0) && referrer != funder) {
            ref = fee * REF_BPS / BPS;
            referralOwed[referrer] += ref;
        }
        payablesTotal += ref;
        uint256 opsCut = sunsetted ? fee - ref : (launched ? fee * OPS_BPS / BPS : 0);
        opsOwed += opsCut;
        uint256 toReserve = fee - ref - opsCut;
        reserve += toReserve;

        uint256 mad;
        if (!isTeam[funder]) {
            externalNetFees += fee;
            if (reward >= 20e6 && !countedFunder[funder]) { countedFunder[funder] = true; ++externalFunders; }
            if (!launched && !sunsetted) {
                // basis = fee not paid out to anyone; it all sits in `reserve`, so reserve >= allocation x P0.
                mad = toReserve * 1e18 / P0;
                uint256 room = ALLOC_CAP - allocationTotal;
                if (mad > room) mad = room;
                allocationOf[funder] += mad;
                allocationTotal += mad;
            }
        }
        emit FeeBooked(id, funder, fee, ref, opsCut, toReserve, mad);
    }

    // ------------------------------------------------------------------ USDC out (pull)
    function claimOps() external { uint256 a = opsOwed; opsOwed = 0; usdc.safeTransfer(ops, a); }

    function claimReferral() external {
        uint256 a = referralOwed[msg.sender]; referralOwed[msg.sender] = 0; payablesTotal -= a;
        usdc.safeTransfer(msg.sender, a);
    }

    /// @dev Review-1 F-6: fees the core delivered but could not book (cold hook over the 200k cap) must be booked
    ///      via core.bookFee BEFORE the phase changes, so they earn the pre-launch allocation they were paid under.
    function _noPendingFees() internal view {
        if (core.code.length == 0) return;
        // IMD-3 (12-04): also count fees still owed to this router by the core (failed vault->router
        // push at settlement, sitting in core.owed[id][router] until retryFee); otherwise sunset()
        // could pass the gate and a later retryFee would book the fee post-sunset (funder loses it).
        try IUnbookedFees(core).unbookedFeeTotal() returns (uint256 pending) {
            try IUnbookedFees(core).routerOwedTotal() returns (uint256 owedRouter) {
                if (pending + owedRouter != 0) revert PendingFees();
            } catch {}
        } catch {}
    }

    /// @notice Sweeps unbooked USDC. Fees the core delivered but whose capped onFee hook failed are excluded
    ///         (core.unbookedFeeTotal) so they stay bookable via core.bookFee and their allocation is not lost.
    /// IMD-2 (12-04): no-op before setCore; a fee delivered in the deploy gap must remain bookable
    ///         and must not be swept into reserve, which would cause core.bookFee to revert Unbacked.
    function sync() external {
        if (core == address(0)) return;
        uint256 accounted = opsOwed + payablesTotal + reserve;
        if (core.code.length != 0) {
            try IUnbookedFees(core).unbookedFeeTotal() returns (uint256 pending) { accounted += pending; } catch {}
        }
        uint256 bal = usdc.balanceOf(address(this));
        if (bal > accounted) {
            uint256 extra = bal - accounted;
            if (sunsetted) opsOwed += extra; else reserve += extra;  // never inflates the refund pool
            emit Synced(extra);
        }
    }

    /// @notice Genesis only, once, before any sunset, and only when the fee reserve has reached LP_TARGET.
    function launch() external returns (uint256 out) {
        if (msg.sender != sink) revert NotSink();
        if (launched || sunsetted) revert Closed();
        _noPendingFees();
        if (!reserveReady()) revert BelowTarget();
        launched = true;
        out = reserve; reserve = 0;
        usdc.safeTransfer(sink, out);
        emit Launched(out, allocationTotal);
    }

    function pullBuyback() external returns (uint256 out) {
        if (msg.sender != sink || !launched) revert NotSink();
        out = reserve; reserve = 0;
        usdc.safeTransfer(sink, out);
    }

    // ------------------------------------------------------------------ never-launch exit
    /// @notice Anyone, once, at/after SUNSET_AT if the token never launched. Freezes allocations, keeps exactly
    ///         their USDC backing (allocation x P0) in `reserve` for refunds, sends the rest to ops.
    function sunset() external {
        if (launched || sunsetted) revert Closed();
        _noPendingFees();
        if (block.timestamp < SUNSET_AT) revert TooEarly();
        sunsetted = true;
        uint256 pool = allocationTotal * P0 / 1e18;
        uint256 toOps = reserve - pool;          // reserve >= pool (invariant_reserveBacksAllocation)
        reserve = pool;
        opsOwed += toOps;
        emit Sunset(pool, toOps);
    }

    /// @notice After sunset: burn your allocation for its USDC backing at P0.
    function claimRefund() external {
        if (!sunsetted) revert Closed();
        uint256 mad = allocationOf[msg.sender];
        if (mad == 0) revert NothingToRefund();
        allocationOf[msg.sender] = 0;
        allocationTotal -= mad;
        uint256 out = mad * P0 / 1e18;
        if (out > reserve) out = reserve;        // rounding dust only
        reserve -= out;
        usdc.safeTransfer(msg.sender, out);
        emit Refunded(msg.sender, mad, out);
    }
}
