// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Isolated tests for src/v2/MADBountyCoreV2.sol against docs/V2-SPEC.md (canonical).
/// Covers C1–C12, G-2/G-3, §12.1–§12.5, fund conservation per vault/asset (incl. `owed`), signatures,
/// batch posting and fee routing through the real FeeRouter. Assertions follow the SPEC, not the code:
/// a failing test here is a reported disagreement, not a test to be bent.

import {Test, console} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../MADBountyCore.t.sol";
import {FeeRouter} from "../../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../../src/v2/MADBountyCoreV2.sol";

// ============================================================================ mocks

/// MAD stand-in: plain ERC-20 with a real supply burn (IBurnable) and a switch to make burn fail.
contract MockMAD {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    bool public burnPaused;
    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }
    function setBurnPaused(bool p) external { burnPaused = p; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; _move(f, to, a); return true;
    }
    function burn(uint256 a) external {
        require(!burnPaused, "burn paused");
        balanceOf[msg.sender] -= a; totalSupply -= a;
    }
    function _move(address f, address to, uint256 a) internal { balanceOf[f] -= a; balanceOf[to] += a; }
}

/// Genesis sink stand-in: reports the token address (setMad checks it).
contract GenesisStub {
    address public token;
    function setToken(address t) external { token = t; }
}

/// ERC-1271 wallet controlled by one key; can approve tokens.
contract Wallet1271 {
    address public immutable owner;
    constructor(address o) { owner = o; }
    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 65) return 0xffffffff;
        (bytes32 r, bytes32 s) = abi.decode(sig[:64], (bytes32, bytes32));
        uint8 v = uint8(sig[64]);
        return ecrecover(h, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
    function approve(address token, address spender, uint256 a) external {
        require(msg.sender == owner, "owner");
        MockUSDC(token).approve(spender, a);
    }
}

/// v2 adapter stand-in: reports core(), records onPost, can settle / revise as the verifier.
contract AdapterStub {
    address public core;
    uint256 public lastId;
    address public lastAgent;
    bytes public lastInit;
    constructor(address c) { core = c; }
    function onPost(uint256 id, address agent, bytes calldata data) external {
        require(msg.sender == core, "core");
        lastId = id; lastAgent = agent; lastInit = data;
    }
    function settle(uint256 id, bool accept) external { MADBountyCoreV2(core).settle(id, accept, bytes32(0)); }
    function revise(uint256 id) external { MADBountyCoreV2(core).requestRevision(id, bytes32("fix")); }
}

/// Adapter that tries to re-enter the core from its onPost hook.
contract ReentrantAdapter {
    address public core;
    constructor(address c) { core = c; }
    function onPost(uint256 id, address, bytes calldata) external { MADBountyCoreV2(core).cancel(id); }
}

/// A v1-style adapter bound to some other core.
contract ForeignAdapter {
    address public core = address(0xC0FFEE);
}

/// Router probe for §12.5 ordering and the C11 gas cap / failure isolation. Records via one event (cheap) so the
/// probe itself never approaches the 200k cap.
contract ProbeRouter {
    address public usdc;
    address public sink;
    MADBountyCoreV2 public core;
    uint8 public mode;            // 0 record, 1 revert, 2 burn all gas
    event Seen(uint8 state, uint256 feePaid, uint256 gasAtEntry, uint256 balance, address funder, address referrer,
        uint256 fee, uint256 reward);
    constructor(address u, address s) { usdc = u; sink = s; }
    function setCore(MADBountyCoreV2 c) external { core = c; }
    function setMode(uint8 m) external { mode = m; }
    function onFee(uint256 id, address funder, uint256 fee, uint256 reward, address referrer) external {
        uint256 g = gasleft();
        if (mode == 1) revert("nope");
        if (mode == 2) { while (true) {} }
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        emit Seen(uint8(b.state), b.feePaid, g, MockUSDC(usdc).balanceOf(address(this)), funder, referrer, fee, reward);
    }
}

// ============================================================================ base

abstract contract CoreV2Base is Test {
    MockUSDC usdc;
    MockMAD mad;
    GenesisStub genesis;
    FeeRouter router;
    MADBountyCoreV2 core;

    address ops = makeAddr("ops");
    address feeAdmin = makeAddr("feeAdmin");
    address teamFunder = makeAddr("teamFunder");
    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address worker2 = makeAddr("worker2");
    address referrer = makeAddr("referrer");
    address stranger = makeAddr("stranger");
    address constant BURN = 0x000000000000000000000000000000000000dEaD;

    uint256 vk = 0xA11CE;            // verifier key
    uint256 fk = 0xF00D;             // funder key
    uint256 ak = 0xA0711;            // claim authorizer key
    address verifier;
    address funder;
    address authorizer;

    bytes32 ev = keccak256("evidence");
    bytes32 ev2 = keccak256("evidence-2");
    bytes32 constant MANUAL_HASH = keccak256("manual-v2");

    uint256 mintedUsdc;
    address[] tracked;

    bytes32 constant FEE_ROUTED_SIG = keccak256("FeeRouted(uint256,bool)");

    function _deploy() internal {
        usdc = new MockUSDC();
        mad = new MockMAD();
        genesis = new GenesisStub();
        address[] memory team = new address[](1);
        team[0] = teamFunder;
        router = new FeeRouter(IERC20(address(usdc)), ops, team, address(genesis));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), feeAdmin,
            "https://madbounty.org/manual/v2.txt", MANUAL_HASH);
        router.setCore(address(core));
        genesis.setToken(address(mad));

        verifier = vm.addr(vk);
        funder = vm.addr(fk);
        authorizer = vm.addr(ak);

        address[6] memory people = [agent, worker, worker2, funder, stranger, teamFunder];
        for (uint256 i; i < people.length; ++i) {
            usdc.mint(people[i], 1_000_000e6);
            mintedUsdc += 1_000_000e6;
            vm.prank(people[i]); usdc.approve(address(core), type(uint256).max);
            mad.mint(people[i], 10_000_000e18);
            vm.prank(people[i]); mad.approve(address(core), type(uint256).max);
            tracked.push(people[i]);
        }
        tracked.push(verifier); tracked.push(referrer); tracked.push(ops); tracked.push(feeAdmin);
        tracked.push(authorizer); tracked.push(BURN); tracked.push(address(router)); tracked.push(address(core));
    }

    function _enableMad() internal { core.setMad(address(mad)); }

    function _now() internal view returns (uint256) { return vm.getBlockTimestamp(); }

    function _p(uint96 r, uint96 d) internal view returns (MADBountyCoreV2.Params memory p) {
        p.verifier = verifier;
        p.reward = r;
        p.deposit = d;
        p.workWindow = 1 days;
        p.reviewWindow = 1 days;
        p.openUntil = uint64(_now() + 30 days);
        p.specHash = keccak256("spec");
    }

    function _post(uint96 r, uint96 d) internal returns (uint256 id) {
        vm.prank(agent);
        id = core.post(_p(r, d));
    }

    function _postP(MADBountyCoreV2.Params memory p) internal returns (uint256 id) {
        vm.prank(agent);
        id = core.post(p);
    }

    function _claim(uint256 id, address w) internal { vm.prank(w); core.claim(id, 0, ""); }
    function _submit(uint256 id, address w, bytes32 e) internal { vm.prank(w); core.submit(id, e); }
    function _claimSubmit(uint256 id) internal { _claim(id, worker); _submit(id, worker, ev); }

    function _b(uint256 id) internal view returns (MADBountyCoreV2.Bounty memory) { return core.getBounty(id); }
    function _state(uint256 id) internal view returns (MADBountyCoreV2.State) { return core.stateOf(id); }

    // ---- signatures
    function _digest(bytes32 sh) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", core.domainSeparator(), sh));
    }
    function _sign(uint256 key, bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, d);
        return abi.encodePacked(r, s, v);
    }
    function _verdictSig(uint256 key, uint256 id, bool accept, bytes32 note) internal view returns (bytes memory) {
        MADBountyCoreV2.Bounty memory b = _b(id);
        return _sign(key, _digest(keccak256(abi.encode(core.VERDICT_TYPEHASH(), id, b.worker, b.evidenceHash, b.round,
            accept, note))));
    }
    function _reviseSig(uint256 key, uint256 id, bytes32 note) internal view returns (bytes memory) {
        MADBountyCoreV2.Bounty memory b = _b(id);
        return _sign(key, _digest(keccak256(abi.encode(core.REVISE_TYPEHASH(), id, b.worker, b.evidenceHash, b.round,
            note))));
    }
    function _reverseSig(uint256 key, uint256 id, bytes32 note) internal view returns (bytes memory) {
        MADBountyCoreV2.Bounty memory b = _b(id);
        return _sign(key, _digest(keccak256(abi.encode(core.REVERSE_TYPEHASH(), id, b.worker, b.evidenceHash, b.round,
            note))));
    }
    function _claimSig(uint256 key, uint256 id, address w, uint256 dl) internal view returns (bytes memory) {
        return _sign(key, _digest(keccak256(abi.encode(core.CLAIM_TYPEHASH(), id, w, dl))));
    }
    function _fundSig(uint256 key, address poster, bytes32 ph, uint256 dl) internal view returns (bytes memory) {
        address f = vm.addr(key);
        return _sign(key, core.fundPostDigest(poster, ph, core.fundNonce(f), dl));
    }

    // ---- USDC blacklist control (MockUSDC has no un-blacklist; slot 2 = blacklisted mapping)
    function _unblacklist(address a) internal {
        vm.store(address(usdc), keccak256(abi.encode(a, uint256(2))), bytes32(0));
        assertFalse(usdc.blacklisted(a), "unblacklist slot");
    }

    // ---- conservation
    /// Per vault: balance == live escrow obligation (by state) + owedTotal[id]; core never keeps funds.
    function _conserve() internal view {
        uint256 n = core.nextId();
        uint256 vaultUsdc;
        for (uint256 id = 1; id < n; ++id) {
            MADBountyCoreV2.Bounty memory b = core.getBounty(id);
            uint256 bal = b.asset == MADBountyCoreV2.Asset.USDC
                ? usdc.balanceOf(address(b.vault)) : mad.balanceOf(address(b.vault));
            uint256 live;
            if (b.state == MADBountyCoreV2.State.Open) live = b.reward;
            else if (b.state == MADBountyCoreV2.State.Claimed || b.state == MADBountyCoreV2.State.Submitted
                || b.state == MADBountyCoreV2.State.Rejected) live = uint256(b.reward) + b.deposit;
            assertEq(bal, live + core.owedTotal(id), string.concat("vault conservation id ", vm.toString(id)));
            if (b.asset == MADBountyCoreV2.Asset.USDC) vaultUsdc += bal;
        }
        assertEq(usdc.balanceOf(address(core)), 0, "core holds no USDC");
        assertEq(mad.balanceOf(address(core)), 0, "core holds no MAD");
        // global USDC: every minted unit is in a tracked account, a vault, the router, or BURN
        uint256 sum = vaultUsdc;
        for (uint256 i; i < tracked.length; ++i) sum += usdc.balanceOf(tracked[i]);
        assertEq(sum, mintedUsdc, "global USDC conservation");
    }

    function _routerBacked() internal view {
        assertEq(usdc.balanceOf(address(router)), router.opsOwed() + router.payablesTotal() + router.reserve(),
            "router balance == obligations");
    }

    /// One booked no-referrer fee from the team funder: makes the router's global counters non-zero so later
    /// tests exercise referral logic rather than the first-booking gas cost (see test_C11_realRouter_coldBookingFitsCap).
    function _warmRouter() internal {
        vm.prank(teamFunder);
        uint256 id = core.post(_p(1e6, 1e6));
        _claim(id, stranger); _submit(id, stranger, ev);
        vm.recordLogs();
        vm.prank(verifier); core.settle(id, true, 0);
        (, bool booked) = _feeRouted(vm.getRecordedLogs(), id);
        assertTrue(booked, "warm-up booked");
        // a booked no-referrer fee from an external funder too (externalFunders/allocation counters)
        uint256 id2 = _postP(_p(1e6, 1e6));
        _claim(id2, stranger); _submit(id2, stranger, ev);
        vm.recordLogs();
        vm.prank(verifier); core.settle(id2, true, 0);
        (, booked) = _feeRouted(vm.getRecordedLogs(), id2);
        assertTrue(booked, "warm-up 2 booked");
    }

    function _feeRouted(Vm.Log[] memory logs, uint256 id) internal view returns (bool found, bool ok) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(core) && logs[i].topics[0] == FEE_ROUTED_SIG
                && uint256(logs[i].topics[1]) == id) { found = true; ok = abi.decode(logs[i].data, (bool)); }
        }
    }
}

