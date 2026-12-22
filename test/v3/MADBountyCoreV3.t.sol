// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MADBountyCoreV3} from "../../src/v3/MADBountyCoreV3.sol";

contract MockTokenV3 {
    string public name = "Mock";
    string public symbol = "MOCK";
    uint8 public decimals = 6;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    bool public burnEnabled;
    bool public feeOnTransfer;
    bool public frozen; // when true every token call reverts: proves close paths make no token calls
    mapping(address => bool) public blocked;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
        totalSupply += a;
    }

    function setBurnEnabled(bool v) external {
        burnEnabled = v;
    }

    function setFeeOnTransfer(bool v) external {
        feeOnTransfer = v;
    }

    function setFrozen(bool v) external {
        frozen = v;
    }

    function setBlocked(address who, bool v) external {
        blocked[who] = v;
    }

    function approve(address spender, uint256 a) external returns (bool) {
        allowance[msg.sender][spender] = a;
        return true;
    }

    function transfer(address to, uint256 a) public returns (bool) {
        require(!frozen, "frozen");
        require(!blocked[msg.sender] && !blocked[to], "blocked");
        _move(msg.sender, to, a);
        return true;
    }

    function transferFrom(address from, address to, uint256 a) public returns (bool) {
        require(!frozen, "frozen");
        require(!blocked[from] && !blocked[to], "blocked");
        uint256 al = allowance[from][msg.sender];
        require(al >= a, "allowance");
        if (al != type(uint256).max) allowance[from][msg.sender] = al - a;
        _move(from, to, a);
        return true;
    }

    function _move(address from, address to, uint256 a) internal {
        require(balanceOf[from] >= a, "balance");
        if (feeOnTransfer && a > 1) {
            uint256 fee = a / 100;
            balanceOf[from] -= a;
            balanceOf[to] += a - fee;
            totalSupply -= fee;
        } else {
            balanceOf[from] -= a;
            balanceOf[to] += a;
        }
    }

    function burn(uint256 a) external {
        require(!frozen, "frozen");
        require(burnEnabled, "burn disabled");
        require(balanceOf[msg.sender] >= a, "balance");
        balanceOf[msg.sender] -= a;
        totalSupply -= a;
    }
}

