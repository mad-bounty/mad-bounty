// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title FeeRouter (MAD Bounty v2 treasury) — fee split + pre-launch MAD allocation ledger. NOT DEPLOYED.
/// @notice Design: docs/TOKENOMICS.md (canonical) + docs/V2-SPEC.md. Numbers: docs/proposals/token-sim/sim_v3.py.
///
/// rev 3 (Stephen 12-03): the fee credit is REMOVED. Pre-launch, no USDC goes back to the funder. Each funder
/// accrues a MAD allocation = (fee it paid and did not get back) / P0, and that USDC accrues to the LP reserve,
/// which Genesis pairs with treasury MAD into the locked pool. Launch needs the locked gate AND reserve >= target.
///
/// Settlement (v2 core `_accept`, Paid by verdict/timeout/reverse):
///   vault -> router : fee ;  feePaid[id] = fee
///   try router.onFee(id, funder, fee, reward, subPayee, referrer) {} catch {}   // sync() sweeps if it fails
/// Invariant (tested): usdc.balanceOf(this) == opsOwed + Σ subsidyOwed + Σ referralOwed + reserve
contract FeeRouter {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ parameters (immutable by design)
    uint256 public constant BPS = 10_000;
    uint256 public constant SUB_BPS = 3_000;            // Panel-verdict subsidy share of fee (third party, never funder)
    uint256 public constant SUB_CAP = 1_500_000;        // $1.50 cap per verdict
    uint256 public constant REF_BPS = 1_000;            // integrator (referrer) share of fee
    uint256 public constant OPS_BPS = 3_000;            // team cash line, POST-launch only
    uint256 public constant P0 = 2_000;                 // genesis price: 0.002 USDC (6dp) per MAD -> FDV $200k
    uint256 public constant ALLOC_CAP = 10_000_000e18;  // early-user bucket: 10M MAD (= $20k of basis at P0)
    uint256 public constant LP_TARGET = 10_000e6;       // reserve needed before Genesis may run
    // A self-dealer playing funder + Panel + referrer gets back sub + ref in USDC + basis/P0 MAD == exactly the fee
    // at P0 (sim T5). Profit only if the market trades above P0 later: the growth reward, not a discount.

    IERC20 public immutable usdc;
    address public immutable deployer;
    address public immutable ops;
    address public core;      // set once
    address public sink;      // set once: Genesis; receives reserve at launch, then pulls buybacks
    bool public launched;

    // ------------------------------------------------------------------ state
    mapping(address => bool) public isTeam;            // earns no allocation, never counts toward the gate
    uint256 public gmvPaid;
    uint256 public opsOwed;
    uint256 public reserve;                            // pre-launch: LP seed; post-launch: buyback bucket
    mapping(address => uint256) public subsidyOwed;
    mapping(address => uint256) public referralOwed;
    uint256 public payablesTotal;

    mapping(address => uint256) public allocationOf;   // MAD (18dp) claimable at Genesis
    uint256 public allocationTotal;
    uint256 public externalNetFees;                    // gate leg B
    mapping(address => bool) public countedFunder;
    uint256 public externalFunders;                    // gate leg A (Paid bounty >= $20)

    event CoreSet(address core);
    event SinkSet(address sink);
    event FeeBooked(uint256 indexed id, address indexed funder, uint256 fee, uint256 sub, uint256 ref,
                    uint256 opsCut, uint256 toReserve, uint256 madAllocated);
    event Synced(uint256 amount);
    event Launched(uint256 reserveOut, uint256 allocationTotal);

    error NotCore();
    error NotDeployer();
    error AlreadySet();
    error NotSink();
    error BadParam();
    error BelowTarget();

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

    function setSink(address sink_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (sink != address(0) || sink_.code.length == 0) revert AlreadySet();
        sink = sink_;
        emit SinkSet(sink_);
    }

    /// @notice Reserve leg of the launch condition. The locked gate (§11) is checked by Genesis.
    function reserveReady() public view returns (bool) { return reserve >= LP_TARGET; }

    // ------------------------------------------------------------------ core hook
    /// @param fee       USDC the core just transferred here (== feePaid[id])
    /// @param subPayee  Panel verifier, non-zero only if resolvedBy == verdict, registered Panel, != funder
    /// @param referrer  integrator from Params, or address(0)
    function onFee(uint256 id, address funder, uint256 fee, uint256 reward, address subPayee, address referrer)
        external
        onlyCore
    {
        gmvPaid += reward;
        uint256 sub;
        if (subPayee != address(0) && subPayee != funder) {
            sub = fee * SUB_BPS / BPS;
            if (sub > SUB_CAP) sub = SUB_CAP;
            subsidyOwed[subPayee] += sub;
        }
        uint256 ref;
        if (referrer != address(0)) {
            ref = fee * REF_BPS / BPS;
            referralOwed[referrer] += ref;
        }
        payablesTotal += sub + ref;
        uint256 opsCut = launched ? fee * OPS_BPS / BPS : 0;
        opsOwed += opsCut;
        uint256 toReserve = fee - sub - ref - opsCut;
        reserve += toReserve;

        uint256 mad;
        if (!isTeam[funder]) {
            externalNetFees += fee;
            if (reward >= 20e6 && !countedFunder[funder]) { countedFunder[funder] = true; ++externalFunders; }
            if (!launched) {
                // basis = fee not returned to anyone as cash; it all sits in `reserve`, so reserve >= basis.
                mad = toReserve * 1e18 / P0;
                uint256 room = ALLOC_CAP - allocationTotal;
                if (mad > room) mad = room;
                allocationOf[funder] += mad;
                allocationTotal += mad;
            }
        }
        emit FeeBooked(id, funder, fee, sub, ref, opsCut, toReserve, mad);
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

    function sync() external {
        uint256 accounted = opsOwed + payablesTotal + reserve;
        uint256 bal = usdc.balanceOf(address(this));
        if (bal > accounted) { reserve += bal - accounted; emit Synced(bal - accounted); }
    }

    /// @notice Genesis only, once, and only when the fee reserve has reached LP_TARGET.
    function launch() external returns (uint256 out) {
        if (msg.sender != sink) revert NotSink();
        if (launched) revert AlreadySet();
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
}