// ============================================================================ unit tests

contract CoreV2Test is CoreV2Base {
    function setUp() public {
        vm.warp(1_000_000);
        _deploy();
    }

    // ------------------------------------------------------------------ deploy / self-description / admin

    function test_selfDescription_and_constants() public view {
        assertEq(core.NAME(), "MAD Bounty");
        assertEq(core.VERSION(), "2.0.0");
        assertEq(core.manualHash(), MANUAL_HASH);
        assertEq(core.manualURI(), "https://madbounty.org/manual/v2.txt");
        assertEq(core.MAX_FEE_BPS(), 500);
        assertEq(core.feeBps(), 500);
        assertEq(core.MIN_DEPOSIT_BPS(), 1_000);
        assertEq(core.MIN_REWARD(), 1e6);
        assertEq(core.MAX_REWARD(), 1_000e6);
        assertEq(core.MAX_REWARD_MAD(), 500_000e18);
        assertEq(core.MAX_REVISIONS(), 3);
        assertEq(core.MAX_BATCH(), 150);
        assertEq(core.ROUTER_GAS(), 200_000);
        assertEq(core.COOLING(), 24 hours);
        assertEq(core.feeAdmin(), feeAdmin);
        assertEq(core.deployer(), address(this));
        assertEq(address(core.router()), address(router));
        assertEq(core.mad(), address(0));
        bytes memory terms = bytes(core.TERMS());
        assertGt(terms.length, 200);
        assertFalse(_contains(terms, "REFUND"), "TERMS must not describe a REFUND mode (C1)");
    }

    function test_domainSeparator_nameMADBounty_version2() public view {
        bytes32 expect = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("MADBounty"), keccak256("2"), block.chainid, address(core)));
        assertEq(core.domainSeparator(), expect);
    }

    function test_constructor_guards() public {
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), address(router), "", 0);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), address(0), "", 0);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        new MADBountyCoreV2(IERC20V2(address(0)), IFeeRouterV2(address(router)), feeAdmin, "", 0);
        MockUSDC other = new MockUSDC();
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        new MADBountyCoreV2(IERC20V2(address(other)), IFeeRouterV2(address(router)), feeAdmin, "", 0);
    }

    /// C2: only feeAdmin, strictly down, locked per bounty at post.
    function test_C2_lowerFee_onlyAdmin_strictlyDown_lockedPerBounty() public {
        uint256 a = _post(100e6, 10e6);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.lowerFee(100);
        vm.prank(address(router));
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.lowerFee(100);
        vm.prank(feeAdmin);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.lowerFee(500);                       // equal is not lower
        vm.prank(feeAdmin);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.lowerFee(501);                       // never up
        vm.prank(feeAdmin);
        core.lowerFee(300);
        assertEq(core.feeBps(), 300);
        vm.prank(feeAdmin);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.lowerFee(400);                       // can't climb back
        uint256 b2 = _post(100e6, 10e6);
        assertEq(core.feeBpsOf(a), 500, "old bounty keeps its fee");
        assertEq(core.feeBpsOf(b2), 300);

        _claimSubmit(a);
        _claim(b2, worker2); _submit(b2, worker2, ev);
        vm.prank(verifier); core.settle(a, true, 0);
        vm.prank(verifier); core.settle(b2, true, 0);
        assertEq(_b(a).feePaid, 5e6);
        assertEq(_b(b2).feePaid, 3e6);
        assertEq(usdc.balanceOf(address(router)), 8e6);
        _conserve(); _routerBacked();
    }

    function test_C2_feeZero_paysFullReward_noRouterBooking() public {
        vm.prank(feeAdmin); core.lowerFee(0);
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        uint256 w0 = usdc.balanceOf(worker);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(usdc.balanceOf(worker) - w0, 11e6);
        assertEq(_b(id).feePaid, 0);
        assertEq(usdc.balanceOf(address(router)), 0);
        _conserve();
    }

    /// G-2: `mad` set once, by the deployer, only to Genesis.token().
    function test_G2_setMad_onlyDeployer_once_mustMatchGenesis() public {
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.setMad(address(mad));
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.setMad(address(0xBEEF));
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.setMad(address(0));
        core.setMad(address(mad));
        assertEq(core.mad(), address(mad));
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.setMad(address(mad));
    }

    // ------------------------------------------------------------------ §12.1 / C3 params

    function test_C3_depositFloor10pct_noDollarFloor_ceilRounding() public {
        assertEq(core.minDeposit(1e6), 1e5);
        assertEq(core.minDeposit(1_000_001), 100_001);   // ceil
        MADBountyCoreV2.Params memory p = _p(1e6, 99_999);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        uint256 id = _post(1e6, 1e5);                       // $1 bounty, $0.10 deposit (no $1 floor)
        assertEq(_b(id).deposit, 1e5);
        _post(100e6, 100e6);                                // poster may require 100%
        p = _p(100e6, 100e6 + 1);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        _conserve();
    }

    function test_params_bounds() public {
        MADBountyCoreV2.Params[] memory bad = new MADBountyCoreV2.Params[](10);
        bad[0] = _p(1e6 - 1, 1e5);
        bad[1] = _p(1_000e6 + 1, 100e6 + 1);
        bad[2] = _p(10e6, 1e6); bad[2].verifier = address(0);
        bad[3] = _p(10e6, 1e6); bad[3].workWindow = 1 hours - 1;
        bad[4] = _p(10e6, 1e6); bad[4].workWindow = 30 days + 1;
        bad[5] = _p(10e6, 1e6); bad[5].reviewWindow = 12 hours - 1;
        bad[6] = _p(10e6, 1e6); bad[6].reviewWindow = 30 days + 1;
        bad[7] = _p(10e6, 1e6); bad[7].openUntil = uint64(_now());
        bad[8] = _p(10e6, 1e6); bad[8].openUntil = uint64(_now() + 180 days + 1);
        bad[9] = _p(10e6, 1e6); bad[9].asset = MADBountyCoreV2.Asset.MAD;   // mad not set
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(agent);
            vm.expectRevert(MADBountyCoreV2.BadParam.selector);
            core.post(bad[i]);
        }
        MADBountyCoreV2.Params memory ok = _p(1_000e6, 100e6);
        ok.workWindow = 1 hours; ok.reviewWindow = 12 hours; ok.openUntil = uint64(_now() + 180 days);
        _postP(ok);
        _conserve();
    }

    function test_post_storesEverything() public {
        MADBountyCoreV2.Params memory p = _p(50e6, 5e6);
        p.claimAuthorizer = authorizer;
        p.referrer = referrer;
        p.encKey = hex"1234";
        uint256 a0 = usdc.balanceOf(agent);
        uint256 id = _postP(p);
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(b.agent, agent);
        assertEq(b.funder, agent, "funder defaults to msg.sender");
        assertEq(b.verifier, verifier);
        assertEq(b.claimAuthorizer, authorizer);
        assertEq(b.referrer, referrer);
        assertEq(b.reward, 50e6);
        assertEq(b.deposit, 5e6);
        assertEq(b.feeBps, 500);
        assertEq(uint8(b.state), uint8(MADBountyCoreV2.State.Open));
        assertEq(uint8(b.asset), uint8(MADBountyCoreV2.Asset.USDC));
        assertEq(b.round, 0);
        assertFalse(b.everSubmitted);
        assertEq(a0 - usdc.balanceOf(agent), 50e6);
        assertEq(usdc.balanceOf(address(b.vault)), 50e6);
        assertEq(BountyVaultLike(address(b.vault)).core(), address(core));
        _conserve();
    }

    // ------------------------------------------------------------------ happy paths & fee routing

    function test_accept_bySig_paysWorker_routesFeeToRouter_booked() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        uint256 w0 = usdc.balanceOf(worker);
        bytes memory sig = _verdictSig(vk, id, true, bytes32("ok"));
        vm.recordLogs();
        vm.prank(stranger);                                    // anyone may relay
        core.settleWithSig(id, true, bytes32("ok"), sig);
        (bool found, bool ok) = _feeRouted(vm.getRecordedLogs(), id);
        assertTrue(found && ok, "fee booked by router");
        assertEq(usdc.balanceOf(worker) - w0, 105e6, "R - fee + D");
        assertEq(usdc.balanceOf(address(router)), 5e6);
        assertEq(router.reserve(), 5e6, "pre-launch: whole fee to reserve");
        assertEq(router.gmvPaid(), 100e6);
        assertEq(router.allocationOf(agent), 5e6 * 1e18 / router.P0(), "funder earns allocation");
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(uint8(b.state), uint8(MADBountyCoreV2.State.Paid));
        assertEq(uint8(b.resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
        assertEq(b.feePaid, 5e6);
        assertFalse(b.reversed);
        _conserve(); _routerBacked();
    }

    function test_accept_directSettle_onlyVerifier() public {
        uint256 id = _post(20e6, 2e6);
        _claimSubmit(id);
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.settle(id, true, 0);
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.settle(id, true, 0);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
        _conserve(); _routerBacked();
    }

    function test_payOnTimeout_silencePaysWorker_resolvedByTimeout() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.expectRevert(MADBountyCoreV2.TooEarly.selector);
        core.payOnTimeout(id);
        vm.warp(_b(id).deadline + 1);
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.settle(id, false, 0);                             // late verdict refused
        uint256 w0 = usdc.balanceOf(worker);
        vm.prank(stranger); core.payOnTimeout(id);
        assertEq(usdc.balanceOf(worker) - w0, 105e6);
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Timeout));
        assertEq(router.reserve(), 5e6);
        _conserve(); _routerBacked();
    }

    function test_extendReview_onceByAgentOrVerifier() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        uint64 d0 = _b(id).deadline;
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.extendReview(id);
        vm.prank(verifier); core.extendReview(id);
        assertEq(_b(id).deadline, d0 + 1 days);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.extendReview(id);
        vm.warp(d0 + 1);
        vm.expectRevert(MADBountyCoreV2.TooEarly.selector);
        core.payOnTimeout(id);
        vm.prank(verifier); core.settle(id, true, 0);
        _conserve();
    }

    // ------------------------------------------------------------------ C1 reject always burns

    function test_C1_reject_coolingThenBurnsRandD_noFee_noRefund() public {
        uint256 id = _post(100e6, 10e6);
        uint256 a0 = usdc.balanceOf(agent);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, false, bytes32("bad"));
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(uint8(b.state), uint8(MADBountyCoreV2.State.Rejected));
        assertEq(b.deadline, _now() + 24 hours, "cooling = 24h");
        vm.expectRevert(MADBountyCoreV2.TooEarly.selector);
        core.finalizeReject(id);
        vm.warp(_now() + 24 hours + 1);
        vm.prank(stranger); core.finalizeReject(id);
        assertEq(usdc.balanceOf(BURN), 110e6, "R + D burned");
        assertEq(usdc.balanceOf(agent), a0, "poster gets nothing back");
        assertEq(usdc.balanceOf(address(router)), 0, "no fee on reject");
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Burned));
        assertEq(_b(id).feePaid, 0);
        _conserve(); _routerBacked();
    }

    function test_reverse_withinCooling_paysWorker_resolvedByReverse() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, false, 0);
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.reverse(id, 0);
        uint256 w0 = usdc.balanceOf(worker);
        vm.prank(verifier); core.reverse(id, bytes32("oops"));
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(uint8(b.state), uint8(MADBountyCoreV2.State.Paid));
        assertEq(uint8(b.resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Reverse));
        assertTrue(b.reversed);
        assertEq(b.feePaid, 5e6);
        assertEq(usdc.balanceOf(worker) - w0, 105e6);
        assertEq(router.reserve(), 5e6);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.finalizeReject(id);
        _conserve(); _routerBacked();
    }

    function test_reverseWithSig_and_afterCooling_reverts() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, false, 0);
        bytes memory rs = _reverseSig(vk, id, bytes32("n"));
        bytes memory wrong = _verdictSig(vk, id, true, bytes32("n"));   // a verdict sig is not a reverse sig
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.reverseWithSig(id, bytes32("n"), wrong);
        uint256 snap = vm.snapshotState();
        core.reverseWithSig(id, bytes32("n"), rs);
        assertTrue(_b(id).reversed);
        vm.revertToState(snap);
        vm.warp(_now() + 24 hours + 1);
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.reverse(id, 0);
        core.finalizeReject(id);
        _conserve();
    }

    // ------------------------------------------------------------------ C4 revisions

    function test_C4_revision_freshWorkWindow_roundStored_resubmit() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.warp(_now() + 3 hours);
        vm.prank(verifier); core.requestRevision(id, bytes32("note1"));
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(uint8(b.state), uint8(MADBountyCoreV2.State.Claimed));
        assertEq(b.round, 1);
        assertEq(b.deadline, _now() + 1 days, "fresh work window");
        assertTrue(b.everSubmitted);
        vm.warp(_now() + 2 hours);
        _submit(id, worker, ev2);
        b = _b(id);
        assertEq(b.submittedAt, _now(), "submittedAt stored per round");
        assertEq(b.evidenceHash, ev2);
        assertEq(b.deadline, _now() + 1 days);
        vm.prank(verifier); core.settle(id, true, 0);
        _conserve(); _routerBacked();
    }

    function test_C4_maxThreeRevisions() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        for (uint256 i; i < 3; ++i) {
            vm.prank(verifier); core.requestRevision(id, bytes32(i));
            _submit(id, worker, ev);
        }
        assertEq(core.roundOf(id), 3);
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.requestRevision(id, 0);
        vm.prank(verifier); core.settle(id, false, 0);
        _conserve();
    }

    function test_C4_revisionGuards() public {
        uint256 id = _post(100e6, 10e6);
        _claim(id, worker);
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);     // only from Submitted
        core.requestRevision(id, 0);
        _submit(id, worker, ev);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);   // only verifier
        core.requestRevision(id, 0);
        vm.warp(_b(id).deadline + 1);
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);      // now <= deadline (RT2 H-3)
        core.requestRevision(id, 0);
        core.payOnTimeout(id);
        _conserve();
    }

    /// hardDeadline = claim + work + 3*(work+review); a schedule that uses every window exactly still fits,
    /// and the cap bites once the review was extended.
    function test_C4_hardDeadline_capsSchedule() public {
        uint256 id = _post(100e6, 10e6);
        uint256 t0 = _now();
        _claim(id, worker);
        assertEq(_b(id).hardDeadline, t0 + 1 days + 3 * (1 days + 1 days));
        for (uint256 i; i < 3; ++i) {
            vm.warp(_b(id).deadline);              // submit at the last second
            _submit(id, worker, ev);
            vm.warp(_b(id).deadline);              // revise at the last second of review
            vm.prank(verifier); core.requestRevision(id, 0);
        }
        assertEq(_b(id).deadline, _b(id).hardDeadline, "round-3 work deadline == hardDeadline");

        uint256 id2 = _post(100e6, 10e6);
        _claim(id2, worker2);
        vm.warp(_b(id2).deadline);                            // claim+1d
        _submit(id2, worker2, ev);
        vm.prank(verifier); core.extendReview(id2);
        vm.warp(_b(id2).deadline);
        vm.prank(verifier); core.requestRevision(id2, 0);     // round 1 at claim+3d (extended review)
        vm.warp(_b(id2).deadline); _submit(id2, worker2, ev); // 4d
        vm.warp(_b(id2).deadline);
        vm.prank(verifier); core.requestRevision(id2, 0);     // round 2 at claim+5d -> work deadline 6d
        vm.warp(_b(id2).deadline); _submit(id2, worker2, ev); // 6d
        vm.warp(_b(id2).deadline);                            // now = claim+7d, +1d work = 8d > hard 7d
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.requestRevision(id2, 0);
        _conserve();
    }

    function test_C4_requestRevisionWithSig_roundBound() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        bytes memory rv0 = _reviseSig(vk, id, bytes32("n0"));
        bytes memory acc0 = _verdictSig(vk, id, true, 0);            // signed for round 0
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.requestRevisionWithSig(id, bytes32("n1"), rv0);        // noteHash bound
        bytes memory byStranger = _reviseSig(0xBAD, id, bytes32("n0"));
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.requestRevisionWithSig(id, bytes32("n0"), byStranger);
        vm.prank(stranger); core.requestRevisionWithSig(id, bytes32("n0"), rv0);
        assertEq(core.roundOf(id), 1);
        _submit(id, worker, ev);                                    // same evidence hash, new round
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, 0, acc0);                      // stale round-0 verdict can't be replayed
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.requestRevisionWithSig(id, bytes32("n0"), rv0);        // nor the round-0 revise
        bytes memory acc1 = _verdictSig(vk, id, true, 0);
        core.settleWithSig(id, true, 0, acc1);
        _conserve();
    }

    function test_sig_verdictBindsWorkerEvidenceAcceptNote() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        bytes memory rej = _verdictSig(vk, id, false, bytes32("why"));
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, bytes32("why"), rej);          // flip accept
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, false, bytes32("other"), rej);       // swap note
        bytes memory forged = _verdictSig(0xBAD, id, true, 0);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, 0, forged);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, 0, hex"00");                   // malformed
        core.settleWithSig(id, false, bytes32("why"), rej);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.settleWithSig(id, false, bytes32("why"), rej);         // no double use
        _conserve();
    }

    function test_sig_erc1271Verifier() public {
        Wallet1271 w = new Wallet1271(verifier);
        MADBountyCoreV2.Params memory p = _p(10e6, 1e6);
        p.verifier = address(w);
        uint256 id = _postP(p);                                     // no core(): allowed
        _claimSubmit(id);
        bytes memory s = _verdictSig(vk, id, true, 0);
        core.settleWithSig(id, true, 0, s);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
        _conserve();
    }

    /// A signature from another deployment (different verifyingContract) must not settle here.
    function test_sig_domainBound_crossCoreReplayFails() public {
        MADBountyCoreV2 core2 = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)),
            feeAdmin, "", 0);
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        MADBountyCoreV2.Bounty memory b = _b(id);
        bytes32 sh = keccak256(abi.encode(core.VERDICT_TYPEHASH(), id, b.worker, b.evidenceHash, b.round, true,
            bytes32(0)));
        bytes memory other = _sign(vk, keccak256(abi.encodePacked("\x19\x01", core2.domainSeparator(), sh)));
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, 0, other);
    }

    // ------------------------------------------------------------------ C5 everSubmitted / abandon

    function test_C5_cancel_onlyOpen_neverSubmitted_paysFunder() public {
        uint256 id = _post(10e6, 1e6);
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.cancel(id);
        uint256 a0 = usdc.balanceOf(agent);
        vm.prank(agent); core.cancel(id);
        assertEq(usdc.balanceOf(agent) - a0, 10e6);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Cancelled));
        uint256 id2 = _post(10e6, 1e6);
        _claim(id2, worker);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.cancel(id2);
        _conserve();
    }

    function test_C5_abandonFirstRound_burnsD_reopens_cancelStillAllowed() public {
        uint256 id = _post(10e6, 1e6);
        _claim(id, worker);
        vm.expectRevert(MADBountyCoreV2.TooEarly.selector);
        core.reclaimAbandoned(id);
        vm.warp(_b(id).deadline + 1);
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.settle(id, true, 0);
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.submit(id, ev);
        vm.prank(stranger); core.reclaimAbandoned(id);
        assertEq(usdc.balanceOf(BURN), 1e6);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        assertEq(core.abandonCount(id), 1);
        assertEq(core.abandonedBy(id, 0), worker);
        _conserve();
        uint256 a0 = usdc.balanceOf(agent);
        vm.prank(agent); core.cancel(id);                     // never submitted -> funder gets R back
        assertEq(usdc.balanceOf(agent) - a0, 10e6);
        _conserve();
    }

    /// C5 core rule: a worker who abandons a revision loses D, the bounty reopens, and the funder can no longer
    /// take R back (no cancel, and expiry does not pay the funder).
    function test_C5_abandonRevision_burnsD_reopens_funderCannotRecoverR() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        assertEq(usdc.balanceOf(BURN), 10e6, "D burned");
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        assertTrue(_b(id).everSubmitted);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.cancel(id);
        _conserve();
        // a new worker can still pick it up and be paid
        _claim(id, worker2);
        _submit(id, worker2, ev2);
        uint256 w0 = usdc.balanceOf(worker2);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(usdc.balanceOf(worker2) - w0, 105e6);
        _conserve(); _routerBacked();
    }

    function test_C5_refundExpired_paysFunderOnlyIfNeverSubmitted() public {
        uint256 a = _post(10e6, 1e6);
        uint256 b2 = _post(10e6, 1e6);
        _claimSubmit(b2);
        vm.prank(verifier); core.requestRevision(b2, 0);
        vm.warp(_b(b2).deadline + 1);
        core.reclaimAbandoned(b2);
        vm.expectRevert(MADBountyCoreV2.TooEarly.selector);
        core.refundExpired(a);
        vm.warp(_b(a).openUntil + 1);
        vm.prank(worker2);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.claim(a, 0, "");
        uint256 a0 = usdc.balanceOf(agent);
        uint256 burn0 = usdc.balanceOf(BURN);
        core.refundExpired(a);
        assertEq(usdc.balanceOf(agent) - a0, 10e6);
        assertEq(uint8(_state(a)), uint8(MADBountyCoreV2.State.Cancelled));
        core.refundExpired(b2);
        assertEq(usdc.balanceOf(agent) - a0, 10e6, "funder never paid after everSubmitted");
        assertEq(usdc.balanceOf(BURN) - burn0, 10e6, "R burns (decision D-1)");
        assertEq(uint8(_state(b2)), uint8(MADBountyCoreV2.State.Burned));
        _conserve();
    }

    /// Spec C4/C5 leave open whether a new worker after an abandoned revision gets a fresh revision budget.
    /// Pins the current behaviour (round carries over, `extended` carries over) so a change is deliberate.
    /// D-5: a reopened bounty gives the next worker the full revision and extension budget.
    function test_D5_roundAndExtendedResetPerClaim() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.extendReview(id);
        for (uint256 i; i < 3; ++i) {
            vm.prank(verifier); core.requestRevision(id, 0);
            if (i < 2) _submit(id, worker, ev);
        }
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        _claim(id, worker2);
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(b.round, 0, "round reset");
        assertFalse(b.extended, "extended reset");
        assertEq(b.hardDeadline, _now() + 1 days + 3 * 2 days, "hardDeadline is per claim");
        _submit(id, worker2, ev2);
        vm.prank(verifier); core.extendReview(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        assertEq(_b(id).round, 1);
        _conserve();
    }

    // ------------------------------------------------------------------ C6 stored facts

    function test_C6_storedFacts() public {
        uint256 id = _post(100e6, 10e6);
        _claim(id, worker);
        vm.warp(_now() + 5 hours);
        _submit(id, worker, ev);
        uint256 t1 = _now();
        assertEq(core.submittedAt(id), t1);
        assertEq(core.roundOf(id), 0);
        assertEq(uint8(_b(id).resolvedBy), 0);
        vm.prank(verifier); core.settle(id, false, 0);
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
        assertEq(core.submittedAt(id), t1, "submittedAt survives verdict");
        vm.warp(_now() + 25 hours);
        core.finalizeReject(id);
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(b.feePaid, 0);
        assertFalse(b.reversed);
        assertEq(uint8(b.resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
    }

    // ------------------------------------------------------------------ C7 / §12.2 funder

    function test_C7_postFor_funderPays_posterIsAgent_allocationAndRefundToFunder() public {
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.funder = funder;
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        uint256 f0 = usdc.balanceOf(funder);
        uint256 a0 = usdc.balanceOf(agent);
        vm.prank(agent);
        uint256 id = core.postFor(p, dl, sig);
        assertEq(f0 - usdc.balanceOf(funder), 100e6, "funder pays");
        assertEq(usdc.balanceOf(agent), a0, "poster pays nothing");
        assertEq(_b(id).agent, agent);
        assertEq(_b(id).funder, funder);
        assertEq(core.fundNonce(funder), 1);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        assertGt(router.allocationOf(funder), 0, "allocation keys on funder");
        assertEq(router.allocationOf(agent), 0);

        // cancel and expiry refund the funder, and the poster may cancel too
        p.specHash = keccak256("2");
        sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        vm.prank(agent); uint256 id2 = core.postFor(p, dl, sig);
        uint256 f1 = usdc.balanceOf(funder);
        vm.prank(agent); core.cancel(id2);
        assertEq(usdc.balanceOf(funder) - f1, 100e6, "cancel pays funder");
        assertEq(usdc.balanceOf(agent), a0);
        p.specHash = keccak256("3");
        sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        vm.prank(agent); uint256 id3 = core.postFor(p, dl, sig);
        vm.prank(funder); core.cancel(id3);                    // funder may cancel
        assertEq(usdc.balanceOf(funder), f1 + 100e6, "post(-100) + cancel(+100)");
        _conserve(); _routerBacked();
    }

    function test_C7_postFor_sigGuards() public {
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.funder = funder;
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        // bound to the poster: another relayer can't use it
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postFor(p, dl, sig);
        // bound to the params (reward change)
        MADBountyCoreV2.Params memory q = _p(200e6, 20e6);
        q.funder = funder;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postFor(q, dl, sig);
        // bound to the deadline
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postFor(p, dl + 1, sig);
        // one use
        vm.prank(agent); core.postFor(p, dl, sig);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postFor(p, dl, sig);
        // expiry
        bytes memory late = _fundSig(fk, agent, core.paramsHash(p), dl);
        vm.warp(dl + 1);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.postFor(p, dl, late);
        // funder == caller or 0 must use post()
        MADBountyCoreV2.Params memory self = _p(10e6, 1e6);
        self.funder = agent;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postFor(self, _now() + 1, "");
        // post() with a foreign funder is refused
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.post(p);
        _conserve();
    }

    function test_C7_postFor_erc1271Funder() public {
        Wallet1271 w = new Wallet1271(funder);
        usdc.mint(address(w), 1_000e6); mintedUsdc += 1_000e6; tracked.push(address(w));
        vm.prank(funder); w.approve(address(usdc), address(core), type(uint256).max);
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.funder = address(w);
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _sign(fk, core.fundPostDigest(agent, core.paramsHash(p), core.fundNonce(address(w)), dl));
        vm.prank(agent); uint256 id = core.postFor(p, dl, sig);
        assertEq(_b(id).funder, address(w));
        assertEq(usdc.balanceOf(address(w)), 900e6);
        _conserve();
    }

    // ------------------------------------------------------------------ C8 verifier belongs to this core

    function test_C8_foreignCoreAdapter_reverts_ownAdapterGetsHook() public {
        ForeignAdapter fa = new ForeignAdapter();
        MADBountyCoreV2.Params memory p = _p(10e6, 1e6);
        p.verifier = address(fa);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(p);

        AdapterStub ad = new AdapterStub(address(core));
        p.verifier = address(ad);
        p.verifierInit = hex"c0ffee";
        uint256 id = _postP(p);
        assertEq(ad.lastId(), id);
        assertEq(ad.lastAgent(), agent);
        assertEq(ad.lastInit(), hex"c0ffee");
        _claimSubmit(id);
        ad.revise(id);
        _submit(id, worker, ev);
        ad.settle(id, true);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
        _conserve(); _routerBacked();
    }

    function test_onPostHook_cannotReenterCore() public {
        ReentrantAdapter ra = new ReentrantAdapter(address(core));
        MADBountyCoreV2.Params memory p = _p(10e6, 1e6);
        p.verifier = address(ra);
        p.verifierInit = hex"01";
        vm.prank(agent);
        vm.expectRevert();
        core.post(p);
        assertEq(core.nextId(), 1);
    }

    // ------------------------------------------------------------------ claims

    function test_claimAuthorizer_sigRequired_singleUse_deadline() public {
        MADBountyCoreV2.Params memory p = _p(10e6, 1e6);
        p.claimAuthorizer = authorizer;
        uint256 id = _postP(p);
        uint256 dl = _now() + 1 hours;
        bytes memory s = _claimSig(ak, id, worker, dl);
        bytes memory forged = _claimSig(0xBAD, id, worker, dl);
        vm.prank(worker2);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);        // bound to the worker
        core.claim(id, dl, s);
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.claim(id, dl, forged);
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        core.claim(id, 0, s);
        vm.prank(worker); core.claim(id, dl, s);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        uint256 dl2 = _now() + 1 hours;
        bytes memory s2 = _claimSig(ak, id, worker, dl2);        // fresh, valid authorisation
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);        // single use per (id, worker)
        core.claim(id, dl2, s2);
        bytes memory s3 = _claimSig(ak, id, worker2, dl2);
        vm.prank(worker2);
        core.claim(id, dl2, s3);                                  // another authorised worker can claim
        _conserve();
    }

    function test_claim_nonexistent_and_submitByStranger() public {
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.claim(999, 0, "");
        uint256 id = _post(10e6, 1e6);
        _claim(id, worker);
        vm.prank(worker2);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.claim(id, 0, "");
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.submit(id, ev);
        assertEq(usdc.balanceOf(address(_b(id).vault)), 11e6);
        _conserve();
    }

    // ------------------------------------------------------------------ C9 / §12.3 batch

    function _children(uint256 n, uint96 r) internal view returns (MADBountyCoreV2.Params[] memory cs) {
        cs = new MADBountyCoreV2.Params[](n);
        for (uint256 i; i < n; ++i) { cs[i] = _p(r, r / 10); cs[i].specHash = bytes32(i + 1); }
    }

    function test_C9_postBatch_oneTransferFrom_eachChildVaulted() public {
        MADBountyCoreV2.Params[] memory cs = _children(5, 10e6);
        cs[2].reward = 30e6; cs[2].deposit = 3e6;
        uint256 a0 = usdc.balanceOf(agent);
        vm.expectCall(address(usdc), abi.encodeWithSelector(MockUSDC.transferFrom.selector), 1);
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: keccak256("parent")}), cs);
        assertEq(a0 - usdc.balanceOf(agent), 70e6);
        MADBountyCoreV2.Parent memory par = core.getParent(pid);
        assertEq(par.funder, agent);
        assertEq(par.count, 5);
        assertEq(par.totalReward, 70e6);
        assertEq(par.specHash, keccak256("parent"));
        for (uint256 id = 1; id <= 5; ++id) {
            MADBountyCoreV2.Bounty memory b = _b(id);
            assertEq(b.parentId, pid);
            assertEq(b.funder, agent);
            assertEq(usdc.balanceOf(address(b.vault)), b.reward);
        }
        _conserve();
    }

    function test_C9_childrenSettleIndependently() public {
        MADBountyCoreV2.Params[] memory cs = _children(4, 10e6);
        cs[0].referrer = referrer; cs[1].referrer = referrer; cs[2].referrer = referrer; cs[3].referrer = referrer;
        vm.prank(agent);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        vm.prank(agent); core.cancel(1);
        _claimSubmit(2); vm.prank(verifier); core.settle(2, true, 0);
        _claim(3, worker2); _submit(3, worker2, ev); vm.prank(verifier); core.settle(3, false, 0);
        _claim(4, worker); 
        _conserve(); _routerBacked();
        vm.warp(_now() + 25 hours);
        core.finalizeReject(3);
        core.reclaimAbandoned(4);
        assertEq(uint8(_state(1)), uint8(MADBountyCoreV2.State.Cancelled));
        assertEq(uint8(_state(2)), uint8(MADBountyCoreV2.State.Paid));
        assertEq(uint8(_state(3)), uint8(MADBountyCoreV2.State.Burned));
        assertEq(uint8(_state(4)), uint8(MADBountyCoreV2.State.Open));
        assertEq(router.referralOwed(referrer), 50_000, "10% of the one paid child's fee");
        _conserve(); _routerBacked();
    }

    function test_C9_batchLimits_andMaxBatchGas() public {
        MADBountyCoreV2.Params[] memory none = new MADBountyCoreV2.Params[](0);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), none);
        MADBountyCoreV2.Params[] memory big = _children(151, 1e6);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), big);
        MADBountyCoreV2.Params[] memory max = _children(150, 1e6);
        vm.prank(agent);
        uint256 g0 = gasleft();
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), max);
        uint256 used = g0 - gasleft();
        console.log("postBatch(150) gas", used);
        assertEq(core.getParent(pid).count, 150);
        assertEq(core.nextId(), 151);
        _conserve();
    }

    function test_C9_batchHomogeneity() public {
        MADBountyCoreV2.Params[] memory cs = _children(3, 10e6);
        cs[1].referrer = referrer;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        cs = _children(3, 10e6);
        cs[2].funder = agent;                       // children[0].funder == 0, mixed funder field
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        cs = _children(3, 10e6);
        cs[0].funder = funder;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        _enableMad();
        cs = _children(3, 10e6);
        cs[1].asset = MADBountyCoreV2.Asset.MAD; cs[1].reward = 1_000e18; cs[1].deposit = 100e18;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        // a child carrying a parentId inside a batch
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), _children(1, 10e6));
        cs = _children(2, 10e6);
        cs[1].parentId = pid;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        // one bad child reverts the whole batch
        cs = _children(3, 10e6);
        cs[2].deposit = 1;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), cs);
        _conserve();
    }

    function test_C9_postBatchFor_funderSigned() public {
        MADBountyCoreV2.Params[] memory cs = _children(3, 10e6);
        for (uint256 i; i < 3; ++i) cs[i].funder = funder;
        MADBountyCoreV2.ParentSpec memory ps = MADBountyCoreV2.ParentSpec({specHash: keccak256("P")});
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _fundSig(fk, agent, core.batchHash(ps, cs), dl);
        MADBountyCoreV2.Params[] memory tampered = _children(3, 10e6);
        for (uint256 i; i < 3; ++i) tampered[i].funder = funder;
        tampered[1].reward = 20e6; tampered[1].deposit = 2e6;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, tampered, dl, sig);
        uint256 f0 = usdc.balanceOf(funder);
        vm.prank(agent);
        uint256 pid = core.postBatchFor(ps, cs, dl, sig);
        assertEq(f0 - usdc.balanceOf(funder), 30e6);
        assertEq(core.getParent(pid).funder, funder);
        assertEq(_b(2).funder, funder);
        assertEq(_b(2).agent, agent);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, cs, dl, sig);                     // nonce consumed
        _conserve();
    }

    function test_C9_attachChildViaPost_sameFunderOnly() public {
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), _children(2, 10e6));
        MADBountyCoreV2.Params memory p = _p(5e6, 1e6);
        p.parentId = pid;
        uint256 id = _postP(p);
        assertEq(_b(id).parentId, pid);
        assertEq(core.getParent(pid).count, 3);
        assertEq(core.getParent(pid).totalReward, 25e6);
        vm.prank(stranger);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        p.parentId = 77;                                        // nonexistent parent
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        _conserve();
    }

    /// §12.3: "Children are ordinary bounties with parentId set". The Posted event carries a parentId field;
    /// for batch children it must carry the parent, otherwise indexers (explorer/SDK) can't link them.
    function test_C9_batchChildPostedEventCarriesParentId() public {
        vm.recordLogs();
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), _children(2, 10e6));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256(
            "Posted(uint256,address,address,address,address,uint8,uint256,uint256,uint32,uint32,uint64,address,address,uint256,bytes32,bytes)");
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(core) || logs[i].topics[0] != topic) continue;
            (,,,,,,,,,, uint256 parentId,,) = abi.decode(logs[i].data,
                (address, address, uint8, uint256, uint256, uint32, uint32, uint64, address, address, uint256, bytes32, bytes));
            ++seen;
            assertEq(parentId, pid, "Posted.parentId for batch child");
        }
        assertEq(seen, 2);
    }

    // ------------------------------------------------------------------ C10 / G-3 MAD asset

    function test_C10_madAccept_feeBurned_noRouterCall() public {
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(0, 0);
        p.asset = MADBountyCoreV2.Asset.MAD; p.reward = 10_000e18; p.deposit = 1_000e18;
        uint256 id = _postP(p);
        uint256 s0 = mad.totalSupply();
        _claimSubmit(id);
        uint256 w0 = mad.balanceOf(worker);
        vm.recordLogs();
        vm.prank(verifier); core.settle(id, true, 0);
        (bool found,) = _feeRouted(vm.getRecordedLogs(), id);
        assertFalse(found, "no router call for MAD");
        assertEq(mad.balanceOf(worker) - w0, 10_500e18, "R - fee + D");
        assertEq(s0 - mad.totalSupply(), 500e18, "MAD fee 100% burned (supply)");
        assertEq(_b(id).feePaid, 500e18);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(router.gmvPaid(), 0);
        assertEq(mad.balanceOf(BURN), 0, "true burn, not a dead-address transfer");
        _conserve();
    }

    function test_C10_madReject_burnsRandD_abandonBurnsD() public {
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(0, 0);
        p.asset = MADBountyCoreV2.Asset.MAD; p.reward = 1_000e18; p.deposit = 100e18;
        uint256 id = _postP(p);
        uint256 s0 = mad.totalSupply();
        _claim(id, worker2);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        assertEq(s0 - mad.totalSupply(), 100e18);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, false, 0);
        vm.warp(_now() + 25 hours);
        core.finalizeReject(id);
        assertEq(s0 - mad.totalSupply(), 1_200e18);
        _conserve();
    }

    function test_G3_madCaps_andNoReferrer() public {
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(0, 0);
        p.asset = MADBountyCoreV2.Asset.MAD;
        p.reward = 500_000e18; p.deposit = 50_000e18;
        _postP(p);
        p.reward = 500_000e18 + 1; p.deposit = 50_001e18;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        p.reward = 1_000e18; p.deposit = 100e18 - 1;          // 10% floor in token units
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        p.deposit = 100e18; p.referrer = referrer;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        _conserve();
    }

    function test_C10_madBurnFails_owedThenRetryBurn() public {
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(0, 0);
        p.asset = MADBountyCoreV2.Asset.MAD; p.reward = 1_000e18; p.deposit = 100e18;
        uint256 id = _postP(p);
        _claimSubmit(id);
        mad.setBurnPaused(true);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(core.owed(id, BURN), 50e18);
        assertEq(core.owedTotal(id), 50e18);
        _conserve();
        vm.expectRevert(MADBountyCoreV2.TransferFailed.selector);
        core.retryBurn(id);
        mad.setBurnPaused(false);
        uint256 s0 = mad.totalSupply();
        core.retryBurn(id);
        assertEq(s0 - mad.totalSupply(), 50e18);
        assertEq(core.owedTotal(id), 0);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.retryBurn(id);
        _conserve();
    }

    // ------------------------------------------------------------------ C11 / §12.5 router hook

    function _probeCore() internal returns (ProbeRouter pr, MADBountyCoreV2 c) {
        pr = new ProbeRouter(address(usdc), address(genesis));
        c = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(pr)), feeAdmin, "", 0);
        pr.setCore(c);
        vm.prank(agent); usdc.approve(address(c), type(uint256).max);
        vm.prank(worker); usdc.approve(address(c), type(uint256).max);
    }

    function _probeFlow(MADBountyCoreV2 c) internal returns (uint256 id) {
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.referrer = referrer;
        vm.prank(agent); id = c.post(p);
        vm.prank(worker); c.claim(id, 0, "");
        vm.prank(worker); c.submit(id, ev);
    }

    /// §12.5: state → Paid + feePaid stored, money moved, then onFee; hook gets ≤ 200k gas.
    function test_C11_settlementOrder_and_gasCap() public {
        (ProbeRouter pr, MADBountyCoreV2 c) = _probeCore();
        uint256 id = _probeFlow(c);
        vm.recordLogs();
        vm.prank(verifier); c.settle(id, true, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 seenSig = keccak256("Seen(uint8,uint256,uint256,uint256,address,address,uint256,uint256)");
        uint256 hits;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(pr) || logs[i].topics[0] != seenSig) continue;
            ++hits;
            (uint8 st, uint256 fp, uint256 g, uint256 bal, address f, address r, uint256 fee, uint256 rw) =
                abi.decode(logs[i].data, (uint8, uint256, uint256, uint256, address, address, uint256, uint256));
            assertEq(st, uint8(MADBountyCoreV2.State.Paid), "Paid before hook");
            assertEq(fp, 5e6, "feePaid stored before hook");
            assertEq(bal, 5e6, "fee transferred before hook");
            assertEq(fee, 5e6);
            assertEq(rw, 100e6);
            assertEq(f, agent);
            assertEq(r, referrer);
            assertLe(g, 200_000, "gas cap");
        }
        assertEq(hits, 1, "hook called exactly once");
    }

    function test_C11_routerRevert_or_gasBomb_neverBlocksSettlement() public {
        (ProbeRouter pr, MADBountyCoreV2 c) = _probeCore();
        for (uint8 m = 1; m <= 2; ++m) {
            pr.setMode(m);
            uint256 id = _probeFlow(c);
            uint256 w0 = usdc.balanceOf(worker);
            vm.recordLogs();
            vm.prank(verifier); c.settle(id, true, 0);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            bool ok = true;
            for (uint256 i; i < logs.length; ++i) {
                if (logs[i].emitter == address(c) && logs[i].topics[0] == FEE_ROUTED_SIG) ok = abi.decode(logs[i].data, (bool));
            }
            assertFalse(ok, "FeeRouted(false)");
            assertEq(usdc.balanceOf(worker) - w0, 105e6);
            assertEq(uint8(c.stateOf(id)), uint8(MADBountyCoreV2.State.Paid));
        }
        assertEq(usdc.balanceOf(address(pr)), 10e6, "fee USDC still delivered to the router");
    }

    /// RT2 H-4: the caller's gas must never decide whether the fee is booked. Sweep the outer gas: every
    /// successful settlement must have booked the fee in the real router. Run with and without a referrer.
    function _h4Sweep(address ref) internal {
        // warm the router first (one booked fee from another funder) so this isolates the caller-gas question
        // from the separate cold-path cap issue covered by test_C11_realRouter_coldBookingFitsCap
        // (the first, no-referrer fee fits the cap; then the same funder+referrer pair is booked once so every
        // router slot this sweep touches is already non-zero)
        MADBountyCoreV2.Params memory w = _p(100e6, 10e6);
        for (uint256 k; k < (ref == address(0) ? 1 : 2); ++k) {
            w.referrer = k == 0 ? address(0) : ref;
            w.specHash = bytes32(k);
            uint256 wid = _postP(w);
            _claim(wid, worker2); _submit(wid, worker2, ev);
            vm.recordLogs();
            vm.prank(verifier); core.settle(wid, true, 0);
            (, bool booked) = _feeRouted(vm.getRecordedLogs(), wid);
            assertTrue(booked, "warm-up fee booked");
        }
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.referrer = ref;
        uint256 id = _postP(p);
        _claim(id, worker); _submit(id, worker, ev);
        vm.warp(_b(id).deadline + 1);
        uint256 successes;
        uint256 r0 = router.reserve() + router.payablesTotal();
        uint256 ref0 = ref == address(0) ? 0 : router.referralOwed(ref);
        for (uint256 g = 60_000; g <= 900_000; g += 7_000) {
            uint256 snap = vm.snapshotState();
            (bool ok,) = address(core).call{gas: g}(abi.encodeCall(core.payOnTimeout, (id)));
            if (ok) {
                ++successes;
                if (router.reserve() + router.payablesTotal() - r0 != 5e6) console.log("unbooked at outer gas", g);
                assertEq(router.reserve() + router.payablesTotal() - r0, 5e6, "booked whenever settlement succeeded");
                if (ref != address(0)) assertEq(router.referralOwed(ref) - ref0, 5e5);
            } else {
                assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Submitted), "atomic on failure");
            }
            vm.revertToState(snap);
        }
        assertGt(successes, 0, "sweep not vacuous");
    }

    function test_C11_H4_callerGasCannotSkipBooking_noReferrer() public { _h4Sweep(address(0)); }
    function test_C11_H4_callerGasCannotSkipBooking_withReferrer() public { _h4Sweep(referrer); }

    /// Diagnostic: measured FeeRouter.onFee cost on its cold paths vs core.ROUTER_GAS.
    function test_INFO_routerOnFeeGas() public {
        usdc.mint(address(router), 20e6); mintedUsdc += 20e6;
        vm.prank(address(core)); uint256 g = gasleft();
        router.onFee(901, agent, 5e6, 100e6, address(0));
        uint256 coldNoRef = g - gasleft();
        vm.prank(address(core)); g = gasleft();
        router.onFee(902, stranger, 5e6, 100e6, referrer);
        uint256 coldRef = g - gasleft();
        vm.prank(address(core)); g = gasleft();
        router.onFee(903, stranger, 5e6, 100e6, referrer);
        uint256 warmRef = g - gasleft();
        console.log("onFee cold funder, no referrer", coldNoRef);
        console.log("onFee cold funder, cold referrer", coldRef);
        console.log("onFee warm funder+referrer", warmRef);
        console.log("ROUTER_GAS", core.ROUTER_GAS());
    }

    /// The real FeeRouter's worst-case cold booking (fresh router, new funder, new referrer, >= $20 gate counter)
    /// must fit the 200k cap, otherwise the fee is delivered but silently unbooked (no allocation, no referral;
    /// only sync() can later sweep the USDC into the reserve).
    /// Cold router storage can push onFee above the spec's 200k cap (measured ~220k with a referrer). The fee
    /// USDC still arrives; the core records it in unbookedFee, sync() cannot sweep it, and bookFee books it in full.
    function test_C11_realRouter_coldBooking_recoverableViaBookFee() public {
        MADBountyCoreV2.Params memory p = _p(1_000e6, 100e6);
        p.referrer = referrer;
        uint256 id = _postP(p);
        _claimSubmit(id);
        vm.recordLogs();
        vm.prank(verifier); core.settle(id, true, 0);
        (bool found, bool ok) = _feeRouted(vm.getRecordedLogs(), id);
        assertTrue(found);
        assertFalse(ok, "cold hook exceeds the 200k cap (measured ~220k): this test must exercise recovery");
        {
            assertEq(core.unbookedFee(id), 50e6, "recorded unbooked");
            router.sync();
            assertEq(router.reserve(), 0, "sync must not sweep a pending fee");
            vm.prank(stranger); core.bookFee(id);
            assertEq(core.unbookedFee(id), 0);
            vm.expectRevert(MADBountyCoreV2.BadParam.selector);
            core.bookFee(id);
        }
        assertEq(router.externalFunders(), 1);
        assertEq(router.referralOwed(referrer), 5e6);
        assertGt(router.allocationOf(agent) + router.allocationOf(funder), 0, "allocation not lost");
        _routerBacked();
    }

    function test_C11_bookFee_revertingRouterStaysRetryable() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(core.unbookedFee(id), 0, "warm path books inline");
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.bookFee(id);
    }

    function test_C8_adapterOfThisCoreNeedsVerifierInit() public {
        CoreReporter rep = new CoreReporter(address(core));
        MADBountyCoreV2.Params memory p = _p(10e6, 1e6);
        p.verifier = address(rep);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
    }

    function test_C11_routerBlacklisted_feeOwed_retryFee_books() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        usdc.blacklist(address(router));
        uint256 w0 = usdc.balanceOf(worker);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(usdc.balanceOf(worker) - w0, 105e6, "worker unaffected");
        assertEq(core.owed(id, address(router)), 5e6);
        _conserve();
        vm.expectRevert(MADBountyCoreV2.TransferFailed.selector);
        core.retryFee(id);
        _unblacklist(address(router));
        vm.prank(stranger); core.retryFee(id);
        assertEq(router.reserve(), 5e6, "booked on retry");
        assertEq(core.owedTotal(id), 0);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.retryFee(id);
        _conserve(); _routerBacked();
    }

    // ------------------------------------------------------------------ C12 referral

    function test_C12_referral10pct_onlyIfNotFunder_onlyOnPaid() public {
        _warmRouter();
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.referrer = referrer;
        uint256 a = _postP(p);
        _claimSubmit(a);
        vm.prank(verifier); core.settle(a, true, 0);
        assertEq(router.referralOwed(referrer), 5e5, "10% of 5 USDC fee");

        p.referrer = agent;                                  // funder naming itself
        uint256 b2 = _postP(p);
        _claim(b2, worker2); _submit(b2, worker2, ev);
        vm.prank(verifier); core.settle(b2, true, 0);
        assertEq(router.referralOwed(agent), 0, "self-referral earns nothing");

        p.referrer = referrer;                               // rejected: no fee, no referral
        uint256 c3 = _postP(p);
        _claimSubmit(c3);
        vm.prank(verifier); core.settle(c3, false, 0);
        vm.warp(_now() + 25 hours);
        core.finalizeReject(c3);
        uint256 d4 = _postP(p);
        vm.prank(agent); core.cancel(d4);
        assertEq(router.referralOwed(referrer), 5e5);

        uint256 r0 = usdc.balanceOf(referrer);
        vm.prank(referrer); router.claimReferral();
        assertEq(usdc.balanceOf(referrer) - r0, 5e5);
        _conserve(); _routerBacked();
    }

    function test_C12_postFor_funderAsReferrer_earnsNothing() public {
        _warmRouter();
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.funder = funder; p.referrer = funder;
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        vm.prank(agent); uint256 id = core.postFor(p, dl, sig);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(router.referralOwed(funder), 0);
        _routerBacked();
    }

    function test_teamFunder_noAllocation() public {
        vm.prank(teamFunder); uint256 id = core.post(_p(100e6, 10e6));
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(router.allocationOf(teamFunder), 0);
        assertEq(router.reserve(), 5e6);
        _routerBacked();
    }

    // ------------------------------------------------------------------ owed / withdraw

    function test_owed_workerBlacklisted_withdrawLater() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        usdc.blacklist(worker);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(core.owed(id, worker), 105e6);
        assertEq(router.reserve(), 5e6, "fee still routed");
        _conserve();
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.TransferFailed.selector);
        core.withdraw(id);
        _unblacklist(worker);
        uint256 w0 = usdc.balanceOf(worker);
        vm.prank(worker); core.withdraw(id);
        assertEq(usdc.balanceOf(worker) - w0, 105e6);
        vm.prank(worker);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.withdraw(id);
        _conserve();
    }

    function test_owed_funderBlacklisted_onCancel() public {
        uint256 id = _post(10e6, 1e6);
        usdc.blacklist(agent);
        vm.prank(agent); core.cancel(id);
        assertEq(core.owed(id, agent), 10e6);
        _conserve();
        _unblacklist(agent);
        vm.prank(agent); core.withdraw(id);
        _conserve();
    }

    function test_owed_burnBlocked_retryBurn_and_BURNcannotWithdraw() public {
        uint256 id = _post(10e6, 1e6);
        _claim(id, worker);
        usdc.blacklist(BURN);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);                          // abandon burn fails -> owed while Open
        assertEq(core.owed(id, BURN), 1e6);
        _conserve();
        vm.prank(BURN);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.withdraw(id);
        _unblacklist(BURN);
        core.retryBurn(id);
        assertEq(usdc.balanceOf(BURN), 1e6);
        _conserve();
    }

    // ------------------------------------------------------------------ fuzz

    function testFuzz_acceptConservation(uint96 reward, uint16 depBps, uint16 feeBps_, bool viaTimeout) public {
        reward = uint96(bound(reward, 1e6, 1_000e6));
        uint256 d = bound(depBps, 1_000, 10_000);
        uint96 dep = uint96((uint256(reward) * d + 9_999) / 10_000);
        if (dep < core.minDeposit(reward)) dep = uint96(core.minDeposit(reward));
        if (dep > reward) dep = reward;
        feeBps_ = uint16(bound(feeBps_, 0, 500));
        if (feeBps_ < 500) { vm.prank(feeAdmin); core.lowerFee(feeBps_); }
        uint256 id = _post(reward, dep);
        _claimSubmit(id);
        uint256 w0 = usdc.balanceOf(worker);
        if (viaTimeout) { vm.warp(_b(id).deadline + 1); core.payOnTimeout(id); }
        else { vm.prank(verifier); core.settle(id, true, 0); }
        uint256 fee = uint256(reward) * feeBps_ / 10_000;
        assertEq(usdc.balanceOf(worker) - w0, uint256(reward) - fee + dep);
        assertEq(usdc.balanceOf(address(router)), fee);
        assertLe(fee * 10_000, uint256(reward) * 500, "fee <= 5%");
        _conserve(); _routerBacked();
    }

    function testFuzz_rejectBurnsExactly(uint96 reward, uint96 dep) public {
        reward = uint96(bound(reward, 1e6, 1_000e6));
        dep = uint96(bound(dep, core.minDeposit(reward), reward));
        uint256 id = _post(reward, dep);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, false, 0);
        vm.warp(_now() + 24 hours + 1);
        core.finalizeReject(id);
        assertEq(usdc.balanceOf(BURN), uint256(reward) + dep);
        _conserve(); _routerBacked();
    }

    // ------------------------------------------------------------------ util
    function _contains(bytes memory h, bytes memory n) internal pure returns (bool) {
        if (n.length > h.length) return false;
        for (uint256 i; i + n.length <= h.length; ++i) {
            bool m = true;
            for (uint256 j; j < n.length; ++j) if (h[i + j] != n[j]) { m = false; break; }
            if (m) return true;
        }
        return false;
    }
}

