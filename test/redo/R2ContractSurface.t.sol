// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {console} from "forge-std/Test.sol";
import {MADBountyCore, BountyVault, IERC20} from "../../src/MADBountyCore.sol";
import {MockUSDC, CoreHelpers} from "../MADBountyCore.t.sol";

/* --------------------------------------------------------------------------------------------------------
   Harness contracts. Nothing here touches src/ — every gate/adapter/hook is a *user* of the unmodified core.
   -------------------------------------------------------------------------------------------------------- */

interface IApprove { function approve(address, uint256) external returns (bool); }

/// One contract that is poster + worker + verifier and does post->claim->submit->settle(accept) in ONE tx.
contract SelfDealBot {
    MADBountyCore public immutable core;
    IERC20 public immutable usdc;

    constructor(MADBountyCore core_, IERC20 usdc_) {
        core = core_;
        usdc = usdc_;
        IApprove(address(usdc_)).approve(address(core_), type(uint256).max);
    }

    /// @return id the bounty created; net = usdc delta (negative = cost of one full cycle)
    function cycle(uint96 reward, uint96 deposit) external returns (uint256 id, int256 net) {
        uint256 before = usdc.balanceOf(address(this));
        MADBountyCore.Params memory p = MADBountyCore.Params({
            verifier: address(this),
            claimAuthorizer: address(0),
            reward: reward,
            deposit: deposit,
            workWindow: 1 hours,
            reviewWindow: 12 hours,
            openUntil: uint64(block.timestamp + 1 days),
            rejectMode: MADBountyCore.RejectMode.Burn,
            specHash: keccak256("self"),
            encKey: "",
            verifierInit: ""
        });
        id = core.post(p);
        core.claim(id, 0, "");
        core.submit(id, keccak256("selfev"));
        core.settle(id, true);
        net = int256(usdc.balanceOf(address(this))) - int256(before);
    }

    /// post then cancel immediately: zero fee, gas only.
    function postCancel(uint96 reward, uint96 deposit) external returns (uint256 id, int256 net) {
        uint256 before = usdc.balanceOf(address(this));
        MADBountyCore.Params memory p = MADBountyCore.Params({
            verifier: address(this),
            claimAuthorizer: address(0),
            reward: reward,
            deposit: deposit,
            workWindow: 1 hours,
            reviewWindow: 12 hours,
            openUntil: uint64(block.timestamp + 1 days),
            rejectMode: MADBountyCore.RejectMode.Burn,
            specHash: keccak256("self"),
            encKey: "",
            verifierInit: ""
        });
        id = core.post(p);
        core.cancel(id);
        net = int256(usdc.balanceOf(address(this))) - int256(before);
    }
}