contract MADBountyCoreV3Test is Test {
    uint256 constant R = 100e6;
    uint256 constant T = 5e6; // exactly floor(R/20)

    MockTokenV3 token;
    MADBountyCoreV3 core;

    address poster = address(0xA11CE);
    address worker = address(0xB0B);
    address judge = address(0xCAFE);
    address feeRecipient = address(0xFEE);
    address stranger = address(0x5157);
    address BURN = 0x000000000000000000000000000000000000dEaD;

    function setUp() public {
        token = new MockTokenV3();
        core = new MADBountyCoreV3(IERC20(address(token)), feeRecipient);
        token.mint(poster, 1e36);
        token.mint(worker, 1e36);
        token.mint(judge, 1e36);
        token.mint(feeRecipient, 1e36);
        token.mint(stranger, 1e36);
    }

    // ------------------------------------------------------------------ helpers

    function _post(
        MADBountyCoreV3.Mode mode,
        address j,
        uint96 reward,
        uint96 tip,
        uint32 workW,
        uint32 reviewW,
        uint64 openUntil,
        bytes32 commit
    ) internal returns (uint256 id) {
        vm.prank(poster);
        token.approve(address(core), uint256(reward) + tip);
        vm.prank(poster);
        id = core.post(
            MADBountyCoreV3.PostParams({
                mode: mode,
                judge: j,
                reward: reward,
                tip: tip,
                workWindow: workW,
                reviewWindow: reviewW,
                openUntil: openUntil,
                ruleCommitment: commit,
                spec: bytes("spec-v3")
            })
        );
    }

    function _postDefault(uint96 reward, uint96 tip) internal returns (uint256 id) {
        return _post(
            MADBountyCoreV3.Mode.MAD,
            address(0),
            reward,
            tip,
            1 days,
            1 days,
            uint64(block.timestamp + 1 days),
            bytes32(0)
        );
    }

    function _postJudge(uint96 reward, uint96 tip) internal returns (uint256 id) {
        return _post(
            MADBountyCoreV3.Mode.VerifiedJudge,
            judge,
            reward,
            tip,
            1 days,
            1 days,
            uint64(block.timestamp + 1 days),
            bytes32(0)
        );
    }

    function _postRule(bytes32 commit, uint96 reward, uint96 tip) internal returns (uint256 id) {
        return _post(
            MADBountyCoreV3.Mode.VerifiedRule,
            address(0),
            reward,
            tip,
            1 days,
            1 days,
            uint64(block.timestamp + 1 days),
            commit
        );
    }

    function _claim(uint256 id) internal {
        if (core.modeOf(id) == MADBountyCoreV3.Mode.VerifiedJudge && !core.judgeAcceptedOf(id)) {
            bytes32 th = core.termsHashOf(id);
            vm.prank(judge);
            core.acceptJudge(id, th);
        }
        uint256 r = core.getBounty(id).reward;
        bytes32 terms = core.termsHashOf(id);
        vm.startPrank(worker);
        token.approve(address(core), r);
        core.claim(id, terms);
        vm.stopPrank();
    }

    /// @dev Inline delivery: the body digest is bound to the actual inline body.
    function _delivery(bytes memory body) internal pure returns (MADBountyCoreV3.Delivery memory) {
        return MADBountyCoreV3.Delivery({
            body: body,
            artifactDigest: body.length > 0 ? keccak256(body) : bytes32(uint256(1)),
            ref: bytes(""),
            encRef: bytes("")
        });
    }

    function _submit(uint256 id, bytes memory body) internal returns (bytes32 eh) {
        uint8 round = core.roundOf(id);
        vm.prank(worker);
        core.submit(id, round, _delivery(body));
        eh = core.evidenceHashOf(id);
    }

    function _accept(uint256 id, bytes memory feedback) internal {
        bytes32 eh = core.evidenceHashOf(id);
        uint8 r = core.roundOf(id);
        vm.prank(poster);
        core.review(id, r, eh, true, feedback);
    }

    function _withdrawAll(uint256 id, address[4] memory who) internal {
        for (uint256 i = 0; i < who.length; i++) {
            if (who[i] != address(0) && core.creditOf(id, who[i]) > 0) {
                vm.prank(stranger);
                core.withdrawFor(id, who[i]);
            }
        }
    }

    // ------------------------------------------------------------------ posting / cancel / expire

    function test_credits_isolated_per_bounty_and_zero_beneficiary_rejected() public {
        uint256 id1 = _postDefault(uint96(R), uint96(T));
        uint256 id2 = _postDefault(uint96(R), uint96(T));
        vm.prank(poster);
        core.cancel(id1);
        vm.prank(poster);
        core.cancel(id2);
        assertEq(token.balanceOf(address(core)), 2 * (R + T));

        vm.prank(stranger);
        vm.expectRevert(bytes("beneficiary"));
        core.withdrawFor(id1, address(0));

        vm.prank(stranger);
        vm.expectRevert(bytes("beneficiary"));
        core.withdrawFor(id1, address(core));

        vm.prank(stranger);
        core.withdrawFor(id1, poster);
        assertEq(core.creditOf(id1, poster), 0);
        assertEq(core.creditOf(id2, poster), R + T);
        assertEq(core.totalOutstanding(), R + T);
        assertEq(token.balanceOf(address(core)), R + T);
    }

    function test_metadata() public view {
        assertEq(core.VERSION(), "3.0.0");
        assertEq(address(core.TOKEN()), address(token));
        assertEq(core.FEE_RECIPIENT(), feeRecipient);
        assertEq(core.feeOn(1), 0);
        assertEq(core.feeOn(19), 0);
        assertEq(core.feeOn(20), 1);
        assertEq(core.feeOn(100), 5);
    }

    function test_post_cancel_and_permissionless_withdraw() public {
        uint256 beforePoster = token.balanceOf(poster);
        uint256 id = _postDefault(uint96(R), uint96(T));
        assertEq(id, 1);
        assertEq(token.balanceOf(address(core)), R + T);
        assertEq(token.balanceOf(poster), beforePoster - R - T);
        assertEq(core.nextId(), 1);

        MADBountyCoreV3.Bounty memory b = core.getBounty(id);
        assertEq(b.poster, poster);
        assertEq(b.reward, R);
        assertEq(b.tip, T);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Open));
        assertEq(core.specHashOf(id), keccak256("spec-v3"));
        assertEq(b.openUntil, block.timestamp + 1 days);

        uint64 openUntil = b.openUntil;
        vm.warp(openUntil); // inclusive action deadline
        vm.prank(poster);
        core.cancel(id);

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.Cancelled));
        assertEq(core.creditOf(id, poster), R + T);
        assertEq(core.creditedOf(id), R + T);
        assertEq(core.totalOutstanding(), R + T);
        assertEq(token.balanceOf(address(core)), R + T); // credit, not pushed

        uint256 before = token.balanceOf(poster);
        vm.prank(stranger);
        core.withdrawFor(id, poster); // permissionless, fixed beneficiary
        assertEq(token.balanceOf(poster), before + R + T);
        assertEq(token.balanceOf(stranger), 1e36); // caller never receives funds
        assertEq(core.totalOutstanding(), 0);
        assertEq(core.withdrawnOf(id), R + T);
        assertEq(token.balanceOf(address(core)), 0);

        vm.expectRevert(bytes("no credit"));
        vm.prank(poster);
        core.withdraw(id);
        vm.expectRevert(bytes("no credit"));
        vm.prank(stranger);
        core.withdrawFor(id, poster);
    }

    function test_cancel_after_deadline_reverts_and_expire_pays_caller_tip() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        uint64 openUntil = core.getBounty(id).openUntil;
        vm.warp(openUntil + 1); // strict expiry
        vm.prank(poster);
        vm.expectRevert(bytes("expired"));
        core.cancel(id);

        vm.prank(stranger);
        core.expireOpen(id);
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.ExpiredOpen));
        assertEq(core.creditOf(id, poster), R);
        assertEq(core.creditOf(id, stranger), T);
        assertEq(core.creditOf(id, poster) + core.creditOf(id, stranger), R + T);
        assertEq(core.sunkOf(id), 0);

        vm.expectRevert(bytes("state"));
        vm.prank(stranger);
        core.expireOpen(id);
    }

    function test_expireOpen_at_deadline_reverts() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        vm.warp(core.getBounty(id).openUntil);
        vm.expectRevert(bytes("not expired"));
        core.expireOpen(id);
    }

    function test_post_validation_boundaries_and_tip_cap() public {
        uint64 ts = uint64(block.timestamp);
        bytes32 zero = bytes32(0);

        vm.startPrank(poster);
        token.approve(address(core), type(uint256).max);

        // reward
        vm.expectRevert(bytes("reward"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 0, 1, 1 days, 1 days, ts + 1, zero, "s"));
        // tip: strictly positive and at most floor(R/20)
        vm.expectRevert(bytes("tip"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 0, 1 days, 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("tip"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 6, 1 days, 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("tip"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 19, 1, 1 days, 1 days, ts + 1, zero, "s"));
        // windows (valid reward/tip so only the window check can fire)
        vm.expectRevert(bytes("work window"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, uint32(24 hours - 1), 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("work window"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, uint32(30 days + 1), 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("review window"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, uint32(24 hours - 1), ts + 1, zero, "s"));
        vm.expectRevert(bytes("review window"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, uint32(30 days + 1), ts + 1, zero, "s"));
        // open deadline
        vm.expectRevert(bytes("open deadline"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, 1 days, ts, zero, "s"));
        vm.expectRevert(bytes("open too far"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, 1 days, ts + 30 days + 1, zero, "s"));
        // spec
        vm.expectRevert(bytes("spec"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, 1 days, ts + 1, zero, ""));
        bytes memory big = new bytes(core.MAX_SPEC_BYTES() + 1);
        vm.expectRevert(bytes("spec"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, 1 days, ts + 1, zero, big));
        // judge rules
        vm.expectRevert(bytes("judge"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, judge, 100, 1, 1 days, 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("judge"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.VerifiedJudge, address(0), 100, 1, 1 days, 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("judge"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.VerifiedJudge, poster, 100, 1, 1 days, 1 days, ts + 1, zero, "s"));
        vm.expectRevert(bytes("judge"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.VerifiedJudge, feeRecipient, 100, 1, 1 days, 1 days, ts + 1, zero, "s"));
        // commitment
        vm.expectRevert(bytes("commitment"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.MAD, address(0), 100, 1, 1 days, 1 days, ts + 1, keccak256("x"), "s"));
        vm.expectRevert(bytes("commitment"));
        core.post(MADBountyCoreV3.PostParams(MADBountyCoreV3.Mode.VerifiedRule, address(0), 100, 1, 1 days, 1 days, ts + 1, zero, "s"));
        vm.stopPrank();

        // exact tip cap boundary accepted: floor(20/20) = 1 and floor(100/20) = 5
        uint256 id20 = _post(MADBountyCoreV3.Mode.MAD, address(0), 20, 1, 1 days, 1 days, ts + 1, zero);
        assertEq(id20, 1);
        uint256 id100 = _post(MADBountyCoreV3.Mode.MAD, address(0), 100, 5, 1 days, 1 days, ts + 1, zero);
        assertEq(id100, 2);

        // exact max boundaries accepted
        uint256 id = _post(
            MADBountyCoreV3.Mode.VerifiedJudge,
            judge,
            20,
            1,
            core.MIN_WINDOW(),
            core.MAX_WINDOW(),
            ts + uint64(core.MAX_OPEN()),
            zero
        );
        assertEq(id, 3);
        assertEq(core.deadlineOf(id), ts + 30 days);
    }

    // ------------------------------------------------------------------ claim

    function test_claim_boundary_and_party_separation() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);

        // poster cannot claim
        vm.prank(poster);
        vm.expectRevert(bytes("worker"));
        core.claim(id, th);
        // fee recipient cannot claim
        vm.prank(feeRecipient);
        vm.expectRevert(bytes("worker"));
        core.claim(id, th);
        // stranger (valid worker) cannot claim after deadline
        vm.warp(core.getBounty(id).openUntil + 1);
        vm.prank(stranger);
        vm.expectRevert(bytes("expired"));
        core.claim(id, th);
    }

    function test_claim_requires_exact_terms_hash() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);
        vm.prank(worker);
        token.approve(address(core), R);
        vm.prank(worker);
        vm.expectRevert(bytes("terms"));
        core.claim(id, bytes32(uint256(th) ^ 1));

        // judge mode also binds terms on claim
        uint256 jid = _postJudge(uint96(R), uint96(T));
        bytes32 jth = core.termsHashOf(jid);
        vm.prank(judge);
        core.acceptJudge(jid, jth);
        vm.prank(worker);
        token.approve(address(core), R);
        vm.prank(worker);
        vm.expectRevert(bytes("terms"));
        core.claim(jid, bytes32(0));
        vm.prank(worker);
        core.claim(jid, jth);
        assertEq(core.getBounty(jid).worker, worker);
    }

    function test_claim_at_deadline_inclusive_and_stake_exact() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        vm.warp(core.getBounty(id).openUntil);
        uint256 beforeCore = token.balanceOf(address(core));
        uint256 beforeWorker = token.balanceOf(worker);
        _claim(id);
        assertEq(token.balanceOf(address(core)), beforeCore + R);
        assertEq(token.balanceOf(worker), beforeWorker - R);
        MADBountyCoreV3.Bounty memory b = core.getBounty(id);
        assertEq(uint8(b.state), uint8(MADBountyCoreV3.State.Claimed));
        assertEq(b.worker, worker);
        assertEq(b.deadline, block.timestamp + 1 days);
        assertEq(b.round, 0);
    }

    function test_judge_must_explicitly_accept_exact_terms_before_claim() public {
        uint256 id = _postJudge(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);
        vm.startPrank(worker);
        token.approve(address(core), R);
        vm.expectRevert(bytes("consent"));
        core.claim(id, th);
        vm.stopPrank();

        // wrong terms hash
        vm.prank(judge);
        vm.expectRevert(bytes("terms"));
        core.acceptJudge(id, bytes32(uint256(th) ^ 1));
        // only the named judge
        vm.prank(stranger);
        vm.expectRevert(bytes("judge"));
        core.acceptJudge(id, th);
        // MAD bounties have no judge acceptance path
        uint256 madId = _postDefault(uint96(R), uint96(T));
        bytes32 madTerms = core.termsHashOf(madId);
        vm.prank(judge);
        vm.expectRevert(bytes("mode"));
        core.acceptJudge(madId, madTerms);

        vm.prank(judge);
        core.acceptJudge(id, th);
        assertTrue(core.judgeAcceptedOf(id));
        vm.prank(judge);
        vm.expectRevert(bytes("accepted"));
        core.acceptJudge(id, th);

        // after acceptance the worker can claim
        _claim(id);
        assertEq(core.getBounty(id).worker, worker);
    }

    function test_judge_cannot_accept_after_claim_or_expiry() public {
        uint256 id = _postJudge(uint96(R), uint96(T));
        vm.warp(core.getBounty(id).openUntil + 1);
        bytes32 th = core.termsHashOf(id);
        vm.prank(judge);
        vm.expectRevert(bytes("state"));
        core.acceptJudge(id, th);
    }

    function test_judge_cannot_be_worker() public {
        uint256 id = _postJudge(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);
        vm.prank(judge);
        token.approve(address(core), R);
        vm.prank(judge);
        vm.expectRevert(bytes("worker"));
        core.claim(id, th);
    }

    // ------------------------------------------------------------------ MAD accept

    function test_mad_accept_full_flow_exact_amounts() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
        assertEq(core.roundOf(id), 0);

        MADBountyCoreV3.Delivery memory d = _delivery("body");
        bytes32 expected = keccak256(
            abi.encode(
                block.chainid,
                address(core),
                id,
                worker,
                uint8(0),
                d.body,
                d.artifactDigest,
                d.ref,
                d.encRef
            )
        );
        assertEq(eh, expected);

        uint64 deadline = core.deadlineOf(id);
        vm.warp(deadline); // inclusive review deadline

        // stale decision guards
        vm.prank(poster);
        vm.expectRevert(bytes("stale"));
        core.review(id, 0, bytes32(uint256(1)), true, "ok");
        vm.prank(poster);
        vm.expectRevert(bytes("stale"));
        core.review(id, 1, eh, true, "ok");
        // wrong actor
        vm.prank(worker);
        vm.expectRevert(bytes("poster"));
        core.review(id, 0, eh, true, "ok");

        vm.prank(poster);
        core.review(id, 0, eh, true, "ok");

        uint256 fee = R / 20;
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.Accepted));
        assertEq(core.creditOf(id, worker), 2 * R - fee);
        assertEq(core.creditOf(id, feeRecipient), fee);
        assertEq(core.creditOf(id, poster), T);
        assertEq(core.creditOf(id, worker) + core.creditOf(id, feeRecipient) + core.creditOf(id, poster), 2 * R + T);
        assertEq(core.creditedOf(id), 2 * R + T);
        assertEq(core.sunkOf(id), 0);
        assertEq(core.totalOutstanding(), 2 * R + T);

        // no double close
        vm.prank(poster);
        vm.expectRevert(bytes("state"));
        core.review(id, 0, eh, true, "ok");

        address[4] memory who = [poster, worker, feeRecipient, judge];
        _withdrawAll(id, who);
        assertEq(core.totalOutstanding(), 0);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.withdrawnOf(id), 2 * R + T);
    }

    function test_review_at_deadline_plus_one_reverts() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        vm.warp(core.deadlineOf(id) + 1);
        vm.prank(poster);
        vm.expectRevert(bytes("expired"));
        core.review(id, 0, eh, true, "ok");
    }

    // ------------------------------------------------------------------ submit round binding

    function test_submit_binds_expected_round() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        MADBountyCoreV3.Delivery memory d = _delivery("v0");
        vm.prank(worker);
        vm.expectRevert(bytes("stale round"));
        core.submit(id, 1, d);
        vm.prank(worker);
        core.submit(id, 0, d);

        bytes32 eh0 = core.evidenceHashOf(id);
        vm.prank(poster);
        core.revise(id, 0, eh0, "fix");

        // the old round number is now stale, the new one is required
        vm.prank(worker);
        vm.expectRevert(bytes("stale round"));
        core.submit(id, 0, _delivery("v1"));
        vm.prank(worker);
        core.submit(id, 1, _delivery("v1"));
        assertEq(core.roundOf(id), 1);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
    }

    // ------------------------------------------------------------------ MAD reject / cooling / reversal

    function test_mad_reject_cooling_and_reverse_at_boundary() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        vm.warp(block.timestamp + 1 hours);
        vm.prank(poster);
        core.review(id, 0, eh, false, "no");

        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Rejected));
        uint64 cool = core.getBounty(id).coolingUntil;
        assertEq(cool, block.timestamp + 24 hours);
        // nothing is credited while cooling; tip stays escrowed until the close
        assertEq(core.creditOf(id, poster), 0);
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, feeRecipient), 0);
        assertEq(core.creditedOf(id), 0);

        // cannot finalize at the boundary (strict expiry)
        vm.warp(cool);
        vm.expectRevert(bytes("cooling"));
        core.finalizeReject(id);

        // reversal allowed at the boundary (inclusive)
        vm.prank(poster);
        core.reverse(id, 0, eh, "reversed");

        uint256 fee = R / 20;
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.ReversedAccepted));
        assertEq(core.creditOf(id, worker), 2 * R - fee);
        assertEq(core.creditOf(id, feeRecipient), fee);
        assertEq(core.creditOf(id, poster), T); // no duplicate tip
        assertEq(core.creditedOf(id), 2 * R + T);

        vm.prank(poster);
        vm.expectRevert(bytes("state"));
        core.reverse(id, 0, eh, "again");
    }

    function test_reverse_after_cooling_reverts() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        vm.prank(poster);
        core.review(id, 0, eh, false, "no");
        vm.warp(core.getBounty(id).coolingUntil + 1);
        vm.prank(poster);
        vm.expectRevert(bytes("cooled"));
        core.reverse(id, 0, eh, "too late");
    }

    function test_mad_reject_finalize_credits_dead_no_token_call_even_with_burn_enabled() public {
        token.setBurnEnabled(true);
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        vm.prank(poster);
        core.review(id, 0, eh, false, "no");
        uint256 supplyBefore = token.totalSupply();
        uint256 burnBefore = token.balanceOf(BURN);
        token.setFrozen(true); // any token call in the close path reverts
        vm.warp(core.getBounty(id).coolingUntil + 1);
        vm.recordLogs();
        vm.prank(stranger);
        core.finalizeReject(id);

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.RejectedBurned));
        assertEq(core.sunkOf(id), 2 * R);
        assertEq(core.creditOf(id, BURN), 2 * R); // fixed-beneficiary pull credit
        assertEq(core.creditedOf(id), 2 * R + T); // expired-phase caller tip + sink credit
        assertEq(core.creditOf(id, poster), 0); // rejected poster receives no forfeiture and no tip
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, stranger), T);
        assertEq(token.totalSupply(), supplyBefore); // no burn call
        assertEq(token.balanceOf(BURN), burnBefore); // no transfer call
        assertEq(token.balanceOf(address(core)), 2 * R + T); // allocation only, no transfer
        assertEq(core.totalOutstanding(), 2 * R + T);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawSunkReward;
        bool sawSunkStake;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("Sunk(uint256,uint256,uint8)")) {
                (uint256 amount, uint8 leg) = abi.decode(logs[i].data, (uint256, uint8));
                if (leg == uint8(MADBountyCoreV3.Leg.SinkReward) && amount == R) sawSunkReward = true;
                if (leg == uint8(MADBountyCoreV3.Leg.SinkStake) && amount == R) sawSunkStake = true;
            }
        }
        assertTrue(sawSunkReward);
        assertTrue(sawSunkStake);

        token.setFrozen(false);
        vm.prank(stranger);
        core.withdrawFor(id, BURN);
        assertEq(token.balanceOf(BURN), burnBefore + 2 * R);
        assertEq(token.totalSupply(), supplyBefore); // transfer to dead address, not a supply burn
        vm.prank(stranger);
        core.withdrawFor(id, stranger);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);

        vm.expectRevert(bytes("state"));
        core.finalizeReject(id);
    }

    function test_dead_credit_withdraw_blocked_preserves_credit() public {
        token.setBlocked(BURN, true);
        uint256 id = _postJudge(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        vm.prank(judge);
        core.review(id, 0, eh, false, "bad");

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.RejectedBurned));
        assertEq(core.sunkOf(id), 2 * R);
        assertEq(core.creditOf(id, BURN), 2 * R);
        assertEq(core.creditOf(id, poster), T);
        assertEq(core.creditedOf(id), 2 * R + T);
        assertEq(core.totalOutstanding(), 2 * R + T);
        assertEq(token.balanceOf(address(core)), 2 * R + T);

        vm.expectRevert(bytes("blocked"));
        vm.prank(stranger);
        core.withdrawFor(id, BURN);
        assertEq(core.creditOf(id, BURN), 2 * R); // blocked transfer leaves the claim outstanding

        token.setBlocked(BURN, false);
        vm.prank(stranger);
        core.withdrawFor(id, BURN);
        assertEq(token.balanceOf(BURN), 2 * R);
        assertEq(core.creditOf(id, BURN), 0);
        vm.prank(stranger);
        core.withdrawFor(id, poster);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);
    }

    // ------------------------------------------------------------------ timeouts

    function test_mad_timeout_silence_pays_worker_but_is_timeout_not_verified() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        uint64 deadline = core.deadlineOf(id);

        vm.warp(deadline); // inclusive deadline: not expired
        vm.expectRevert(bytes("not expired"));
        core.expireReview(id, 0, eh);

        vm.warp(deadline + 1);
        vm.expectRevert(bytes("stale"));
        core.expireReview(id, 0, bytes32(uint256(2)));

        vm.prank(stranger);
        core.expireReview(id, 0, eh);

        uint256 fee = R / 20;
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.TimeoutPaidWorker));
        assertEq(core.creditOf(id, worker), 2 * R - fee);
        assertEq(core.creditOf(id, feeRecipient), fee);
        assertEq(core.creditOf(id, stranger), T);
        assertEq(core.creditOf(id, poster), 0);
        assertEq(core.creditedOf(id), 2 * R + T);
    }

    function test_missing_first_delivery_refunds_reward_destroys_stake() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        uint64 deadline = core.deadlineOf(id);

        vm.warp(deadline);
        vm.expectRevert(bytes("not expired"));
        core.expireWork(id, 0);

        vm.warp(deadline + 1);
        vm.expectRevert(bytes("stale round"));
        core.expireWork(id, 1);

        vm.prank(stranger);
        core.expireWork(id, 0);

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.ExpiredMissingFirst));
        assertEq(core.creditOf(id, poster), R);
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, BURN), R);
        assertEq(core.creditOf(id, stranger), T);
        assertEq(core.creditOf(id, feeRecipient), 0);
        assertEq(core.sunkOf(id), R);
        assertEq(core.creditedOf(id), 2 * R + T);
    }

    // ------------------------------------------------------------------ revisions

    function test_revisions_max_three_then_missing_revised_destroys_both() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);

        for (uint8 i = 1; i <= 3; i++) {
            bytes32 eh = _submit(id, bytes(abi.encodePacked("body-", i)));
            vm.warp(block.timestamp + 1 hours);
            vm.prank(poster);
            core.revise(id, i - 1, eh, "fix");

            assertEq(core.roundOf(id), i);
            assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Claimed));
            assertEq(core.evidenceHashOf(id), bytes32(0));
            assertEq(core.deadlineOf(id), uint64(vm.getBlockTimestamp()) + 1 days);

            // stale decision for the old round reverts
            vm.prank(poster);
            vm.expectRevert(bytes("state"));
            core.review(id, i - 1, eh, true, "ok");
        }

        vm.warp(core.deadlineOf(id) + 1);
        vm.expectRevert(bytes("stale round"));
        core.expireWork(id, 2);
        vm.prank(stranger);
        core.expireWork(id, 3);

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.ExpiredMissingRevision));
        assertEq(core.creditOf(id, poster), 0); // poster gets no reward and no refund
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, BURN), 2 * R);
        assertEq(core.creditOf(id, stranger), T);
        assertEq(core.sunkOf(id), 2 * R);
        assertEq(core.creditedOf(id), 2 * R + T);
    }

    function test_worker_resubmits_after_revision_and_new_evidence_binding() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh0 = _submit(id, "v0");
        vm.prank(poster);
        core.revise(id, 0, eh0, "fix");

        bytes32 eh1 = _submit(id, "v1");
        assertTrue(eh1 != eh0);
        // old evidence cannot settle the new round
        vm.prank(poster);
        vm.expectRevert(bytes("stale"));
        core.review(id, 0, eh0, true, "ok");
        vm.prank(poster);
        core.review(id, 1, eh1, true, "good");
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.Accepted));
        assertEq(core.creditOf(id, worker), 2 * R - R / 20);
    }

    function test_fourth_revision_request_rejected_and_third_round_can_settle() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        for (uint8 i = 1; i <= 3; i++) {
            bytes32 eh = _submit(id, bytes(abi.encodePacked("body-", i)));
            vm.warp(vm.getBlockTimestamp() + 1 hours);
            vm.prank(poster);
            core.revise(id, i - 1, eh, "fix");
        }
        bytes32 eh3 = _submit(id, "body-final");
        vm.prank(poster);
        vm.expectRevert(bytes("revisions"));
        core.revise(id, 3, eh3, "one too many");

        vm.prank(poster);
        core.review(id, 3, eh3, true, "ok");
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.Accepted));
        assertEq(core.creditOf(id, worker), 2 * R - R / 20);
    }

    function test_expire_work_round_binding() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        vm.warp(core.deadlineOf(id) + 1);
        vm.expectRevert(bytes("stale round"));
        core.expireWork(id, 1);
        vm.prank(stranger);
        core.expireWork(id, 0);
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.ExpiredMissingFirst));
    }

    function test_revision_feedback_mandatory_and_bounded() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "v0");
        vm.prank(poster);
        vm.expectRevert(bytes("feedback"));
        core.revise(id, 0, eh, "");
        bytes memory big = new bytes(core.MAX_FEEDBACK_BYTES() + 1);
        vm.prank(poster);
        vm.expectRevert(bytes("feedback"));
        core.revise(id, 0, eh, big);
        // non-poster cannot revise MAD
        vm.prank(worker);
        vm.expectRevert(bytes("poster"));
        core.revise(id, 0, eh, "x");
    }

    // ------------------------------------------------------------------ verified judge

    function test_judge_accept_and_actor_separation() public {
        uint256 id = _postJudge(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        // poster has no review authority in judge mode
        vm.prank(poster);
        vm.expectRevert(bytes("judge"));
        core.review(id, 0, eh, true, "ok");
        vm.prank(poster);
        vm.expectRevert(bytes("judge"));
        core.revise(id, 0, eh, "fix");

        vm.warp(core.deadlineOf(id));
        vm.prank(judge);
        core.review(id, 0, eh, true, "verified");
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.AcceptedJudge));
        assertEq(core.creditOf(id, worker), 2 * R - R / 20);
        assertEq(core.creditOf(id, feeRecipient), R / 20);
        assertEq(core.creditOf(id, poster), T);
    }

    function test_judge_reject_destroys_both_immediately_no_poster_refund() public {
        uint256 id = _postJudge(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        vm.prank(judge);
        core.review(id, 0, eh, false, "bad");

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.RejectedBurned));
        assertEq(core.sunkOf(id), 2 * R);
        assertEq(core.creditOf(id, BURN), 2 * R);
        assertEq(core.creditOf(id, poster), T); // tip only
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditedOf(id), 2 * R + T);

        vm.expectRevert(bytes("state"));
        core.finalizeReject(id);
    }

    function test_judge_silence_sinks_reward_returns_stake_unresolved() public {
        uint256 id = _postJudge(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        uint64 deadline = core.deadlineOf(id);
        vm.warp(deadline);
        vm.expectRevert(bytes("not expired"));
        core.expireReview(id, 0, eh);
        vm.warp(deadline + 1);
        token.setFrozen(true); // no token call during the closing allocation
        vm.prank(stranger);
        core.expireReview(id, 0, eh);

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.Unresolved));
        assertEq(core.creditOf(id, poster), 0); // R is sunk, never refunded
        assertEq(core.creditOf(id, BURN), R);
        assertEq(core.sunkOf(id), R);
        assertEq(core.creditOf(id, worker), R); // stake D back only, separate leg
        assertEq(core.creditOf(id, feeRecipient), 0); // no fee
        assertEq(core.creditOf(id, stranger), T);
        assertEq(core.creditedOf(id), 2 * R + T);
        assertEq(token.balanceOf(address(core)), 2 * R + T); // frozen: allocation only
    }

    // ------------------------------------------------------------------ deterministic rule

    function test_rule_requires_inline_body_matching_commitment_and_retries() public {
        bytes memory body = bytes("exact-body-bytes");
        bytes32 commit = keccak256(body);
        uint256 id = _postRule(commit, uint96(R), uint96(T));
        _claim(id);

        // wrong inline body (digest correctly binds the wrong body) fails the rule
        MADBountyCoreV3.Delivery memory bad = _delivery("wrong");
        vm.prank(worker);
        vm.expectRevert(bytes("rule"));
        core.submit(id, 0, bad);

        // body matching the commitment but a digest that does not bind the body
        MADBountyCoreV3.Delivery memory mismatch = _delivery(body);
        mismatch.artifactDigest = bytes32(uint256(keccak256(body)) ^ 1);
        vm.prank(worker);
        vm.expectRevert(bytes("body digest"));
        core.submit(id, 0, mismatch);

        // remote references are not an inline body
        MADBountyCoreV3.Delivery memory remote = _delivery("");
        remote.ref = bytes("ipfs://bafyexample");
        remote.artifactDigest = commit;
        vm.prank(worker);
        vm.expectRevert(bytes("rule"));
        core.submit(id, 0, remote);

        MADBountyCoreV3.Delivery memory enc = _delivery("");
        enc.encRef = bytes("enc://v1/keyref");
        enc.artifactDigest = commit;
        vm.prank(worker);
        vm.expectRevert(bytes("rule"));
        core.submit(id, 0, enc);

        // failed attempts leave state untouched; worker may retry
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Claimed));
        assertEq(core.evidenceHashOf(id), bytes32(0));
        assertEq(core.roundOf(id), 0);

        vm.warp(core.deadlineOf(id)); // inclusive work deadline
        vm.prank(worker);
        core.submit(id, 0, _delivery(body));

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.AcceptedRule));
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(core.creditOf(id, worker), 2 * R - R / 20);
        assertEq(core.creditOf(id, feeRecipient), R / 20);
        assertEq(core.creditOf(id, poster), T);
        assertEq(core.creditedOf(id), 2 * R + T);

        // rule mode has no review path
        bytes32 finalEh = core.evidenceHashOf(id);
        vm.prank(poster);
        vm.expectRevert(bytes("state"));
        core.review(id, 0, finalEh, true, "x");
    }

    function test_rule_wrong_body_plus_total_inactivity_cannot_pay_worker() public {
        bytes32 commit = keccak256(bytes("exact-body"));
        uint256 id = _postRule(commit, uint96(R), uint96(T));
        _claim(id);

        MADBountyCoreV3.Delivery memory bad = _delivery("wrong");
        vm.prank(worker);
        vm.expectRevert(bytes("rule"));
        core.submit(id, 0, bad);

        vm.warp(core.deadlineOf(id) + 1);
        vm.prank(stranger);
        core.expireWork(id, 0);

        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.ExpiredMissingFirst));
        assertEq(core.creditOf(id, worker), 0);
        assertEq(core.creditOf(id, poster), R);
        assertEq(core.creditOf(id, BURN), R);
        assertEq(core.creditOf(id, stranger), T);
        assertEq(core.sunkOf(id), R);
    }

    function test_rule_empty_body_reverts_even_if_commitment_matches_empty() public {
        uint256 id = _postRule(keccak256(""), uint96(R), uint96(T));
        _claim(id);
        MADBountyCoreV3.Delivery memory d = _delivery("");
        vm.prank(worker);
        vm.expectRevert(bytes("form"));
        core.submit(id, 0, d);
        d.ref = bytes("ipfs://bafyexample");
        vm.prank(worker);
        vm.expectRevert(bytes("rule"));
        core.submit(id, 0, d);
    }

    function test_rule_after_deadline_reverts() public {
        bytes memory body = bytes("body");
        uint256 id = _postRule(keccak256(body), uint96(R), uint96(T));
        _claim(id);
        vm.warp(core.deadlineOf(id) + 1);
        vm.prank(worker);
        vm.expectRevert(bytes("expired"));
        core.submit(id, 0, _delivery(body));
    }

    // ------------------------------------------------------------------ delivery forms & limits

    function test_delivery_rejects_ambiguous_forms_and_naked_hash_placeholders() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);

        // body + ref
        MADBountyCoreV3.Delivery memory d = _delivery("body");
        d.ref = bytes("ipfs://bafyexample");
        vm.prank(worker);
        vm.expectRevert(bytes("ambiguous"));
        core.submit(id, 0, d);

        // body + encRef
        d = _delivery("body");
        d.encRef = bytes("enc://v1/keyref");
        vm.prank(worker);
        vm.expectRevert(bytes("ambiguous"));
        core.submit(id, 0, d);

        // ref + encRef
        d = _delivery("");
        d.ref = bytes("ipfs://bafyexample");
        d.encRef = bytes("enc://v1/keyref");
        vm.prank(worker);
        vm.expectRevert(bytes("ambiguous"));
        core.submit(id, 0, d);

        // empty
        d = _delivery("");
        vm.prank(worker);
        vm.expectRevert(bytes("form"));
        core.submit(id, 0, d);

        // naked hash placeholders are rejected as refs
        bytes32 h = keccak256("artifact");
        d = _delivery("");
        d.ref = abi.encodePacked("0x", _hex64(h));
        vm.prank(worker);
        vm.expectRevert(bytes("ref typed"));
        core.submit(id, 0, d);

        d.ref = abi.encodePacked(h); // raw 32 bytes
        vm.prank(worker);
        vm.expectRevert(bytes("ref typed"));
        core.submit(id, 0, d);

        d.ref = abi.encodePacked("sha256:", _hex64(h));
        vm.prank(worker);
        vm.expectRevert(bytes("ref typed"));
        core.submit(id, 0, d);

        d.ref = _hex64(h); // bare hex digest, no scheme
        vm.prank(worker);
        vm.expectRevert(bytes("ref typed"));
        core.submit(id, 0, d);

        // encRef gets the same structural check
        d.ref = bytes("");
        d.encRef = abi.encodePacked("enc:", _hex64(h));
        vm.prank(worker);
        vm.expectRevert(bytes("encRef typed"));
        core.submit(id, 0, d);

        // a typed reference is accepted
        d.encRef = bytes("");
        d.ref = bytes("ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi");
        vm.prank(worker);
        core.submit(id, 0, d);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
    }

    function test_delivery_bounds_and_mandatory_fields() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);

        // body digest must bind the actual inline body
        MADBountyCoreV3.Delivery memory d = _delivery("body");
        d.artifactDigest = keccak256("other");
        vm.prank(worker);
        vm.expectRevert(bytes("body digest"));
        core.submit(id, 0, d);

        d = _delivery("body");
        d.artifactDigest = bytes32(0);
        vm.prank(worker);
        vm.expectRevert(bytes("digest"));
        core.submit(id, 0, d);

        d = _delivery("body");
        d.body = new bytes(core.MAX_BODY_BYTES() + 1);
        d.artifactDigest = keccak256(d.body);
        vm.prank(worker);
        vm.expectRevert(bytes("body"));
        core.submit(id, 0, d);

        d = _delivery("");
        d.ref = new bytes(core.MAX_REF_BYTES() + 1);
        d.ref[0] = bytes1(0x61);
        vm.prank(worker);
        vm.expectRevert(bytes("ref"));
        core.submit(id, 0, d);

        d = _delivery("");
        d.encRef = new bytes(core.MAX_ENC_REF_BYTES() + 1);
        vm.prank(worker);
        vm.expectRevert(bytes("encRef"));
        core.submit(id, 0, d);

        // max body succeeds
        d = _delivery(new bytes(core.MAX_BODY_BYTES()));
        vm.prank(worker);
        core.submit(id, 0, d);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
    }

    function test_delivery_ref_only_and_encrypted_ref_accepted() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        MADBountyCoreV3.Delivery memory d = _delivery("");
        d.ref = bytes("https://example.org/artifact/1");
        d.encRef = bytes("");
        vm.prank(worker);
        core.submit(id, 0, d);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
        bytes32 refEvidence = core.evidenceHashOf(id);

        bytes32 eh0 = refEvidence;
        vm.prank(poster);
        core.revise(id, 0, eh0, "fix");

        // encrypted reference is a distinct form and a distinct evidence digest
        MADBountyCoreV3.Delivery memory e = _delivery("");
        e.ref = bytes("");
        e.encRef = bytes("enc://v1/confidential-ref");
        vm.prank(worker);
        core.submit(id, 1, e);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
        assertTrue(core.evidenceHashOf(id) != refEvidence);
    }

    function test_spec_max_boundary() public {
        vm.startPrank(poster);
        token.approve(address(core), type(uint256).max);
        bytes memory spec = new bytes(core.MAX_SPEC_BYTES());
        uint256 id = core.post(
            MADBountyCoreV3.PostParams(
                MADBountyCoreV3.Mode.MAD,
                address(0),
                20,
                1,
                1 days,
                1 days,
                uint64(block.timestamp + 1),
                bytes32(0),
                spec
            )
        );
        vm.stopPrank();
        assertEq(core.specHashOf(id), keccak256(spec));
    }

    // ------------------------------------------------------------------ token edge cases

    function test_constructor_rejects_eoa_token_and_self_fee_recipient() public {
        vm.expectRevert(bytes("token"));
        new MADBountyCoreV3(IERC20(address(0)), feeRecipient);
        vm.expectRevert(bytes("token code"));
        new MADBountyCoreV3(IERC20(address(0xBEEF)), feeRecipient);

        vm.expectRevert(bytes("fee recipient"));
        new MADBountyCoreV3(IERC20(address(token)), address(0));
        vm.expectRevert(bytes("fee recipient"));
        new MADBountyCoreV3(IERC20(address(token)), BURN);
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(bytes("fee recipient"));
        new MADBountyCoreV3(IERC20(address(token)), predicted);
    }

    function test_exact_receipts_reject_fee_on_transfer_token() public {
        token.setFeeOnTransfer(true);
        vm.prank(poster);
        token.approve(address(core), R + T);
        vm.prank(poster);
        vm.expectRevert(bytes("receipt"));
        core.post(
            MADBountyCoreV3.PostParams(
                MADBountyCoreV3.Mode.MAD,
                address(0),
                uint96(R),
                uint96(T),
                1 days,
                1 days,
                uint64(block.timestamp + 1 days),
                bytes32(0),
                "spec"
            )
        );
    }

    function test_claim_stake_exact_receipt() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);
        token.setFeeOnTransfer(true);
        vm.startPrank(worker);
        token.approve(address(core), R);
        vm.expectRevert(bytes("receipt"));
        core.claim(id, th);
        vm.stopPrank();
    }

    function test_withdraw_exact_receipt_and_credit_preserved_on_failure() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        _accept(id, "ok");

        token.setFeeOnTransfer(true);
        uint256 owed = core.creditOf(id, worker);
        vm.prank(stranger);
        vm.expectRevert(bytes("receipt"));
        core.withdrawFor(id, worker);
        assertEq(core.creditOf(id, worker), owed);
        assertEq(core.withdrawnOf(id), 0);
        assertEq(core.totalOutstanding(), 2 * R + T);

        token.setFeeOnTransfer(false);
        uint256 before = token.balanceOf(worker);
        vm.prank(stranger);
        core.withdrawFor(id, worker);
        assertEq(token.balanceOf(worker), before + owed);
        assertEq(core.creditOf(id, worker), 0);
    }

    function test_exact_approval_required() public {
        vm.prank(poster);
        token.approve(address(core), R + T - 1);
        vm.prank(poster);
        vm.expectRevert(bytes("allowance"));
        core.post(
            MADBountyCoreV3.PostParams(
                MADBountyCoreV3.Mode.MAD,
                address(0),
                uint96(R),
                uint96(T),
                1 days,
                1 days,
                uint64(block.timestamp + 1 days),
                bytes32(0),
                "spec"
            )
        );
    }

    function test_blocked_recipient_cannot_block_resolution() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "body");
        token.setBlocked(poster, true);
        token.setBlocked(worker, true);

        vm.prank(poster);
        core.review(id, 0, eh, true, "ok");
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(core.creditOf(id, worker), 2 * R - R / 20);

        // withdrawal blocks, but credit is preserved
        vm.expectRevert(bytes("blocked"));
        vm.prank(stranger);
        core.withdrawFor(id, worker);
        assertEq(core.creditOf(id, worker), 2 * R - R / 20);

        token.setBlocked(poster, false);
        token.setBlocked(worker, false);
        vm.prank(stranger);
        core.withdrawFor(id, worker);
        assertEq(core.creditOf(id, worker), 0);
    }

    function test_no_token_calls_on_any_close_path() public {
        // Prepare every terminal path, then freeze the token: every close must still succeed.
        uint256 idAccept = _postDefault(uint96(R), uint96(T));
        _claim(idAccept);
        bytes32 ehAccept = _submit(idAccept, "body");

        uint256 idReject = _postDefault(uint96(R), uint96(T));
        _claim(idReject);
        bytes32 ehReject = _submit(idReject, "body");

        uint256 idJudgeReject = _postJudge(uint96(R), uint96(T));
        _claim(idJudgeReject);
        bytes32 ehJudge = _submit(idJudgeReject, "body");

        uint256 idTimeout = _postDefault(uint96(R), uint96(T));
        _claim(idTimeout);
        bytes32 ehTimeout = _submit(idTimeout, "body");

        bytes memory ruleBody = bytes("rule-body");
        uint256 idRule = _postRule(keccak256(ruleBody), uint96(R), uint96(T));
        _claim(idRule);

        uint256 idJudgeSilence = _postJudge(uint96(R), uint96(T));
        _claim(idJudgeSilence);
        bytes32 ehSilence = _submit(idJudgeSilence, "body");

        uint256 idMissing = _postDefault(uint96(R), uint96(T));
        _claim(idMissing);

        uint256 coreBalanceBefore = token.balanceOf(address(core));
        token.setFrozen(true);

        vm.prank(poster);
        core.review(idAccept, 0, ehAccept, true, "ok");

        vm.prank(poster);
        core.review(idReject, 0, ehReject, false, "no");

        vm.prank(judge);
        core.review(idJudgeReject, 0, ehJudge, false, "bad");

        vm.prank(worker);
        core.submit(idRule, 0, _delivery(ruleBody));

        vm.warp(core.getBounty(idReject).coolingUntil + 1);
        vm.prank(stranger);
        core.finalizeReject(idReject);

        vm.warp(core.getBounty(idTimeout).deadline + 1);
        vm.prank(stranger);
        core.expireReview(idTimeout, 0, ehTimeout);

        vm.warp(core.getBounty(idJudgeSilence).deadline + 1);
        vm.prank(stranger);
        core.expireReview(idJudgeSilence, 0, ehSilence);

        vm.warp(core.getBounty(idMissing).deadline + 1);
        vm.prank(stranger);
        core.expireWork(idMissing, 0);

        // no token moved during any close
        assertEq(token.balanceOf(address(core)), coreBalanceBefore);
        assertEq(uint8(core.stateOf(idAccept)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(uint8(core.stateOf(idReject)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(uint8(core.stateOf(idJudgeReject)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(uint8(core.stateOf(idTimeout)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(uint8(core.stateOf(idRule)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(uint8(core.stateOf(idJudgeSilence)), uint8(MADBountyCoreV3.State.Closed));
        assertEq(uint8(core.stateOf(idMissing)), uint8(MADBountyCoreV3.State.Closed));
    }

    function test_fee_floor_rounding_per_reward() public {
        uint96[6] memory rewards = [uint96(20), 21, 39, 40, 100, 101];
        for (uint256 i = 0; i < rewards.length; i++) {
            uint96 tip = 1;
            uint256 id = _postDefault(rewards[i], tip);
            _claim(id);
            _submit(id, "body");
            _accept(id, "ok");
            uint256 fee = uint256(rewards[i]) / 20;
            assertEq(core.creditOf(id, feeRecipient), fee);
            assertEq(core.creditOf(id, worker), 2 * uint256(rewards[i]) - fee);
            assertEq(core.creditOf(id, poster), tip);
            assertEq(core.creditedOf(id), 2 * uint256(rewards[i]) + tip);
        }
    }

    // ------------------------------------------------------------------ cold start / events / size

    function test_cold_start_after_six_months() public {
        vm.warp(block.timestamp + 180 days);
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 eh = _submit(id, "late-but-fresh");
        vm.warp(core.deadlineOf(id));
        vm.prank(poster);
        core.review(id, 0, eh, true, "ok");
        assertEq(uint8(core.outcomeOf(id)), uint8(MADBountyCoreV3.Outcome.Accepted));
    }

    function test_events_reconstruct_terms_evidence_and_legs() public {
        vm.recordLogs();
        uint256 id = _postDefault(uint96(R), uint96(T));
        vm.recordLogs();
        _claim(id);
        bytes32 th = core.termsHashOf(id);
        bytes32 eh = _submit(id, "the-body");
        vm.warp(core.deadlineOf(id));
        vm.prank(poster);
        core.review(id, 0, eh, true, "the-reason");
        vm.prank(stranger);
        core.withdrawFor(id, worker);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 creditedSum;
        uint256 creditedWorker;
        bool sawSubmitted;
        bool sawReviewed;
        bool sawClosed;
        bool sawWithdrawn;
        for (uint256 i = 0; i < logs.length; i++) {
            bytes32 topic0 = logs[i].topics[0];
            if (topic0 == keccak256("Submitted(uint256,address,uint8,bytes32,uint64,bytes,bytes32,bytes,bytes)")) {
                (
                    uint8 round,
                    bytes32 evidenceHash,
                    uint64 reviewDeadline,
                    bytes memory body,
                    bytes32 digest,
                    bytes memory ref_,
                    bytes memory encRef
                ) = abi.decode(logs[i].data, (uint8, bytes32, uint64, bytes, bytes32, bytes, bytes));
                assertEq(round, 0);
                assertEq(evidenceHash, eh);
                assertEq(reviewDeadline, core.deadlineOf(id));
                assertEq(string(body), "the-body");
                assertEq(digest, keccak256("the-body"));
                assertEq(ref_.length, 0);
                assertEq(encRef.length, 0);
                sawSubmitted = true;
            } else if (topic0 == keccak256("Credited(uint256,address,uint256,uint8)")) {
                (uint256 amount, uint8 leg) = abi.decode(logs[i].data, (uint256, uint8));
                creditedSum += amount;
                if (address(uint160(uint256(logs[i].topics[2]))) == worker && leg == uint8(MADBountyCoreV3.Leg.WorkerReward)) {
                    creditedWorker += amount;
                }
            } else if (topic0 == keccak256("Reviewed(uint256,address,uint8,bytes32,bool,bytes)")) {
                (uint8 round_, bytes32 ev_, bool accepted, bytes memory feedback) =
                    abi.decode(logs[i].data, (uint8, bytes32, bool, bytes));
                assertEq(round_, 0);
                assertEq(ev_, eh);
                assertTrue(accepted);
                assertEq(string(feedback), "the-reason");
                sawReviewed = true;
            } else if (topic0 == keccak256("Closed(uint256,address,uint8)")) {
                (uint8 outcome) = abi.decode(logs[i].data, (uint8));
                assertEq(outcome, uint8(MADBountyCoreV3.Outcome.Accepted));
                sawClosed = true;
            } else if (topic0 == keccak256("Withdrawn(uint256,address,address,uint256)")) {
                uint256 amount = abi.decode(logs[i].data, (uint256));
                assertEq(amount, 2 * R - R / 20);
                sawWithdrawn = true;
            }
        }
        assertTrue(sawSubmitted);
        assertTrue(sawReviewed);
        assertTrue(sawClosed);
        assertTrue(sawWithdrawn);
        assertEq(creditedSum, 2 * R + T);
        assertEq(creditedWorker, R - R / 20);
        assertEq(th, core.termsHashOf(id));
    }

    function test_claimed_event_binds_terms_hash() public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);
        vm.recordLogs();
        _claim(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic0 = keccak256("Claimed(uint256,address,uint8,uint64,uint96,bytes32)");
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == topic0) {
                (uint8 round_, uint64 deadline_, uint96 stake_, bytes32 terms_) =
                    abi.decode(logs[i].data, (uint8, uint64, uint96, bytes32));
                assertEq(round_, 0);
                assertEq(deadline_, core.deadlineOf(id));
                assertEq(stake_, R);
                assertEq(terms_, th);
                found = true;
            }
        }
        assertTrue(found);
    }

    function test_posted_event_inline_spec() public {
        vm.recordLogs();
        _postDefault(uint96(R), uint96(T));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic0 = keccak256(
            "Posted(uint256,address,uint8,address,uint96,uint96,uint32,uint32,uint64,bytes32,bytes32,bytes)"
        );
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == topic0) {
                (
                    uint8 mode,
                    address judge_,
                    uint96 reward,
                    uint96 tip,
                    uint32 workW,
                    uint32 reviewW,
                    uint64 openUntil,
                    bytes32 specHash,
                    bytes32 commit,
                    bytes memory spec
                ) = abi.decode(
                    logs[i].data,
                    (uint8, address, uint96, uint96, uint32, uint32, uint64, bytes32, bytes32, bytes)
                );
                assertEq(uint8(mode), uint8(MADBountyCoreV3.Mode.MAD));
                assertEq(judge_, address(0));
                assertEq(reward, R);
                assertEq(tip, T);
                assertEq(workW, 1 days);
                assertEq(reviewW, 1 days);
                assertEq(openUntil, block.timestamp + 1 days);
                assertEq(specHash, keccak256(spec));
                assertEq(commit, bytes32(0));
                assertEq(string(spec), "spec-v3");
                found = true;
            }
        }
        assertTrue(found);
    }

    function test_code_size_under_eip170() public {
        uint256 size = address(core).code.length;
        emit log_named_uint("MADBountyCoreV3 runtime bytes", size);
        assertLe(size, 24_576, "EIP-170");
        assertLe(type(MADBountyCoreV3).creationCode.length, 49_152, "EIP-3860");
    }

    // ------------------------------------------------------------------ fuzz conservation

    function testFuzz_conservation(uint96 rewardRaw, uint96 tipRaw, uint8 pathRaw) public {
        uint256 reward = bound(uint256(rewardRaw), 20, 1e24);
        uint256 tip = bound(uint256(tipRaw), 1, reward / 20);
        uint8 path = uint8(pathRaw % 6);
        uint256 fee = reward / 20;
        uint256 id;
        address[4] memory who;

        if (path == 0) {
            // MAD accept
            id = _postDefault(uint96(reward), uint96(tip));
            _claim(id);
            bytes32 eh = _submit(id, "body");
            vm.warp(core.deadlineOf(id));
            vm.prank(poster);
            core.review(id, 0, eh, true, "ok");
            assertEq(core.creditOf(id, worker), 2 * reward - fee);
            assertEq(core.creditOf(id, feeRecipient), fee);
            assertEq(core.creditOf(id, poster), tip);
            assertEq(core.creditedOf(id), 2 * reward + tip);
            who = [poster, worker, feeRecipient, address(0)];
        } else if (path == 1) {
            // MAD reject -> finalize: dead address credit, no token call
            id = _postDefault(uint96(reward), uint96(tip));
            _claim(id);
            bytes32 eh = _submit(id, "body");
            vm.prank(poster);
            core.review(id, 0, eh, false, "no");
            vm.warp(core.getBounty(id).coolingUntil + 1);
            vm.prank(stranger);
            core.finalizeReject(id);
            assertEq(core.creditOf(id, poster), 0);
            assertEq(core.creditOf(id, worker), 0);
            assertEq(core.creditOf(id, BURN), 2 * reward);
            assertEq(core.creditOf(id, stranger), tip);
            assertEq(core.creditedOf(id), 2 * reward + tip);
            assertEq(core.sunkOf(id), 2 * reward);
            who = [poster, worker, BURN, stranger];
        } else if (path == 2) {
            // MAD timeout pays worker, timeout caller gets tip
            id = _postDefault(uint96(reward), uint96(tip));
            _claim(id);
            bytes32 eh = _submit(id, "body");
            vm.warp(core.deadlineOf(id) + 1);
            vm.prank(stranger);
            core.expireReview(id, 0, eh);
            assertEq(core.creditOf(id, worker), 2 * reward - fee);
            assertEq(core.creditOf(id, feeRecipient), fee);
            assertEq(core.creditOf(id, stranger), tip);
            assertEq(core.creditedOf(id), 2 * reward + tip);
            who = [poster, worker, feeRecipient, stranger];
        } else if (path == 3) {
            // missing first delivery: refund R, sink D to the dead address credit
            id = _postDefault(uint96(reward), uint96(tip));
            _claim(id);
            vm.warp(core.deadlineOf(id) + 1);
            vm.prank(stranger);
            core.expireWork(id, 0);
            assertEq(core.creditOf(id, poster), reward);
            assertEq(core.creditOf(id, BURN), reward);
            assertEq(core.creditOf(id, stranger), tip);
            assertEq(core.sunkOf(id), reward);
            assertEq(core.creditedOf(id), 2 * reward + tip);
            who = [poster, BURN, feeRecipient, stranger];
        } else if (path == 4) {
            // named judge silence: unresolved, D back, R sunk
            id = _postJudge(uint96(reward), uint96(tip));
            _claim(id);
            bytes32 eh = _submit(id, "body");
            vm.warp(core.deadlineOf(id) + 1);
            vm.prank(stranger);
            core.expireReview(id, 0, eh);
            assertEq(core.creditOf(id, poster), 0);
            assertEq(core.creditOf(id, worker), reward);
            assertEq(core.creditOf(id, BURN), reward);
            assertEq(core.creditOf(id, stranger), tip);
            assertEq(core.creditOf(id, feeRecipient), 0);
            assertEq(core.sunkOf(id), reward);
            assertEq(core.creditedOf(id), 2 * reward + tip);
            who = [poster, worker, BURN, stranger];
        } else {
            // rule atomic accept with inline body binding its digest
            bytes memory body = abi.encodePacked("body", reward, tip);
            id = _postRule(keccak256(body), uint96(reward), uint96(tip));
            _claim(id);
            vm.prank(worker);
            core.submit(id, 0, _delivery(body));
            assertEq(core.creditOf(id, worker), 2 * reward - fee);
            assertEq(core.creditOf(id, feeRecipient), fee);
            assertEq(core.creditOf(id, poster), tip);
            assertEq(core.creditedOf(id), 2 * reward + tip);
            who = [poster, worker, feeRecipient, address(0)];
        }

        // conservation: credits == total in; credits - withdrawn == outstanding == balance
        assertEq(core.creditedOf(id), 2 * reward + tip);
        _withdrawAll(id, who);
        assertEq(core.totalOutstanding(), 0);
        assertEq(core.totalOutstanding(), core.creditedOf(id) - core.withdrawnOf(id));
        assertEq(core.withdrawnOf(id), core.creditedOf(id));
        assertEq(token.balanceOf(address(core)), 0);
    }

    function testFuzz_cancel_and_open_expiry_conservation(uint96 rewardRaw, uint96 tipRaw, bool expire) public {
        uint256 reward = bound(uint256(rewardRaw), 20, 1e24);
        uint256 tip = bound(uint256(tipRaw), 1, reward / 20);
        uint256 id = _postDefault(uint96(reward), uint96(tip));
        if (expire) {
            vm.warp(core.getBounty(id).openUntil + 1);
            vm.prank(stranger);
            core.expireOpen(id);
            assertEq(core.creditOf(id, poster), reward);
            assertEq(core.creditOf(id, stranger), tip);
        } else {
            vm.prank(poster);
            core.cancel(id);
            assertEq(core.creditOf(id, poster), reward + tip);
        }
        assertEq(core.creditedOf(id), reward + tip);
        assertEq(core.sunkOf(id), 0);
        address[4] memory who = [poster, stranger, worker, feeRecipient];
        _withdrawAll(id, who);
        assertEq(token.balanceOf(address(core)), 0);
        assertEq(core.totalOutstanding(), 0);
    }

    function testFuzz_tip_bounds(uint96 rewardRaw, uint96 tipRaw) public {
        uint256 reward = bound(uint256(rewardRaw), 1, 1e24);
        uint256 tip = bound(uint256(tipRaw), 0, 1e24);
        vm.prank(poster);
        token.approve(address(core), type(uint256).max);
        MADBountyCoreV3.PostParams memory p = MADBountyCoreV3.PostParams(
            MADBountyCoreV3.Mode.MAD,
            address(0),
            uint96(reward),
            uint96(tip),
            1 days,
            1 days,
            uint64(block.timestamp + 1 days),
            bytes32(0),
            "spec"
        );
        if (tip > 0 && tip <= reward / 20) {
            vm.prank(poster);
            uint256 id = core.post(p);
            assertEq(id, 1);
        } else {
            vm.prank(poster);
            vm.expectRevert(bytes("tip"));
            core.post(p);
        }
    }

    function testFuzz_claim_terms_and_submit_round_binding(bytes32 wrongTerms, uint8 wrongRound) public {
        uint256 id = _postDefault(uint96(R), uint96(T));
        bytes32 th = core.termsHashOf(id);
        vm.assume(wrongTerms != th);
        vm.prank(worker);
        token.approve(address(core), R);
        vm.prank(worker);
        vm.expectRevert(bytes("terms"));
        core.claim(id, wrongTerms);

        _claim(id);
        _submit(id, "v0");
        bytes32 eh = core.evidenceHashOf(id);
        vm.prank(poster);
        core.revise(id, 0, eh, "fix");
        vm.assume(wrongRound != 1);
        vm.prank(worker);
        vm.expectRevert(bytes("stale round"));
        core.submit(id, wrongRound, _delivery("v1"));
    }

    function testFuzz_inline_body_digest_binding(bytes memory body) public {
        vm.assume(body.length > 0 && body.length <= 2048);
        uint256 id = _postDefault(uint96(R), uint96(T));
        _claim(id);
        bytes32 digest = keccak256(body);
        MADBountyCoreV3.Delivery memory d = MADBountyCoreV3.Delivery({
            body: body,
            artifactDigest: bytes32(uint256(digest) ^ 1),
            ref: bytes(""),
            encRef: bytes("")
        });
        vm.prank(worker);
        vm.expectRevert(bytes("body digest"));
        core.submit(id, 0, d);
        d.artifactDigest = digest;
        vm.prank(worker);
        core.submit(id, 0, d);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV3.State.Submitted));
    }

    // ------------------------------------------------------------------ local hex helper

    function _hex64(bytes32 value) internal pure returns (bytes memory out) {
        bytes16 alphabet = "0123456789abcdef";
        out = new bytes(64);
        for (uint256 i = 0; i < 32; i++) {
            uint8 b = uint8(value[i]);
            out[2 * i] = alphabet[b >> 4];
            out[2 * i + 1] = alphabet[b & 0x0f];
        }
    }
}