interface BountyVaultLike { function core() external view returns (address); }

// ============================================================================ invariant campaign

contract CoreV2Handler is Test {
    MADBountyCoreV2 core;
    FeeRouter router;
    MockUSDC usdc;
    address verifier;
    address[3] posters;
    address[3] workers;
    uint256[] ids;
    mapping(bytes32 => uint256) public ok;   // success counters per action
    uint256 public funderPaidAfterSubmit;    // must stay 0

    constructor(MADBountyCoreV2 c, FeeRouter r, MockUSDC u, address v, address[3] memory ps, address[3] memory ws) {
        core = c; router = r; usdc = u; verifier = v; posters = ps; workers = ws;
    }

    function idCount() external view returns (uint256) { return ids.length; }
    function _id(uint256 s) internal view returns (uint256) { return ids[s % ids.length]; }
    /// First id at or after a random start whose state is `want` (falls back to the random id).
    function _pick(uint256 s, MADBountyCoreV2.State want) internal view returns (uint256) {
        uint256 n = ids.length;
        for (uint256 k; k < n; ++k) {
            uint256 id = ids[(s % n + k) % n];
            if (core.stateOf(id) == want) return id;
        }
        return ids[s % n];
    }
    function _now() internal view returns (uint256) { return vm.getBlockTimestamp(); }

    function post(uint256 s, uint96 reward, uint16 depBps, bool withRef) external {
        reward = uint96(bound(reward, 1e6, 1_000e6));
        uint256 dep = bound(depBps, 1_000, 10_000) * reward / 10_000;
        if (dep < core.minDeposit(reward)) dep = core.minDeposit(reward);
        if (dep > reward) dep = reward;
        MADBountyCoreV2.Params memory p;
        p.verifier = verifier; p.reward = reward; p.deposit = uint96(dep);
        p.workWindow = 1 days; p.reviewWindow = 1 days; p.openUntil = uint64(_now() + 20 days);
        if (withRef) p.referrer = workers[2];
        address a = posters[s % 3];
        vm.prank(a);
        ids.push(core.post(p));
        ++ok["post"];
    }

    function claim(uint256 s, uint256 w) external {
        if (ids.length == 0) return;
        uint256 id = _pick(s, MADBountyCoreV2.State.Open);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state != MADBountyCoreV2.State.Open || _now() > b.openUntil) return;
        vm.prank(workers[w % 3]); core.claim(id, 0, "");
        ++ok["claim"];
    }

    function submit(uint256 s) external {
        if (ids.length == 0) return;
        uint256 id = _pick(s, MADBountyCoreV2.State.Claimed);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state != MADBountyCoreV2.State.Claimed || _now() > b.deadline) return;
        vm.prank(b.worker); core.submit(id, keccak256(abi.encode(id, _now())));
        ++ok["submit"];
    }

    function settle(uint256 s, uint8 mode) external {
        if (ids.length == 0) return;
        uint256 id = _pick(s, MADBountyCoreV2.State.Submitted);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state != MADBountyCoreV2.State.Submitted || _now() > b.deadline) return;
        mode = mode % 3;
        if (mode == 2) {
            if (b.round >= 3 || _now() + b.workWindow > b.hardDeadline) return;
            vm.prank(verifier); core.requestRevision(id, 0);
            ++ok["revise"];
        } else {
            vm.prank(verifier); core.settle(id, mode == 0, 0);
            ++ok[mode == 0 ? bytes32("accept") : bytes32("reject")];
        }
    }

    function reverseOrFinalize(uint256 s, bool rev) external {
        if (ids.length == 0) return;
        uint256 id = _pick(s, MADBountyCoreV2.State.Rejected);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state != MADBountyCoreV2.State.Rejected) return;
        if (_now() <= b.deadline) {
            if (!rev) return;
            vm.prank(verifier); core.reverse(id, 0);
            ++ok["reverse"];
        } else {
            core.finalizeReject(id);
            ++ok["finalize"];
        }
    }

    function timeout(uint256 s) external {
        if (ids.length == 0) return;
        uint256 id = _pick(s, s % 2 == 0 ? MADBountyCoreV2.State.Submitted : MADBountyCoreV2.State.Claimed);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state == MADBountyCoreV2.State.Submitted && _now() > b.deadline) {
            core.payOnTimeout(id); ++ok["timeout"];
        } else if (b.state == MADBountyCoreV2.State.Claimed && _now() > b.deadline) {
            core.reclaimAbandoned(id); ++ok["abandon"];
        }
    }

    function cancelOrExpire(uint256 s) external {
        if (ids.length == 0) return;
        uint256 id = _pick(s, MADBountyCoreV2.State.Open);
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state != MADBountyCoreV2.State.Open) return;
        uint256 f0 = usdc.balanceOf(b.funder);
        if (_now() > b.openUntil) {
            core.refundExpired(id); ++ok["expire"];
        } else {
            if (b.everSubmitted || s % 5 != 0) return;      // keep cancels rare so bounties progress
            vm.prank(b.agent); core.cancel(id); ++ok["cancel"];
        }
        if (b.everSubmitted && usdc.balanceOf(b.funder) != f0) ++funderPaidAfterSubmit;
    }

    function warp(uint256 dt) external {
        vm.warp(_now() + bound(dt, 1, 18 hours));
        ++ok["warp"];
    }
}