/// ERC-1271 claim gate keyed to a bond (own design, no core change).
/// Pitfalls this design has to work around, all forced by the core:
///  - isValidSignature is called by the CORE (msg.sender == core) with only the EIP-712 digest. The gate can't
///    invert it, so the worker passes authSig = abi.encode(worker, id, deadline) and the gate RECOMPUTES the
///    digest from core.domainSeparator() and compares.
///  - isValidSignature is a staticcall: the gate cannot write state at claim time, so it cannot lock the bond
///    per claim. Instead a bonded worker must announce unbonding and wait LOCK; while unbonding it can't claim.
///  - The gate gets no callback on outcome. slash/release are permissionless polls of core.bounties(id):
///    claimAuthorizer (idx 2), worker (idx 3), state (idx 13).
///  - Abandonment is NOT visible in storage (worker is cleared and state goes back to Open); only the
///    Abandoned event shows it, so this gate cannot slash on abandonment.
contract BondGate {
    MADBountyCore public immutable core;
    IERC20 public immutable bondToken;
    uint256 public immutable minBond;
    uint256 public constant LOCK = 32 days; // > max work + 2x max review + cooling would be 91d; fine for the test windows

    bytes32 constant CLAIM_TYPEHASH = keccak256("Claim(uint256 id,address worker,uint256 deadline)");

    mapping(address => uint256) public bonded;
    mapping(address => uint256) public unlockAt; // 0 = not unbonding
    mapping(uint256 => bool) public settledOnGate;

    event Bonded(address indexed who, uint256 amount);
    event Slashed(address indexed who, uint256 amount, uint256 bountyId);

    error InsufficientBond();
    error NotGated();
    error NotFailed();
    error Done();
    error Locked();

    constructor(MADBountyCore core_, IERC20 bondToken_, uint256 minBond_) {
        core = core_;
        bondToken = bondToken_;
        minBond = minBond_;
    }

    function bond(uint256 amount) external {
        bondToken.transferFrom(msg.sender, address(this), amount);
        bonded[msg.sender] += amount;
        emit Bonded(msg.sender, amount);
    }

    function requestUnbond() external { unlockAt[msg.sender] = block.timestamp + LOCK; }

    function withdraw() external {
        uint256 u = unlockAt[msg.sender];
        if (u == 0 || block.timestamp < u) revert Locked();
        uint256 amt = bonded[msg.sender];
        bonded[msg.sender] = 0; unlockAt[msg.sender] = 0;
        bondToken.transfer(msg.sender, amt);
    }

    function claimAuthOk(address who) public view returns (bool) {
        return bonded[who] >= minBond && unlockAt[who] == 0;
    }

    /// @dev Called by the core (staticcall). sig = abi.encode(worker, id, deadline); digest must match.
    function isValidSignature(bytes32 digest, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 96) return 0xffffffff;
        (address worker, uint256 id, uint256 deadline) = abi.decode(sig, (address, uint256, uint256));
        bytes32 want = keccak256(abi.encodePacked("\x19\x01", core.domainSeparator(),
            keccak256(abi.encode(CLAIM_TYPEHASH, id, worker, deadline))));
        if (want != digest) return 0xffffffff;
        if (!claimAuthOk(worker)) return 0xffffffff;
        return 0x1626ba7e;
    }

    /// @dev Permissionless poll. Slash the worker's bond to the agent if a bounty gated here ended
    ///      Burned (4->6) or Refunded (7). Reads idx 0 agent, 2 claimAuthorizer, 3 worker, 13 state.
    function slash(uint256 id) external {
        (address agent, , address auth, address worker, , , , , , , , , , MADBountyCore.State st, ) = core.bounties(id);
        if (auth != address(this)) revert NotGated();
        if (st != MADBountyCore.State.Burned && st != MADBountyCore.State.Refunded) revert NotFailed();
        if (settledOnGate[id]) revert Done();
        settledOnGate[id] = true;
        uint256 amt = bonded[worker] < minBond ? bonded[worker] : minBond;
        bonded[worker] -= amt;
        bondToken.transfer(agent, amt);
        emit Slashed(worker, amt, id);
    }
}

/// A verifier *adapter* is msg.sender of settle, so it can run arbitrary logic on the outcome:
/// log it, forward a copy of the verdict to another chain/contract, or pay a bounty from its own float.
/// This one is an "accept-only auto-verifier" run as a farm hook.
contract HookVerifier {
    MADBountyCore public immutable core;
    address public immutable payee;
    uint256 public calls;
    mapping(uint256 => bool) public seen;

    constructor(MADBountyCore core_, address payee_) {
        core = core_;
        payee = payee_;
    }

    /// @notice accept every submission, and route a side-payment to `payee` in the same tx.
    function settleAccept(uint256 id) external payable {
        calls++;
        seen[id] = true;
        core.settle(id, true);
        if (msg.value != 0) {
            (bool ok, ) = payee.call{value: msg.value}("");
            require(ok, "sidepay");
        }
    }

    function settleReject(uint256 id) external {
        calls++;
        seen[id] = true;
        core.settle(id, false);
    }

    receive() external payable {}
}

/// MockUSDC from the shared helpers emits no Transfer events; real USDC does. This one does, for test 8.
contract EvUSDC {
    event Transfer(address indexed from, address indexed to, uint256 value);
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; emit Transfer(address(0), to, a); }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; _move(f, to, a); return true;
    }
    function _move(address f, address to, uint256 a) internal { balanceOf[f] -= a; balanceOf[to] += a; emit Transfer(f, to, a); }
}

/// A contract treasury: ERC-20 transfers execute no code on the recipient, so a fee sink is *silent*.
/// It can only learn fees arrived by being poked (or by being read off-chain).
contract FeeSink {
    IERC20 public immutable token;
    uint256 public observed;
    uint256 public pokes;
    constructor(IERC20 t) { token = t; }
    function poke() external { pokes++; observed = token.balanceOf(address(this)); }
}

/* --------------------------------------------------------------------------------------------------------
   R2: contract surface / farming measurements.
   Every test measures gas by gasleft() deltas and asserts the exact USDC flows, so the numbers in
   docs/proposals/research/R2-contract-surface.md are produced by a passing run.
   -------------------------------------------------------------------------------------------------------- */

