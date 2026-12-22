// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MADBountyCoreV3} from "../src/v3/MADBountyCoreV3.sol";

// Opt-in: BASE_V3_RPC=https://mainnet.base.org forge test --match-contract ForkV3Delivery -vv
contract ForkV3Delivery is Test {
    IERC20 constant token = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    address poster = makeAddr("poster");
    address worker = makeAddr("worker");
    address fee = makeAddr("fee");
    MADBountyCoreV3 core;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_V3_RPC", string(""));
        vm.skip(bytes(rpc).length == 0);
        vm.createSelectFork(rpc, 73672461);
        assertEq(block.chainid, 8453);
        core = new MADBountyCoreV3(token, fee);
        deal(address(token), poster, 105e6);
        deal(address(token), worker, 100e6);
        vm.prank(poster);
        token.approve(address(core), 105e6);
        vm.prank(worker);
        token.approve(address(core), 100e6);
    }

    function test_mad() public {
        _run(MADBountyCoreV3.Mode.MAD, false);
    }

    function test_rule() public {
        _run(MADBountyCoreV3.Mode.VerifiedRule, false);
    }

    function test_judge() public {
        _run(MADBountyCoreV3.Mode.VerifiedJudge, false);
    }

    function test_mad_timeout() public {
        _run(MADBountyCoreV3.Mode.MAD, true);
    }

    function _run(MADBountyCoreV3.Mode mode, bool timeout) internal {
        bool rule = mode == MADBountyCoreV3.Mode.VerifiedRule;
        address judge = mode == MADBountyCoreV3.Mode.VerifiedJudge ? makeAddr("judge") : address(0);
        address caller = makeAddr("finalizer");
        bytes memory body = bytes("{\"sum\":42}");
        vm.prank(poster);
        uint256 id = core.post(
            MADBountyCoreV3.PostParams({
                mode: mode,
                judge: judge,
                reward: 100e6,
                tip: 5e6,
                workWindow: 1 days,
                reviewWindow: 1 days,
                openUntil: uint64(block.timestamp + 1 days),
                ruleCommitment: rule ? keccak256(body) : bytes32(0),
                spec: bytes('Return 19+23 as compact JSON with key "sum"')
            })
        );
        bytes32 terms = core.termsHashOf(id);
        if (judge != address(0)) {
            vm.prank(judge);
            core.acceptJudge(id, terms);
        }
        vm.prank(worker);
        core.claim(id, terms);
        assertEq(token.balanceOf(address(core)), 205e6);
        vm.recordLogs();
        vm.prank(worker);
        core.submit(id, 0, MADBountyCoreV3.Delivery(body, keccak256(body), "", ""));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(core) || logs[i].topics[0] != MADBountyCoreV3.Submitted.selector) continue;
            assertEq(uint256(logs[i].topics[1]), id);
            assertEq(address(uint160(uint256(logs[i].topics[2]))), worker);
            (, bytes32 evidence,, bytes memory delivered, bytes32 digest,,) =
                abi.decode(logs[i].data, (uint8, bytes32, uint64, bytes, bytes32, bytes, bytes));
            assertEq(delivered, bytes('{"sum":42}'));
            assertEq(digest, keccak256(delivered));
            assertEq(evidence, core.evidenceHashOf(id));
            found = true;
        }
        assertTrue(found);
        if (timeout) {
            bytes32 hash = core.evidenceHashOf(id);
            vm.warp(core.deadlineOf(id) + 1);
            vm.prank(caller);
            core.expireReview(id, 0, hash);
            assertTrue(core.outcomeOf(id) == MADBountyCoreV3.Outcome.TimeoutPaidWorker);
        } else if (!rule) {
            bytes32 hash = core.evidenceHashOf(id);
            vm.prank(judge == address(0) ? poster : judge);
            core.review(id, 0, hash, true, "Correct sum and JSON");
        }
        assertEq(token.balanceOf(worker), 0);
        assertEq(core.creditOf(id, worker), 195e6);
        core.withdrawFor(id, worker);
        core.withdrawFor(id, timeout ? caller : poster);
        core.withdrawFor(id, fee);
        assertEq(token.balanceOf(worker), 195e6);
        assertEq(token.balanceOf(poster), timeout ? 0 : 5e6);
        assertEq(token.balanceOf(caller), timeout ? 5e6 : 0);
        assertEq(token.balanceOf(fee), 5e6);
        assertEq(token.balanceOf(address(core)), 0);
    }
}

