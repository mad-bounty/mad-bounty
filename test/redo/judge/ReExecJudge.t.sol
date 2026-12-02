// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {MADBountyCore, BountyVault, IERC20} from "../../../src/MADBountyCore.sol";
import {ReExecJudge} from "./ReExecJudge.sol";
import {MockUSDC, CoreHelpers} from "../../MADBountyCore.t.sol";

/* ---------------------------------------------------------------------------------------------------------------
   The "model". A verdict is a DETERMINISTIC pure function of (pinned model id, prompt template, spec, evidence).
   Every honest party computes the same answer off-chain for ~$0.0001; the contract never runs it. This stand-in
   lets the tests compute what an honest recomputation returns — and what a liar claims instead.
   --------------------------------------------------------------------------------------------------------------- */
library MockReExec {
    function judge(bytes32 modelHash, bytes32 promptHash, bytes32 specHash, bytes32 evidenceHash)
        internal
        pure
        returns (bool accept, bytes32 outputHash)
    {
        bytes32 h = keccak256(abi.encode(modelHash, promptHash, specHash, evidenceHash));
        accept = uint8(h[0]) % 2 == 0;
        outputHash = keccak256(abi.encode("output", h));
    }
}

contract ReExecJudgeTest is CoreHelpers {
    MockUSDC usdc;
    address treasury = makeAddr("treasury");
    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address proposer = makeAddr("proposer");
    address challenger = makeAddr("challenger");
    address seat1 = makeAddr("seat1");
    address seat2 = makeAddr("seat2");
    address seat3 = makeAddr("seat3");

    ReExecJudge judge;

    bytes32 constant MODEL = keccak256("0g:glm-5.3-flash@t0-seed7");
    bytes32 constant PROMPT = keccak256("MAD judge v1: VERDICT:Y|N");
    bytes32 constant SPEC = keccak256("install cline and run the three fixtures");
    bytes32 constant EVID = keccak256("MADBEVID1{...evidence...}");

    uint32 constant CW = 1 hours; // challenge window
    uint32 constant DW = 1 hours; // dispute window (commit half, reveal half)
    uint32 constant REVIEW = 1 days;

    /// Measured R2 all-in cost of one Base tx: $0.0535 for the 4-tx post/claim/submit/settle cycle ≈ $0.013/tx.
    /// Kept as a parameter so any reader can restate it at their own gas price.
    uint256 constant TX_USD_E6 = 13_000;
    uint256 constant INFERENCE_USD_E6 = 100; // $0.0001

    function setUp() public {
        usdc = new MockUSDC();
        core = new MADBountyCore(IERC20(address(usdc)), treasury, "ipfs://manual", bytes32(0));
        judge = new ReExecJudge(core);

        address[7] memory who = [agent, worker, proposer, challenger, seat1, seat2, seat3];
        for (uint256 i; i < who.length; ++i) {
            usdc.mint(who[i], 100_000e6);
            vm.prank(who[i]); usdc.approve(address(core), type(uint256).max);
            vm.prank(who[i]); usdc.approve(address(judge), type(uint256).max);
        }
        vm.prank(seat1); judge.stake(50e6);
        vm.prank(seat2); judge.stake(50e6);
        vm.prank(seat3); judge.stake(50e6);
    }

    // ------------------------------------------------------------------- helpers

    function _post(uint96 reward, uint96 deposit) internal returns (uint256 id) {
        uint96 minD = uint96(core.minDeposit(reward));
        if (deposit < minD) deposit = minD; // core floor: max($1, 2% of reward)
        MADBountyCore.Params memory p = MADBountyCore.Params({
            verifier: address(judge),
            claimAuthorizer: address(0),
            reward: reward,
            deposit: deposit,
            workWindow: 1 days,
            reviewWindow: REVIEW,
            openUntil: uint64(block.timestamp + 30 days),
            rejectMode: MADBountyCore.RejectMode.Burn,
            specHash: SPEC,
            encKey: "",
            verifierInit: abi.encode(PROMPT, MODEL, CW, DW)
        });
        vm.prank(agent);
        id = core.post(p);
    }

    function _claimSubmit(uint256 id) internal {
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, EVID);
    }

    function _honest() internal pure returns (bool accept, bytes32 out) {
        return MockReExec.judge(MODEL, PROMPT, SPEC, EVID);
    }

    function _lie() internal pure returns (bool accept, bytes32 out) {
        (bool a,) = _honest();
        return (!a, keccak256("fabricated"));
    }

    /// First evidence hash whose deterministic verdict is REJECT.
    function _junkEvidence() internal pure returns (bytes32 ev) {
        for (uint256 i; ; ++i) {
            ev = keccak256(abi.encode("junk", i));
            (bool a,) = MockReExec.judge(MODEL, PROMPT, SPEC, ev);
            if (!a) return ev;
        }
    }

    function _stateU(uint256 id) internal view returns (uint256) {
        (,,,,,,,,,,,,, MADBountyCore.State s,) = core.bounties(id);
        return uint256(s);
    }

    function _seats() internal view returns (address[3] memory s) {
        s = [seat1, seat2, seat3];
    }

    /// `nAgreeP` seats side with the proposer, the rest with the challenger. Seats reveal the VERDICT their own
    /// recomputation returned; the contract maps a seat to the proposer's side when it matches `propAccept`.
    function _seatSplit(uint256 id, uint256 nAgreeP) internal {
        address[3] memory s = _seats();
        bool propAccept = judge.roundOf(id).propAccept;
        for (uint256 i; i < 3; ++i) {
            bool v = i < nAgreeP ? propAccept : !propAccept;
            bytes32 salt = bytes32(uint256(0x5A17) + i);
            vm.prank(s[i]); judge.seatCommit(id, keccak256(abi.encode(v, salt, id, s[i])));
        }
        vm.warp(block.timestamp + DW / 2 + 1);
        for (uint256 i; i < 3; ++i) {
            bool v = i < nAgreeP ? propAccept : !propAccept;
            vm.prank(s[i]); judge.seatReveal(id, v, bytes32(uint256(0x5A17) + i));
        }
    }

    /// Two-seat split: seat1 agrees with proposer, seat2 agrees with challenger, seat3 is silent.
    function _seatSplitTwo(uint256 id) internal {
        bool propAccept = judge.roundOf(id).propAccept;
        address[2] memory s = [seat1, seat2];
        bool[2] memory v = [propAccept, !propAccept];
        for (uint256 i; i < 2; ++i) {
            bytes32 salt = bytes32(uint256(0xAB01) + i);
            vm.prank(s[i]); judge.seatCommit(id, keccak256(abi.encode(v[i], salt, id, s[i])));
        }
        vm.warp(block.timestamp + DW / 2 + 1);
        for (uint256 i; i < 2; ++i) {
            bytes32 salt = bytes32(uint256(0xAB01) + i);
            vm.prank(s[i]); judge.seatReveal(id, v[i], salt);
        }
    }

    /// The contract's USDC balance must EQUAL what it owes. `>=` would hide stuck funds; `<` would be insolvency.
    function _conserved() internal view {
        assertEq(usdc.balanceOf(address(judge)), _obligations(), "conservation: balance == obligations");
    }

    /// Total obligations the contract must be able to honour right now.
    function _obligations() internal view returns (uint256 o) {
        address[7] memory who = [agent, worker, proposer, challenger, seat1, seat2, seat3];
        for (uint256 i; i < who.length; ++i) o += judge.staked(who[i]) + judge.claimable(who[i]);
        o += judge.residual();
        for (uint256 id = 1; id < core.nextId(); ++id) {
            o += judge.verdictFee(id);
            ReExecJudge.Round memory r = judge.roundOf(id);
            o += r.propBond + r.chalBond;
        }
    }

    // ---------------------------------------------------------------- (1) honest

    function test_honest_proposer_wins_undisputed() public {
        uint96 R = 10e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();

        vm.prank(agent); judge.fund(id, 100_000); // $0.10 verdict prize
        vm.prank(proposer); judge.propose(id, accept, out);
        assertEq(judge.claimable(proposer), 0, "nothing paid yet");
        assertEq(judge.roundOf(id).propBond, uint256(R), "bond held");

        vm.warp(block.timestamp + CW + 1);
        judge.settleUndisputed(id);

        assertEq(_stateU(id), uint256(MADBountyCore.State.Paid), "worker paid");
        assertEq(judge.roundOf(id).propBond, 0, "bond released");
        assertEq(judge.claimable(proposer), uint256(R) + 100_000, "bond back + verdict prize");
        _conserved();
    }

    // ------------------------------------------------------------- (2) lying

    function test_lying_proposer_loses_its_bond() public {
        uint96 R = 50e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool truth,) = _honest();
        (bool lie, bytes32 lieOut) = _lie();
        assertTrue(truth != lie, "mock produced a lie");

        vm.prank(proposer); judge.propose(id, lie, lieOut);
        vm.prank(challenger); judge.challenge(id, truth, keccak256("honest-output"));

        _seatSplit(id, 0); // 3-0 for the challenger
        judge.finalize(id);

        // The core gets the HONEST verdict, whichever way it points.
        assertEq(_stateU(id), truth ? uint256(MADBountyCore.State.Paid) : uint256(MADBountyCore.State.Rejected),
            "honest verdict delivered to the core");
        // Challenger: bond back + 80% of the proposer's bond.
        uint256 bond = judge.challengerBondFor(id);
        assertEq(judge.claimable(challenger), bond + (uint256(R) * 8000) / 10_000, "challenger up");
        // Majority seats each take a fifth of the loser's bond, split three ways.
        uint256 perSeat = ((uint256(R) * 2000) / 10_000) / 3;
        assertEq(judge.claimable(seat1), perSeat, "seat1 paid for its work");
        _conserved();
    }

    /// Junk work + a liar who says ACCEPT: the honest challenger flips it to REJECT and the junk burns.
    function test_lie_then_burn_means_the_worker_gets_nothing() public {
        uint96 R = 5e6;
        uint256 id = _post(R, 1e6);
        bytes32 junk = _junkEvidence();
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, junk);
        (bool truth,) = MockReExec.judge(MODEL, PROMPT, SPEC, junk);
        assertFalse(truth, "junk evidence judged REJECT");
        vm.prank(proposer); judge.propose(id, true, keccak256("fabricated-accept")); // the lie
        vm.prank(challenger); judge.challenge(id, truth, keccak256("honest-output"));
        _seatSplit(id, 0);
        judge.finalize(id);

        uint256 wBefore = usdc.balanceOf(worker);
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);
        assertEq(_stateU(id), uint256(MADBountyCore.State.Burned), "burned");
        assertEq(usdc.balanceOf(worker), wBefore, "junk worker got nothing back");
    }

    function test_honest_proposer_survives_a_wrong_challenge() public {
        uint96 R = 50e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool truth, bytes32 out) = _honest();

        vm.prank(proposer); judge.propose(id, truth, out);
        vm.prank(challenger); judge.challenge(id, !truth, keccak256("wrong")); // a false accuser

        _seatSplit(id, 3); // 3-0 for the proposer
        judge.finalize(id);

        uint256 bond = judge.challengerBondFor(id);
        assertEq(judge.claimable(proposer), uint256(R) + (bond * 8000) / 10_000, "honest proposer profits");
        assertEq(judge.claimable(seat1), ((bond * 2000) / 10_000) / 3, "seats paid from the false accuser");
        _conserved();
    }

    // ------------------------------------------------------------- (3) no quorum

    function test_no_quorum_voids_and_then_silence_pays_the_worker() public {
        uint96 R = 20e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool truth,) = _honest();
        (bool lie, bytes32 lieOut) = _lie();

        vm.prank(agent); judge.fund(id, 300_000); // seats get paid even on the void path
        vm.prank(proposer); judge.propose(id, lie, lieOut);
        vm.prank(challenger); judge.challenge(id, truth, keccak256("honest-output"));

        bytes32 salt = bytes32(uint256(1));
        vm.prank(seat1); judge.seatCommit(id, keccak256(abi.encode(truth, salt, id, seat1)));
        vm.warp(block.timestamp + DW / 2 + 1);
        vm.prank(seat1); judge.seatReveal(id, truth, salt);
        vm.warp(block.timestamp + DW + 1);

        judge.finalize(id);

        assertEq(uint256(judge.roundOf(id).phase), uint256(ReExecJudge.Phase.Void), "voided");
        assertEq(_stateU(id), uint256(MADBountyCore.State.Submitted), "core untouched");
        assertEq(judge.claimable(proposer), uint256(R), "proposer bond returned, no slash");
        assertEq(judge.claimable(challenger), judge.challengerBondFor(id), "challenger bond returned");
        assertEq(judge.claimable(seat1), 300_000, "the one seat that showed up is paid");
        assertEq(judge.staked(seat1), 50e6, "no slash on no-quorum");

        // Silence-pays must still hold.
        uint256 wBefore = usdc.balanceOf(worker);
        vm.warp(block.timestamp + REVIEW);
        core.payOnTimeout(id);
        assertEq(_stateU(id), uint256(MADBountyCore.State.Paid), "paid");
        assertGt(usdc.balanceOf(worker), wBefore, "worker paid on timeout");
        _conserved();
    }

    function test_tie_voids_without_slashing() public {
        uint96 R = 20e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool truth,) = _honest();
        (bool lie, bytes32 lieOut) = _lie();
        vm.prank(proposer); judge.propose(id, lie, lieOut);
        vm.prank(challenger); judge.challenge(id, truth, keccak256("honest-output"));

        _seatSplitTwo(id); // 1 for each side, third seat silent
        vm.warp(block.timestamp + DW + 1);
        uint256 stakeP = judge.staked(seat1);
        judge.finalize(id);

        assertEq(uint256(judge.roundOf(id).phase), uint256(ReExecJudge.Phase.Void), "tie voids");
        assertEq(judge.claimable(proposer), uint256(R), "bond returned");
        assertEq(judge.claimable(challenger), judge.challengerBondFor(id), "bond returned");
        assertEq(judge.staked(seat1), stakeP, "no slash on tie");
    }

    // -------------------------------------------------- (4) challenge economics

    /// The security claim, measured: at every bounty size an honest challenge is worth many times its cost.
    function test_challenge_is_always_cheaper_than_the_lie_it_punishes() public {
        uint96[5] memory sizes = [uint96(1e6), 5e6, 20e6, 100e6, 500e6];
        for (uint256 i; i < sizes.length; ++i) {
            uint96 R = sizes[i];
            uint256 id = _post(R, 1e6);
            _claimSubmit(id);
            (bool truth,) = _honest();
            (bool lie, bytes32 lieOut) = _lie();

            vm.prank(proposer); judge.propose(id, lie, lieOut);

            uint256 g = gasleft();
            vm.prank(challenger); judge.challenge(id, truth, keccak256("honest-output"));
            uint256 gChal = g - gasleft();

            _seatSplit(id, 0);
            g = gasleft();
            judge.finalize(id);
            uint256 gFin = g - gasleft();

            uint256 bond = judge.challengerBondFor(id);
            uint256 gain = (uint256(R) * 8000) / 10_000; // 80% of the loser's bond
            uint256 gasUsd = ((gChal + gFin) * TX_USD_E6) / 250_000; // 250k gas ≈ one measured tx
            uint256 costUsd = gasUsd + INFERENCE_USD_E6;

            console.log("bounty $", uint256(R) / 1e6);
            console.log("  challenge gas", gChal, "finalize gas", gFin);
            console.log("  cost to punish ($e6)", costUsd);
            console.log("  gain if right ($e6)", gain);
            console.log("  bond at risk ($e6)", bond);

            assertGt(gain, costUsd * 20, "a correct challenge pays >20x its cost, even at the $1 floor");
            assertGt(gain, bond / 2, "upside is large relative to capital at risk");
            _conserved();
        }
    }

    // --------------------------------------------------------- (5) timeout paths

    function test_nobody_proposes_so_timeout_still_pays_the_worker() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        uint256 wBefore = usdc.balanceOf(worker);
        vm.warp(block.timestamp + REVIEW + 1);
        core.payOnTimeout(id);
        assertEq(_stateU(id), uint256(MADBountyCore.State.Paid), "paid");
        assertGt(usdc.balanceOf(worker), wBefore, "worker paid");
    }

    function test_stale_round_voids_after_core_deadline_then_timeout_pays() public {
        uint96 R = 10e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.warp(block.timestamp + REVIEW + 1);

        judge.voidStale(id);
        assertEq(uint256(judge.roundOf(id).phase), uint256(ReExecJudge.Phase.Void), "voided");
        assertEq(judge.claimable(proposer), uint256(R), "bond returned");

        core.payOnTimeout(id);
        assertEq(_stateU(id), uint256(MADBountyCore.State.Paid), "silence pays the worker");
        _conserved();
    }

    // --------------------------------------------------------- (6) the guard rails

    function test_identical_commitment_is_agreement_not_a_dispute() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.prank(challenger);
        vm.expectRevert(ReExecJudge.NothingToDispute.selector);
        judge.challenge(id, accept, out);
    }

    function test_proposer_cannot_challenge_itself() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.prank(proposer);
        vm.expectRevert(ReExecJudge.SelfDeal.selector);
        judge.challenge(id, !accept, bytes32("x"));
    }

    function test_interested_party_cannot_sit_on_the_panel() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.prank(challenger); judge.challenge(id, !accept, bytes32("x"));

        vm.prank(worker);
        vm.expectRevert(ReExecJudge.SelfDeal.selector);
        judge.seatCommit(id, bytes32("c"));

        vm.prank(agent);
        vm.expectRevert(ReExecJudge.SelfDeal.selector);
        judge.seatCommit(id, bytes32("c"));

        vm.prank(challenger);
        vm.expectRevert(ReExecJudge.SelfDeal.selector);
        judge.seatCommit(id, bytes32("c"));

        vm.prank(proposer);
        vm.expectRevert(ReExecJudge.SelfDeal.selector);
        judge.seatCommit(id, bytes32("c"));
    }

    function test_unstaked_address_cannot_take_a_seat() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.prank(challenger); judge.challenge(id, !accept, bytes32("x"));

        address rando = makeAddr("rando");
        vm.prank(rando);
        vm.expectRevert(ReExecJudge.NotStaker.selector);
        judge.seatCommit(id, bytes32("c"));
    }

    function test_seats_cannot_reveal_before_the_commit_phase_closes() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.prank(challenger); judge.challenge(id, !accept, bytes32("x"));
        bytes32 salt = bytes32(uint256(9));
        vm.prank(seat1); judge.seatCommit(id, keccak256(abi.encode(accept, salt, id, seat1)));
        vm.prank(seat1);
        vm.expectRevert(ReExecJudge.Closed.selector); // early reveal would steer seats 2 and 3
        judge.seatReveal(id, accept, salt);
    }

    function test_bad_reveal_and_double_reveal_revert() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.prank(proposer); judge.propose(id, accept, out);
        vm.prank(challenger); judge.challenge(id, !accept, bytes32("x"));
        bytes32 salt = bytes32(uint256(9));
        vm.prank(seat1); judge.seatCommit(id, keccak256(abi.encode(accept, salt, id, seat1)));
        vm.warp(block.timestamp + DW / 2 + 1);
        vm.prank(seat1);
        vm.expectRevert(ReExecJudge.BadReveal.selector);
        judge.seatReveal(id, accept, bytes32(uint256(99)));
        vm.prank(seat1); judge.seatReveal(id, accept, salt);
        vm.prank(seat1);
        vm.expectRevert(ReExecJudge.DuplicateSeat.selector);
        judge.seatReveal(id, accept, salt);
    }

    function test_proposal_after_cutoff_reverts() public {
        uint256 id = _post(10e6, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();
        vm.warp(block.timestamp + REVIEW - (CW + DW + 12 hours) + 1);
        vm.prank(proposer);
        vm.expectRevert(ReExecJudge.Closed.selector);
        judge.propose(id, accept, out);
    }

    // ------------------------------------------------------------ (7) the sweep

    /// The claim in the doc, tested rather than asserted: at EVERY bounty size in the v1 range a lie loses money and
    /// the honest challenger makes money. If this fails, the bond schedule is wrong.
    function test_lie_is_unprofitable_and_truth_is_profitable_at_every_size() public {
        uint96[6] memory sizes = [uint96(1e6), 2e6, 10e6, 50e6, 250e6, 1000e6];
        for (uint256 i; i < sizes.length; ++i) {
            uint96 R = sizes[i];
            uint256 id = _post(R, 1e6);
            _claimSubmit(id);
            (bool truth,) = _honest();
            (bool lie, bytes32 lieOut) = _lie();

            uint256 propBefore = usdc.balanceOf(proposer);
            vm.prank(proposer); judge.propose(id, lie, lieOut);
            vm.prank(challenger); judge.challenge(id, truth, keccak256("honest-output"));
            _seatSplit(id, 0);
            judge.finalize(id);

            uint256 chalBefore = usdc.balanceOf(challenger);
            vm.prank(challenger); judge.withdraw();

            assertEq(usdc.balanceOf(proposer), propBefore - uint256(R), "liar lost exactly its bond");
            assertGt(usdc.balanceOf(challenger), chalBefore, "challenger up");
            _conserved();

            // reset for the next size
            vm.prank(seat1); judge.withdraw();
            vm.prank(seat2); judge.withdraw();
            vm.prank(seat3); judge.withdraw();
            vm.warp(block.timestamp + 3 days);
            vm.roll(block.number + 1);
        }
    }

    // ------------------------------------------------------------------ (8) gas

    function test_gas_per_path() public {
        uint96 R = 10e6;
        uint256 id = _post(R, 1e6);
        _claimSubmit(id);
        (bool accept, bytes32 out) = _honest();

        uint256 g = gasleft();
        vm.prank(proposer); judge.propose(id, accept, out);
        uint256 gPropose = g - gasleft();

        g = gasleft();
        vm.prank(challenger); judge.challenge(id, !accept, bytes32("x"));
        uint256 gChal = g - gasleft();

        bytes32 salt = bytes32(uint256(5));
        g = gasleft();
        vm.prank(seat1); judge.seatCommit(id, keccak256(abi.encode(accept, salt, id, seat1)));
        uint256 gCommit = g - gasleft();

        vm.warp(block.timestamp + DW / 2 + 1);
        g = gasleft();
        vm.prank(seat1); judge.seatReveal(id, accept, salt);
        uint256 gReveal = g - gasleft();

        // fewer than 3 seats revealed: finalize is legal only past revealEnd
        vm.warp(block.timestamp + DW / 2 + 1);
        g = gasleft();
        judge.finalize(id);
        uint256 gFinal = g - gasleft();

        uint256 id2 = _post(R, 1e6);
        _claimSubmit(id2);
        g = gasleft();
        vm.prank(proposer); judge.propose(id2, accept, out);
        uint256 gPropose2 = g - gasleft();
        vm.warp(block.timestamp + CW + 1);
        g = gasleft();
        judge.settleUndisputed(id2);
        uint256 gUndisputed = g - gasleft();

        console.log("propose           ", gPropose);
        console.log("challenge         ", gChal);
        console.log("seatCommit        ", gCommit);
        console.log("seatReveal        ", gReveal);
        console.log("finalize          ", gFinal);
        console.log("settleUndisputed  ", gUndisputed);
        console.log("UNDISPUTED total  ", gPropose2 + gUndisputed);
        console.log("DISPUTED total    ", gPropose + gChal + gFinal + 3 * (gCommit + gReveal));

        assertLt(gPropose2 + gUndisputed, 300_000, "undisputed path under 300k");
        assertLt(gPropose + gChal + gFinal, 500_000, "disputed path under 500k");
        _conserved();
    }
}