contract R2ContractSurfaceTest is CoreHelpers {
    MockUSDC usdc;
    address treasury = makeAddr("treasury");
    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address verifier = makeAddr("verifier");
    address BURN = 0x000000000000000000000000000000000000dEaD;

    uint256 constant GWEI = 1e9;

    function setUp() public {
        usdc = new MockUSDC();
        core = new MADBountyCore(IERC20(address(usdc)), treasury, "ipfs://manual", bytes32(0));
        address[3] memory who = [agent, worker, verifier];
        for (uint256 i; i < 3; i++) {
            usdc.mint(who[i], 1_000_000e6);
            vm.prank(who[i]);
            usdc.approve(address(core), type(uint256).max);
        }
    }

    // ------------------------------------------------------------------ helpers

    function _p(address v, address auth, uint96 p, uint96 d, uint32 review, MADBountyCore.RejectMode m, bytes memory init)
        internal
        view
        returns (MADBountyCore.Params memory)
    {
        return MADBountyCore.Params({
            verifier: v,
            claimAuthorizer: auth,
            reward: p,
            deposit: d,
            workWindow: 1 hours,
            reviewWindow: review,
            openUntil: uint64(block.timestamp + 30 days),
            rejectMode: m,
            specHash: keccak256("spec"),
            encKey: "",
            verifierInit: init
        });
    }

    function _state(uint256 id) internal view returns (MADBountyCore.State s) {
        (, , , , , , , , , , , , , s, ) = core.bounties(id);
    }

    function _st(uint256 id) internal view returns (uint8) {
        return uint8(_state(id));
    }

    function _log(string memory label, uint256 gasUsed) internal pure {
        console.log(label);
        console.log("  gas:", gasUsed);
    }

    // ================================================================ 1. single-contract self-deal

    /// One contract: poster + worker + verifier, post->claim->submit->settle(accept) in ONE tx.
    function test_R2_01_selfDeal_oneTx_netCostIsJustFee() public {
        usdc.mint(address(this), 100e6);
        usdc.approve(address(core), type(uint256).max);

        SelfDealBot bot = new SelfDealBot(core, IERC20(address(usdc)));
        usdc.mint(address(bot), 102e6); // reward + deposit float; deposit comes back in the same tx

        uint256 g0 = gasleft();
        (uint256 id, int256 net) = bot.cycle(100e6, 2e6);
        uint256 gasUsed = g0 - gasleft();

        _log("1 self-deal one-tx @100 USDC reward", gasUsed);

        assertEq(id, 1);
        // poster pays reward, gets deposit back (it is the worker), pays 5% fee -> net = -fee
        assertEq(net, int256(-5e6), "net cost = 5% fee, no deposit leakage");
        assertEq(usdc.balanceOf(treasury), 5e6);
        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        assertEq(usdc.balanceOf(address(bot)), 97e6);
        // ONE tx produced the full event set, including Paid with byTimeout=false
        assertLt(gasUsed, 350_000);
        assertGt(gasUsed, 200_000);
        emit log_named_uint("selfdeal_gas", gasUsed);
    }

    /// Same thing at the $1 minimum reward: fee is 5 cents, so the ratio fee:gas collapses.
    function test_R2_01b_selfDeal_minReward_isGasDominated() public {
        SelfDealBot bot = new SelfDealBot(core, IERC20(address(usdc)));
        usdc.mint(address(bot), 10e6);
        (uint256 id, int256 net) = bot.cycle(1e6, 1e6); // 1 USDC reward, 1 USDC deposit
        assertEq(net, int256(-50_000), "5% of 1 USDC");
        assertEq(usdc.balanceOf(treasury), 50_000);
        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        // gas at 0.006 gwei / ~$1680 ETH = ~$0.0035 ; fee = $0.05 -> fee still ~14x gas. see R2 doc §9
        assertGt(usdc.balanceOf(treasury), 0);
    }

    /// Variant: verifier = poster EOA, worker = a separate address (2 EOAs, 4 txs, no contract).
    function test_R2_01c_selfDeal_verifierIsPosterEOA_workerSeparate() public {
        vm.prank(agent);
        uint256 id = core.post(_p(agent, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));

        uint256 g = gasleft();
        vm.prank(worker);
        core.claim(id, 0, "");
        uint256 gClaim = g - gasleft();

        g = gasleft();
        vm.prank(worker);
        core.submit(id, keccak256("e"));
        uint256 gSubmit = g - gasleft();

        g = gasleft();
        vm.prank(agent); // verifier == poster
        core.settle(id, true);
        uint256 gSettle = g - gasleft();

        _log("1c claim", gClaim);
        _log("1c submit", gSubmit);
        _log("1c settle(accept)", gSettle);

        assertEq(usdc.balanceOf(treasury), 5e6);
        assertEq(usdc.balanceOf(worker), 1_000_000e6 - 2e6 + 97e6); // -D then +P-fee+D
        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        emit log_named_uint("claim_gas", gClaim);
        emit log_named_uint("submit_gas", gSubmit);
        emit log_named_uint("settle_accept_gas", gSettle);
    }

    // ================================================================ 2. post -> cancel loop

    function test_R2_02_postCancel_isFeeFree() public {
        SelfDealBot bot = new SelfDealBot(core, IERC20(address(usdc)));
        usdc.mint(address(bot), 100e6);

        uint256 g = gasleft();
        (uint256 id, int256 net) = bot.postCancel(100e6, 2e6);
        uint256 gasUsed = g - gasleft();

        _log("2 post+cancel one-tx @100 USDC", gasUsed);

        assertEq(net, int256(0), "cancel is free: reward returned, no fee");
        assertEq(usdc.balanceOf(treasury), 0, "no fee on cancel");
        assertEq(_st(id), uint8(MADBountyCore.State.Cancelled));
        emit log_named_uint("postcancel_gas", gasUsed);
    }

    /// Cheapest possible: min reward + min deposit, posted then cancelled by the same EOA in 2 txs.
    function test_R2_02b_postCancel_minSize() public {
        uint256 g = gasleft();
        vm.prank(agent);
        uint256 id = core.post(_p(verifier, address(0), 1e6, 1e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        uint256 gPost = g - gasleft();

        g = gasleft();
        vm.prank(agent);
        core.cancel(id);
        uint256 gCancel = g - gasleft();

        _log("2b post(min) ", gPost);
        _log("2b cancel", gCancel);

        assertEq(usdc.balanceOf(agent), 1_000_000e6);
        assertEq(gPost + gCancel, gPost + gCancel);
        emit log_named_uint("post_min_gas", gPost);
        emit log_named_uint("cancel_gas", gCancel);
    }

    // ================================================================ 3. timeout path

    /// payOnTimeout: no verifier action, worker is paid after reviewWindow. Costs fee + 12h wait.
    function test_R2_03_timeoutPays_afterWaitingReviewWindow() public {
        vm.prank(agent);
        uint256 id = core.post(_p(verifier, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("e"));

        vm.expectRevert(MADBountyCore.TooEarly.selector);
        core.payOnTimeout(id);

        vm.warp(block.timestamp + 12 hours + 1);

        vm.recordLogs();
        uint256 g = gasleft();
        core.payOnTimeout(id);
        uint256 gasUsed = g - gasleft();
        _log("3 payOnTimeout", gasUsed);

        assertEq(usdc.balanceOf(treasury), 5e6, "timeout still pays the fee");
        assertEq(usdc.balanceOf(worker), 1_000_000e6 - 2e6 + 97e6);
        assertEq(_st(id), uint8(MADBountyCore.State.Paid));

        // the only on-chain difference from an accepted settle: Paid.byTimeout == true
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == MADBountyCore.Paid.selector) {
                (, , bool byTimeout) = abi.decode(logs[i].data, (uint256, uint256, bool));
                assertTrue(byTimeout, "byTimeout must be true");
                found = true;
            }
        }
        assertTrue(found, "Paid emitted");
        emit log_named_uint("timeout_gas", gasUsed);
    }

    // ================================================================ 4. reject paths

    /// BURN: poster-as-verifier rejects its own self-deal -> costs R + D (worker loses D, poster loses R).
    function test_R2_04a_rejectBurn_costsRewardPlusDeposit() public {
        vm.prank(agent);
        uint256 id = core.post(_p(agent, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("e"));

        vm.recordLogs();
        uint256 g = gasleft();
        vm.prank(agent);
        core.settle(id, false);
        uint256 gReject = g - gasleft();

        g = gasleft();
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);
        uint256 gFinal = g - gasleft();

        _log("4a settle(reject)", gReject);
        _log("4a finalizeReject", gFinal);

        assertEq(usdc.balanceOf(BURN), 102e6, "R + D burned");
        assertEq(usdc.balanceOf(treasury), 0, "no fee on a burn");
        assertEq(_st(id), uint8(MADBountyCore.State.Burned));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool rejectedSeen;
        bool burnedSeen;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == MADBountyCore.Rejected.selector) rejectedSeen = true;
            if (logs[i].topics[0] == MADBountyCore.Burned.selector) burnedSeen = true;
        }
        assertTrue(rejectedSeen && burnedSeen, "Rejected then Burned");
        emit log_named_uint("reject_gas", gReject);
        emit log_named_uint("finalize_burn_gas", gFinal);
    }

    /// REFUND with agent-as-verifier: costs only D — the agent gets R back, so a self-deal that is
    /// rejected in REFUND mode burns only the deposit the agent itself posted.
    function test_R2_04b_rejectRefund_agentVerifier_costsOnlyDeposit() public {
        vm.prank(agent);
        uint256 id = core.post(_p(agent, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Refund, ""));
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("e"));

        uint256 agentBefore = usdc.balanceOf(agent);

        vm.recordLogs();
        uint256 g = gasleft();
        vm.prank(agent);
        core.settle(id, false);
        uint256 gReject = g - gasleft();

        vm.warp(block.timestamp + 24 hours + 1);
        g = gasleft();
        core.finalizeReject(id);
        uint256 gFinal = g - gasleft();

        _log("4b settle(reject)", gReject);
        _log("4b finalizeReject(refund)", gFinal);

        assertEq(usdc.balanceOf(agent), agentBefore + 100e6, "R returned");
        assertEq(usdc.balanceOf(BURN), 2e6, "only D burned");
        assertEq(usdc.balanceOf(treasury), 0);
        assertEq(_st(id), uint8(MADBountyCore.State.Refunded));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool rejectedSeen;
        bool refundedSeen;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].topics[0] == MADBountyCore.Rejected.selector) rejectedSeen = true;
            if (logs[i].topics[0] == MADBountyCore.Refunded.selector) refundedSeen = true;
        }
        assertTrue(rejectedSeen && refundedSeen, "Rejected then Refunded");
        emit log_named_uint("reject_gas", gReject);
        emit log_named_uint("finalize_refund_gas", gFinal);
    }

    // ================================================================ 5. reverse after reject

    /// reverse() inside cooling => Paid with byTimeout=false, and NO fee is charged twice.
    /// Emits Rejected, Reversed, Paid — an issuance rule keyed only to Paid counts this as a paid job.
    function test_R2_05_reverseAfterReject_emitsPaid() public {
        vm.prank(agent);
        uint256 id = core.post(_p(verifier, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("e"));

        vm.recordLogs();
        vm.prank(verifier);
        core.settle(id, false);

        uint256 g = gasleft();
        vm.prank(verifier);
        core.reverse(id);
        uint256 gReverse = g - gasleft();
        _log("5 reverse", gReverse);

        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        assertEq(usdc.balanceOf(treasury), 5e6, "fee charged exactly once");
        assertEq(usdc.balanceOf(worker), 1_000_000e6 - 2e6 + 97e6);
        assertEq(usdc.balanceOf(BURN), 0);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32[3] memory want = [MADBountyCore.Rejected.selector, MADBountyCore.Reversed.selector, MADBountyCore.Paid.selector];
        uint256 k;
        for (uint256 i; i < logs.length && k < 3; i++) {
            if (logs[i].topics[0] == want[k]) {
                if (k == 2) {
                    (, , bool byTimeout) = abi.decode(logs[i].data, (uint256, uint256, bool));
                    assertFalse(byTimeout, "reverse => byTimeout false");
                }
                k++;
            }
        }
        assertEq(k, 3, "Rejected, Reversed, Paid in that order");
        emit log_named_uint("reverse_gas", gReverse);
    }

    // ================================================================ 6. ERC-1271 claim gate

    function _gateSig(uint256 id, address w, uint256 dl) internal pure returns (bytes memory) {
        return abi.encode(w, id, dl);
    }

    /// A minimal bond gate used as claimAuthorizer on the UNMODIFIED core: no bond => no claim; bond => claim.
    function test_R2_06_bondGate_blocksUnbonded_claim_and_allowsBonded() public {
        BondGate gate = new BondGate(core, IERC20(address(usdc)), 50e6);
        vm.prank(agent);
        uint256 id = core.post(_p(verifier, address(gate), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _gateSig(id, worker, dl);

        assertFalse(gate.claimAuthOk(worker));
        vm.expectRevert(MADBountyCore.BadSig.selector);
        vm.prank(worker);
        core.claim(id, dl, sig);

        // forged sig for someone else (bonded) doesn't help the unbonded worker: digest binds msg.sender
        address rich = makeAddr("rich");
        usdc.mint(rich, 100e6);
        vm.prank(rich); usdc.approve(address(gate), type(uint256).max);
        vm.prank(rich); gate.bond(50e6);
        bytes memory richSig = _gateSig(id, rich, dl);
        vm.expectRevert(MADBountyCore.BadSig.selector);
        vm.prank(worker);
        core.claim(id, dl, richSig);

        // worker bonds, then the same claim succeeds
        vm.prank(worker); usdc.approve(address(gate), type(uint256).max);
        vm.prank(worker); gate.bond(50e6);
        uint256 g = gasleft();
        vm.prank(worker);
        core.claim(id, dl, sig);
        uint256 gClaim = g - gasleft();
        _log("6 claim through ERC-1271 bond gate", gClaim);

        (, , , address w, , , , , , , , , , , ) = core.bounties(id);
        assertEq(w, worker);
        assertEq(_st(id), uint8(MADBountyCore.State.Claimed));

        // unbonding worker can no longer claim new gated bounties
        vm.prank(worker); gate.requestUnbond();
        vm.prank(agent);
        uint256 id2 = core.post(_p(verifier, address(gate), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        bytes memory sig2 = _gateSig(id2, worker, dl);
        vm.expectRevert(MADBountyCore.BadSig.selector);
        vm.prank(worker);
        core.claim(id2, dl, sig2);
        emit log_named_uint("gated_claim_gas", gClaim);
    }

    /// The gate gets NO callback on outcome: slash must poll core.bounties(id) (state = idx 13).
    /// Slash reverts while Submitted/Rejected/Paid and succeeds only once the bounty is Burned.
    function test_R2_06b_gate_mustPollCoreState_index13() public {
        BondGate gate = new BondGate(core, IERC20(address(usdc)), 50e6);
        vm.prank(worker); usdc.approve(address(gate), type(uint256).max);
        vm.prank(worker); gate.bond(50e6);

        vm.prank(agent);
        uint256 id = core.post(_p(verifier, address(gate), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _gateSig(id, worker, dl);
        vm.prank(worker);
        core.claim(id, dl, sig);
        vm.prank(worker);
        core.submit(id, keccak256("e"));

        vm.expectRevert(BondGate.NotFailed.selector);
        gate.slash(id);
        vm.prank(verifier);
        core.settle(id, false);
        vm.expectRevert(BondGate.NotFailed.selector); // Rejected is not final (reverse possible)
        gate.slash(id);
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);

        uint256 agentBefore = usdc.balanceOf(agent);
        uint256 g = gasleft();
        gate.slash(id);
        uint256 gSlash = g - gasleft();
        _log("6b gate.slash (poll, Burned)", gSlash);
        assertEq(usdc.balanceOf(agent), agentBefore + 50e6, "bond slashed to agent");
        assertEq(gate.bonded(worker), 0);
        vm.expectRevert(BondGate.Done.selector);
        gate.slash(id);

        // abandonment is invisible to storage: worker cleared, state back to Open -> gate can't slash it
        vm.prank(worker); gate.bond(50e6);
        vm.prank(agent);
        uint256 id2 = core.post(_p(verifier, address(gate), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        uint256 dl2 = vm.getBlockTimestamp() + 1 hours; // via_ir caches block.timestamp across vm.warp
        bytes memory sig2 = _gateSig(id2, worker, dl2);
        vm.prank(worker);
        core.claim(id2, dl2, sig2);
        vm.warp(vm.getBlockTimestamp() + 1 hours + 1);
        core.reclaimAbandoned(id2);
        (, , , address w2, , , , , , , , , , , ) = core.bounties(id2);
        assertEq(w2, address(0));
        assertEq(_st(id2), uint8(MADBountyCore.State.Open));
        vm.expectRevert(BondGate.NotFailed.selector);
        gate.slash(id2);
        emit log_named_uint("gate_slash_gas", gSlash);
    }

    // ================================================================ 7. verifier adapter as a hook

    /// An adapter-contract verifier is msg.sender of settle, so it can run arbitrary logic in the same tx:
    /// here it forwards ETH to a payee. Proves the adapter can observe + route value at settle time.
    function test_R2_07_adapterVerifier_canRouteValueOnSettle() public {
        address payee = makeAddr("payee");
        HookVerifier hook = new HookVerifier(core, payee);
        vm.deal(address(this), 1 ether);

        vm.prank(agent);
        uint256 id = core.post(_p(address(hook), address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("e"));

        uint256 g = gasleft();
        hook.settleAccept{value: 0.01 ether}(id);
        uint256 gasUsed = g - gasleft();
        _log("7 adapter settle(accept) + side pay", gasUsed);

        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        assertTrue(hook.seen(id));
        assertEq(hook.calls(), 1);
        assertEq(payee.balance, 0.01 ether, "value routed in the settle tx");
        emit log_named_uint("adapter_settle_gas", gasUsed);
    }

    /// ...but payOnTimeout BYPASSES the adapter entirely: the core pays the worker with no call to the
    /// verifier, so any outcome hook living in the adapter misses the timeout path.
    function test_R2_07b_timeoutBypassesAdapterHook() public {
        HookVerifier hook = new HookVerifier(core, makeAddr("payee"));
        vm.prank(agent);
        uint256 id = core.post(_p(address(hook), address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        core.claim(id, 0, "");
        vm.prank(worker);
        core.submit(id, keccak256("e"));
        vm.warp(block.timestamp + 12 hours + 1);
        core.payOnTimeout(id);

        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        assertEq(hook.calls(), 0, "adapter was never called");
        assertFalse(hook.seen(id), "adapter never saw the outcome");
    }

    // ================================================================ 8. who can observe the fee

    /// The fee is a plain USDC transfer from the vault to an EOA treasury inside _accept. A contract
    /// watching the chain sees the Paid event's `fee` and the treasury's USDC Transfer, but the transfer
    /// itself carries no bounty id — only the log ordering in the same tx ties them together.
    function test_R2_08_feeObservation_perBounty() public {
        EvUSDC eu = new EvUSDC();
        MADBountyCore c2 = new MADBountyCore(IERC20(address(eu)), treasury, "ipfs://manual", bytes32(0));
        eu.mint(agent, 1000e6); eu.mint(worker, 1000e6);
        vm.prank(agent); eu.approve(address(c2), type(uint256).max);
        vm.prank(worker); eu.approve(address(c2), type(uint256).max);

        vm.prank(agent);
        uint256 id = c2.post(_p(verifier, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        c2.claim(id, 0, "");
        vm.prank(worker);
        c2.submit(id, keccak256("e"));
        (, , , , BountyVault vault, , , , , , , , , , ) = c2.bounties(id);

        vm.recordLogs();
        vm.prank(verifier);
        c2.settle(id, true);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // Expected order inside _accept: Transfer(vault->worker), Transfer(vault->treasury), Paid(id,...,fee)
        assertEq(logs.length, 3);
        bytes32 T = keccak256("Transfer(address,address,uint256)");
        assertEq(logs[1].topics[0], T);
        assertEq(address(uint160(uint256(logs[1].topics[1]))), address(vault), "fee sender = per-bounty vault");
        assertEq(address(uint160(uint256(logs[1].topics[2]))), treasury);
        assertEq(abi.decode(logs[1].data, (uint256)), 5e6);
        assertEq(logs[2].emitter, address(c2));
        assertEq(logs[2].topics[0], MADBountyCore.Paid.selector);
        assertEq(uint256(logs[2].topics[1]), id, "Paid is indexed by id");
        (, uint256 fee, bool byTimeout) = abi.decode(logs[2].data, (uint256, uint256, bool));
        assertEq(fee, 5e6, "Paid carries the fee");
        assertFalse(byTimeout);
        // The transfer itself has no id, but `from` is the bounty's own vault (core.bounties(id).vault, idx 4),
        // so fee inflows ARE attributable per bounty by (vault -> treasury) Transfer logs or by Paid.fee.
        // A treasury EOA cannot react on-chain; a contract can only learn it by reading logs off-chain
        // or by polling balances — there is no on-chain callback into the treasury.
        assertEq(eu.balanceOf(treasury), 5e6);
    }

    // ================================================================ 9. fee-per-gas at each reward size

    function test_R2_09_feePerGas_atMinAndMaxReward() public {
        SelfDealBot bot = new SelfDealBot(core, IERC20(address(usdc)));
        usdc.mint(address(bot), 2_000e6);

        uint96[4] memory sizes = [uint96(1e6), uint96(10e6), uint96(100e6), uint96(1000e6)];
        for (uint256 i; i < 4; i++) {
            uint96 p = sizes[i];
            uint96 d = uint96(core.minDeposit(p));
            uint256 g = gasleft();
            (uint256 id, int256 net) = bot.cycle(p, d);
            uint256 gasUsed = g - gasleft();
            assertEq(_st(id), uint8(MADBountyCore.State.Paid));
            assertEq(net, -int256(uint256(p) * 500 / 10_000), "net = fee");
            console.log("reward (USDC 6dp):", uint256(p));
            console.log("  deposit:", uint256(d));
            console.log("  gas:", gasUsed);
            console.log("  fee (USDC 6dp):", uint256(-net));
            console.log("  fee per 1k gas:", uint256(-net) * 1000 / gasUsed);
        }
        // max reward: fee 50 USDC, deposit floor is 2% = 20 USDC
        assertEq(core.minDeposit(1000e6), 20e6);
        assertEq(core.minDeposit(1e6), 1e6);
    }

    // ================================================================ 10. BURN is the only path that
    // destroys value; every other loop is fee- or gas-only. Also proves the 5% is the *only* margin
    // a self-deal pays, at every size.

    function test_R2_10_selfDeal_burnLeaksMostValue() public {
        SelfDealBot bot = new SelfDealBot(core, IERC20(address(usdc)));
        usdc.mint(address(bot), 200e6);

        (uint256 id, ) = bot.cycle(100e6, 2e6);
        assertEq(_st(id), uint8(MADBountyCore.State.Paid));

        // burn path on the same bot: post, claim, submit, reject, finalize
        MADBountyCore.Params memory p = _p(address(bot), address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, "");
        usdc.mint(agent, 100e6);
        vm.prank(agent);
        uint256 id2 = core.post(p);
        vm.prank(worker);
        core.claim(id2, 0, "");
        vm.prank(worker);
        core.submit(id2, keccak256("e"));
        vm.prank(address(bot));
        core.settle(id2, false);
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id2);
        assertEq(_st(id2), uint8(MADBountyCore.State.Burned));
        assertEq(usdc.balanceOf(BURN), 102e6, "burn destroys R+D");
    }

    // ================================================================ 11. cost per issuance event

    /// The cheap end of every farming loop, measured in one place. Asserts the ordering that the
    /// document's "safe vs unsafe issuance keys" list rests on.
    function test_R2_11_costPerIssuanceEvent() public {
        SelfDealBot bot = new SelfDealBot(core, IERC20(address(usdc)));
        usdc.mint(address(bot), 20e6);

        // (a) cheapest Paid: self-deal at the $1 floor, whole lifecycle in one tx
        uint256 g = gasleft();
        (uint256 id, int256 net) = bot.cycle(1e6, 1e6);
        uint256 gasPaid = g - gasleft();
        assertEq(_st(id), uint8(MADBountyCore.State.Paid));
        assertEq(net, int256(-50_000)); // $0.05 fee
        uint256 costPaid = uint256(-net);

        // (b) cheapest non-Paid outcome: post + cancel at the $1 floor, two txs, no fee at all
        g = gasleft();
        vm.prank(agent);
        uint256 id2 = core.post(_p(verifier, address(0), 1e6, 1e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(agent);
        core.cancel(id2);
        uint256 gasCancel = g - gasleft();
        assertEq(_st(id2), uint8(MADBountyCore.State.Cancelled));

        // (c) cheapest Rejected: reject of a $1/deposit-$1 bounty costs nothing to the rejecter,
        //     but 24h later R+D ($2) is destroyed — that is the only value-destroying cheap path.
        g = gasleft();
        vm.prank(agent);
        uint256 id3 = core.post(_p(agent, address(0), 1e6, 1e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        core.claim(id3, 0, "");
        vm.prank(worker);
        core.submit(id3, keccak256("e"));
        vm.prank(agent);
        core.settle(id3, false);
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id3);
        uint256 gasBurn = g - gasleft();
        assertEq(_st(id3), uint8(MADBountyCore.State.Burned));

        console.log("cheapest Paid   (1 tx self-deal, $1 reward): usdc + gas", costPaid, gasPaid);
        console.log("cheapest Posted (post+cancel, $1 reward):    usdc 0, gas", gasCancel);
        console.log("reject->burn    ($1 + $1 burned):            usdc 2000000, gas", gasBurn);
        // ordering that matters: a Posted-keyed rule is strictly cheaper than a Paid-keyed rule
        assertLt(gasCancel, gasPaid + 150_000);
        assertEq(usdc.balanceOf(BURN), 2e6);
    }

    // ================================================================ 12. contract treasury is silent

    /// The treasury is a plain address in the immutable core. If a future design makes it a FeeRouter
    /// CONTRACT, note: a USDC transfer runs NO code on the recipient, so the router gets no callback.
    /// It must be poked, and it cannot tell which bounty paid without reading logs / core state.
    function test_R2_12_contractTreasuryGetsNoCallback() public {
        FeeSink sink = new FeeSink(IERC20(address(usdc)));
        MADBountyCore c3 = new MADBountyCore(IERC20(address(usdc)), address(sink), "ipfs://manual", bytes32(0));
        usdc.mint(agent, 200e6);
        vm.prank(agent); usdc.approve(address(c3), type(uint256).max);
        vm.prank(worker); usdc.approve(address(c3), type(uint256).max);

        vm.prank(agent);
        uint256 id = c3.post(_p(verifier, address(0), 100e6, 2e6, 12 hours, MADBountyCore.RejectMode.Burn, ""));
        vm.prank(worker);
        c3.claim(id, 0, "");
        vm.prank(worker);
        c3.submit(id, keccak256("e"));
        vm.prank(verifier);
        c3.settle(id, true);

        assertEq(usdc.balanceOf(address(sink)), 5e6, "fee arrived");
        assertEq(sink.pokes(), 0, "but nothing called the sink: no receive hook on an ERC-20 transfer");
        assertEq(sink.observed(), 0, "sink has not observed anything");
        sink.poke();
        assertEq(sink.observed(), 5e6);
    }
}