/// forge-config: default.invariant.runs = 48
/// forge-config: default.invariant.depth = 200
/// forge-config: default.invariant.fail-on-revert = true
contract CoreV2Invariant is StdInvariant, CoreV2Base {
    CoreV2Handler h;

    function setUp() public {
        vm.warp(1_000_000);
        _deploy();
        address[3] memory ps = [agent, funder, stranger];
        address[3] memory ws = [worker, worker2, teamFunder];
        _warmRouter();   // first-ever booking with a referrer exceeds ROUTER_GAS: covered by its own unit test
        h = new CoreV2Handler(core, router, usdc, verifier, ps, ws);
        targetContract(address(h));
    }

    function invariant_conservationPerVault_global() public view {
        _conserve();
        assertGe(usdc.balanceOf(address(router)), router.opsOwed() + router.payablesTotal() + router.reserve(),
            "router never under-backed");
        assertLe(core.feeBps(), 500);
        assertEq(h.funderPaidAfterSubmit(), 0, "funder paid after everSubmitted");
    }

    /// With the real router every USDC fee delivered must be booked (no unbooked residue for sync()).
    function invariant_everyDeliveredFeeBooked() public view {
        _routerBacked();
    }

    function afterInvariant() public view {
        console.log("ids", h.idCount(), "accept", h.ok("accept"));
        console.log("reject", h.ok("reject"), "revise", h.ok("revise"));
        console.log("timeout", h.ok("timeout"), "abandon", h.ok("abandon"));
        console.log("reverse", h.ok("reverse"), "finalize", h.ok("finalize"));
        console.log("cancel", h.ok("cancel"), "expire", h.ok("expire"));
        console.log("claim", h.ok("claim"), "submit", h.ok("submit"));
        assertGt(h.ok("post"), 0, "campaign not vacuous");
    }
}

/// Contract verifier that reports a core() but has no onPost (stands in for an adapter posted unconfigured).
contract CoreReporter {
    address public core;
    constructor(address c) { core = c; }
}