// Opt-in, same command as ForkV3Delivery: BASE_V3_RPC=https://mainnet.base.org forge test --match-contract ForkV3Delivery -vv
// Dead-address (BURN) sink withdrawals with exact balances and unchanged supply, judge silence,
// cooling-window boundaries and finalizer gas. Same pinned Base USDC fork, same constructor args.
contract ForkV3DeliverySink is Test {
    IERC20 constant token = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    address constant BURN = 0x000000000000000000000000000000000000dEaD;
    address poster = makeAddr("poster");
    address worker = makeAddr("worker");
    address fee = makeAddr("fee");
    MADBountyCoreV3 core;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_V3_RPC", string(""));
        vm.skip(bytes(rpc).length == 0);
        vm.createSelectFork(rpc, 73672461);
        assertEq(block.chainid, 8453);
        core = new MADBountyCoreV3(token, fee);
        deal(address(token), poster, 105e6);
        deal(address(token), worker, 100e6);
        vm.prank(poster);
        token.approve(address(core), 105e6);
        vm.prank(worker);
        token.approve(address(core), 100e6);
    }

    /// @dev Post R=100e6, T=5e6; optional judge consent; worker claims and submits an inline body.
    ///      Leaves the bounty in State.Submitted with R + T + D = 205e6 escrowed in core.
    function _postClaimSubmit(MADBountyCoreV3.Mode mode, address judge) internal returns (uint256 id) {
        bytes memory body = bytes('{"sum":42}');
        vm.prank(poster);
        id = core.post(
            MADBountyCoreV3.PostParams({
                mode: mode,
                judge: judge,
                reward: 100e6,
                tip: 5e6,
                workWindow: 1 days,
                reviewWindow: 1 days,
                openUntil: uint64(block.timestamp + 1 days),
                ruleCommitment: bytes32(0),
                spec: bytes('Return 19+23 as compact JSON with key "sum"')
            })
        );
        bytes32 terms = core.termsHashOf(id);
        if (judge != address(0)) {
            vm.prank(judge);
            core.acceptJudge(id, terms);
        }
        vm.prank(worker);
        core.claim(id, terms);
        vm.prank(worker);
        core.submit(id, 0, MADBountyCoreV3.Delivery(body, keccak256(body), "", ""));
        assertTrue(core.stateOf(id) == MADBountyCoreV3.State.Submitted);
        assertEq(token.balanceOf(address(core)), 205e6);
    }

    /// @dev MAD reject -> 24h cooling -> finalizeReject sinks R + D to the BURN pull credit.
    ///      Closing makes no token call; the separate withdrawFor(id, BURN) transfers exactly R + D
    ///      to the dead address and never changes totalSupply (a dead-address balance is not a burn).
    function test_mad_dead_address_withdrawal_exact() public {
        uint256 supplyBefore = token.totalSupply();
        uint256 burnBefore = token.balanceOf(BURN);
        address sweeper = makeAddr("sweeper");

        uint256 id = _postClaimSubmit(MADBountyCoreV3.Mode.MAD, address(0));
        bytes32 hash = core.evidenceHashOf(id);
        vm.prank(poster);
        core.review(id, 0, hash, false, "Wrong sum");

        // Reject only opens cooling: nothing sunk, nothing credited, no token moved.
        assertTrue(core.stateOf(id) == MADBountyCoreV3.State.Rejected);
        assertEq(core.sunkOf(id), 0);
        assertEq(core.creditOf(id, BURN), 0);
        assertEq(core.withdrawnOf(id), 0);
        assertEq(core.totalOutstanding(), 0);
        assertEq(token.balanceOf(address(core)), 205e6);
        assertEq(token.balanceOf(BURN), burnBefore);
        assertEq(token.totalSupply(), supplyBefore);

        vm.warp(uint256(core.getBounty(id).coolingUntil) + 1);
        core.finalizeReject(id); // permissionless; this test contract is the finalizer and earns T

        // Allocation only: credit fixed to BURN, tip credit to the caller, poster gets nothing back.
        assertTrue(core.stateOf(id) == MADBountyCoreV3.State.Closed);
        assertTrue(core.outcomeOf(id) == MADBountyCoreV3.Outcome.RejectedBurned);
        assertEq(core.sunkOf(id), 200e6);
        assertEq(core.creditOf(id, BURN), 200e6);
        assertEq(core.creditOf(id, poster), 0);
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, address(this)), 5e6);
        assertEq(core.creditedOf(id), 205e6);
        assertEq(core.totalOutstanding(), 205e6);
        assertEq(core.withdrawnOf(id), 0);
        // No token calls while closing: escrow, dead address and supply are untouched.
        assertEq(token.balanceOf(address(core)), 205e6);
        assertEq(token.balanceOf(BURN), burnBefore);
        assertEq(token.totalSupply(), supplyBefore);

        // Anyone may withdraw the credit, but only to the fixed beneficiary BURN.
        vm.prank(sweeper);
        core.withdrawFor(id, BURN);
        assertEq(token.balanceOf(BURN) - burnBefore, 200e6, "exact dead-address receipt");
        assertEq(token.balanceOf(BURN), burnBefore + 200e6);
        assertEq(token.totalSupply(), supplyBefore, "supply unchanged by dead-address transfer");
        assertEq(token.balanceOf(address(core)), 5e6);
        assertEq(core.withdrawnOf(id), 200e6);
        assertEq(core.creditOf(id, BURN), 0);
        assertEq(core.totalOutstanding(), 5e6);

        // A redirect attempt has no credit; only the caller's own tip remains withdrawable.
        vm.expectRevert(bytes("no credit"));
        core.withdrawFor(id, sweeper);
        vm.expectRevert(bytes("no credit"));
        core.withdrawFor(id, BURN);

        uint256 selfBefore = token.balanceOf(address(this));
        core.withdrawFor(id, address(this));
        assertEq(token.balanceOf(address(this)) - selfBefore, 5e6);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);
        assertEq(core.withdrawnOf(id), 205e6);
        assertEq(token.totalSupply(), supplyBefore, "supply unchanged by tip transfer");
        assertEq(token.balanceOf(poster), 0, "poster is not refunded on rejection");
    }

    /// @dev VerifiedJudge rejection is immediate: R + D sink at once, T returns to the poster,
    ///      and the BURN withdrawal still moves exactly R + D with supply unchanged.
    function test_judge_reject_dead_address_withdrawal_exact() public {
        uint256 supplyBefore = token.totalSupply();
        uint256 burnBefore = token.balanceOf(BURN);
        address judge = makeAddr("judge2");

        uint256 id = _postClaimSubmit(MADBountyCoreV3.Mode.VerifiedJudge, judge);
        bytes32 hash = core.evidenceHashOf(id);
        vm.prank(judge);
        core.review(id, 0, hash, false, "Not 42");

        assertTrue(core.outcomeOf(id) == MADBountyCoreV3.Outcome.RejectedBurned);
        assertEq(uint256(core.getBounty(id).coolingUntil), 0, "no cooling in VerifiedJudge");
        assertEq(core.sunkOf(id), 200e6);
        assertEq(core.creditOf(id, BURN), 200e6);
        assertEq(core.creditOf(id, poster), 5e6);
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, fee), 0);
        assertEq(token.balanceOf(address(core)), 205e6);
        assertEq(token.balanceOf(BURN), burnBefore);
        assertEq(token.totalSupply(), supplyBefore);

        // Nothing left to finalize or reverse after an immediate judge rejection.
        vm.expectRevert(bytes("state"));
        core.finalizeReject(id);
        vm.expectRevert(bytes("state"));
        vm.prank(poster);
        core.reverse(id, 0, hash, "Too late");

        core.withdrawFor(id, BURN);
        assertEq(token.balanceOf(BURN), burnBefore + 200e6);
        assertEq(token.totalSupply(), supplyBefore);
        core.withdrawFor(id, poster);
        assertEq(token.balanceOf(poster), 5e6);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);
    }

    /// @dev VerifiedJudge silence is unresolved: D returns to the worker, R sinks to the BURN
    ///      credit with no fee, the caller gets T, and the worker is never paid as verified.
    function test_judge_silence_unresolved() public {
        uint256 supplyBefore = token.totalSupply();
        uint256 burnBefore = token.balanceOf(BURN);
        address judge = makeAddr("judge3");
        address caller = makeAddr("caller3");

        uint256 id = _postClaimSubmit(MADBountyCoreV3.Mode.VerifiedJudge, judge);
        bytes32 hash = core.evidenceHashOf(id);
        uint64 deadline = core.deadlineOf(id);

        vm.warp(deadline);
        vm.expectRevert(bytes("not expired"));
        vm.prank(caller);
        core.expireReview(id, 0, hash);

        vm.warp(uint256(deadline) + 1);
        vm.prank(caller);
        core.expireReview(id, 0, hash);

        assertTrue(core.stateOf(id) == MADBountyCoreV3.State.Closed);
        assertTrue(core.outcomeOf(id) == MADBountyCoreV3.Outcome.Unresolved);
        assertEq(core.sunkOf(id), 100e6, "R sunk only");
        assertEq(core.creditOf(id, BURN), 100e6);
        assertEq(core.creditOf(id, worker), 100e6, "stake D returned");
        assertEq(core.creditOf(id, caller), 5e6);
        assertEq(core.creditOf(id, poster), 0);
        assertEq(core.creditOf(id, fee), 0, "no fee on silence");
        assertEq(core.withdrawnOf(id), 0);
        assertEq(token.balanceOf(address(core)), 205e6);
        assertEq(token.balanceOf(BURN), burnBefore);
        assertEq(token.totalSupply(), supplyBefore);

        vm.prank(caller);
        core.withdrawFor(id, BURN);
        assertEq(token.balanceOf(BURN) - burnBefore, 100e6);
        assertEq(token.totalSupply(), supplyBefore);
        core.withdrawFor(id, worker);
        core.withdrawFor(id, caller);
        assertEq(token.balanceOf(worker), 100e6, "worker got stake back, not R");
        assertEq(token.balanceOf(caller), 5e6);
        assertEq(token.balanceOf(fee), 0);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);
        assertEq(token.totalSupply(), supplyBefore);
    }

    /// @dev Cooling boundary, reverse side: the poster may reverse at exactly coolingUntil (inclusive)
    ///      and the reversal pays as accepted, returning T to the poster. A non-poster can never reverse.
    function test_cooling_reverse_inclusive() public {
        uint256 supplyBefore = token.totalSupply();
        uint256 id = _postClaimSubmit(MADBountyCoreV3.Mode.MAD, address(0));
        bytes32 hash = core.evidenceHashOf(id);
        vm.prank(poster);
        core.review(id, 0, hash, false, "Wrong");
        uint256 coolingUntil = uint256(core.getBounty(id).coolingUntil);
        assertEq(coolingUntil, block.timestamp + 24 hours);

        vm.warp(coolingUntil);
        vm.expectRevert(bytes("poster"));
        core.reverse(id, 0, hash, "Not poster");
        vm.prank(poster);
        core.reverse(id, 0, hash, "Reconsidered at the boundary");

        assertTrue(core.outcomeOf(id) == MADBountyCoreV3.Outcome.ReversedAccepted);
        assertEq(core.sunkOf(id), 0);
        assertEq(core.creditOf(id, BURN), 0);
        assertEq(core.creditOf(id, worker), 195e6);
        assertEq(core.creditOf(id, fee), 5e6);
        assertEq(core.creditOf(id, poster), 5e6, "T returned to poster");
        assertEq(core.totalOutstanding(), 205e6);
        assertEq(token.balanceOf(address(core)), 205e6);

        core.withdrawFor(id, worker);
        core.withdrawFor(id, fee);
        core.withdrawFor(id, poster);
        assertEq(token.balanceOf(worker), 195e6);
        assertEq(token.balanceOf(fee), 5e6);
        assertEq(token.balanceOf(poster), 5e6);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);
        assertEq(token.totalSupply(), supplyBefore);
    }

    /// @dev Cooling boundary, finalize side: finalizeReject is strict. At coolingUntil it reverts
    ///      "cooling"; one second later reverse reverts "cooled" and finalizeReject sinks R + D
    ///      to the BURN credit, withdrawable to BURN exactly.
    function test_cooling_finalize_strict() public {
        uint256 supplyBefore = token.totalSupply();
        uint256 burnBefore = token.balanceOf(BURN);
        uint256 id = _postClaimSubmit(MADBountyCoreV3.Mode.MAD, address(0));
        bytes32 hash = core.evidenceHashOf(id);
        vm.prank(poster);
        core.review(id, 0, hash, false, "Wrong");
        uint256 coolingUntil = uint256(core.getBounty(id).coolingUntil);

        vm.warp(coolingUntil);
        vm.expectRevert(bytes("cooling"));
        core.finalizeReject(id);

        vm.warp(coolingUntil + 1);
        vm.expectRevert(bytes("cooled"));
        vm.prank(poster);
        core.reverse(id, 0, hash, "Too late");
        core.finalizeReject(id);

        assertTrue(core.outcomeOf(id) == MADBountyCoreV3.Outcome.RejectedBurned);
        assertEq(core.sunkOf(id), 200e6);
        assertEq(core.creditOf(id, BURN), 200e6);
        assertEq(core.creditOf(id, poster), 0, "poster not refunded, not even T");
        assertEq(core.creditOf(id, address(this)), 5e6, "T to the finalizer");
        assertEq(token.balanceOf(address(core)), 205e6);
        assertEq(token.balanceOf(BURN), burnBefore);
        assertEq(token.totalSupply(), supplyBefore);

        core.withdrawFor(id, BURN);
        assertEq(token.balanceOf(BURN) - burnBefore, 200e6);
        assertEq(token.balanceOf(BURN), burnBefore + 200e6);
        assertEq(token.totalSupply(), supplyBefore);
        assertEq(core.totalOutstanding(), 5e6);
    }

    /// @dev Gas measurement for the permissionless finalizer: one close (finalizeReject) and one
    ///      withdrawFor(id, BURN), each the first storage touch of its slots in that transaction.
    ///      Logged numbers are the evidence reported in docs/v3/FORK.md. Excludes the 21,000
    ///      intrinsic tx cost, calldata bytes beyond the selector, and the Base L1 data fee.
    function test_gas_finalize_and_withdraw() public {
        uint256 id = _postClaimSubmit(MADBountyCoreV3.Mode.MAD, address(0));
        bytes32 hash = core.evidenceHashOf(id);
        vm.prank(poster);
        core.review(id, 0, hash, false, "Wrong");
        vm.warp(uint256(core.getBounty(id).coolingUntil) + 1);

        uint256 g0 = gasleft();
        core.finalizeReject(id);
        uint256 closeGas = g0 - gasleft();

        uint256 w0 = gasleft();
        core.withdrawFor(id, BURN);
        uint256 withdrawGas = w0 - gasleft();

        emit log_named_uint("finalizeReject gas", closeGas);
        emit log_named_uint("withdrawFor BURN gas", withdrawGas);

        assertGt(closeGas, 0);
        assertLt(closeGas, 250_000);
        assertGt(withdrawGas, 0);
        assertLt(withdrawGas, 200_000);
    }
}
