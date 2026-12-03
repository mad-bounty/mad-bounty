// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Review 1 — independent cross-check of MAD Bounty v2 (fc6ec66) against docs/V2-SPEC.md.
/// Report: test/v2/review1/REPORT.md. Naming:
///   test_F<n>_EXPLOIT_*  passes on current code and demonstrates the loss / spec deviation
///   test_F<n>_SPEC_*     asserts the spec-correct behaviour and FAILS on current code
///   test_REG_*           prior finding (RT2 / Holistic) still fixed — must pass

import {Test, console} from "forge-std/Test.sol";
import {CoreV2Base, Wallet1271} from "../CoreV2.t.sol";
import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "../../../src/v2/FeeRouter.sol";
import {MADReceiptsV2} from "../../../periphery/src/v2/MADReceiptsV2.sol";

contract CrossCheck1 is CoreV2Base {
    function setUp() public {
        vm.warp(1_000_000);
        _deploy();
    }

    function _kids(uint256 n, uint96 r) internal view returns (MADBountyCoreV2.Params[] memory cs) {
        cs = new MADBountyCoreV2.Params[](n);
        for (uint256 i; i < n; ++i) { cs[i] = _p(r, r / 10); cs[i].specHash = bytes32(i + 1); }
    }

    // =====================================================================================================
    // F-1 (Medium) FundPost does not bind the funder address -> one signature funds from every wallet the
    // signer controls (EOA + any ERC-1271 wallet that does not domain-wrap), nonce 0 collides on first use.
    // Spec §12.2 typehash itself omits `funder` (paramsHash zeroes it), so code == spec; the spec is unsafe.
    // =====================================================================================================
    function test_F1_FIXED_fundPostSigBoundToFunder() public {
        Wallet1271 w = new Wallet1271(funder);
        usdc.mint(address(w), 1_000e6); mintedUsdc += 1_000e6; tracked.push(address(w));
        vm.prank(funder); w.approve(address(usdc), address(core), type(uint256).max);
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.verifier = agent;
        p.funder = funder;
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _fundSig(fk, agent, core.paramsHash(p), dl);
        vm.prank(agent); core.postFor(p, dl, sig);
        p.funder = address(w);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postFor(p, dl, sig);
        assertEq(usdc.balanceOf(address(w)), 1_000e6, "smart wallet untouched");
        _conserve();
    }

    // =====================================================================================================
    // F-2 (Low) D-5 resets `round` on every claim, so a verdict/revise/reverse signature that died when the
    // round advanced becomes valid again after the same worker abandons, re-claims and resubmits the same
    // evidence (RT2 L-2 reopened through the round reset). Struct comment even says round is "monotonic".
    // =====================================================================================================
    function test_F2_FIXED_staleAcceptSigStaysDeadAcrossClaims() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        bytes memory acc = _verdictSig(vk, id, true, 0);
        vm.prank(verifier); core.requestRevision(id, keccak256("redo section 2"));
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        _claim(id, worker); _submit(id, worker, ev);
        assertEq(_b(id).round, 1, "round is monotonic per bounty");
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, 0, acc);
        _conserve();
    }

    // =====================================================================================================
    // F-3 (Low) §12.3 "all children same asset, same funder, same referrer": attaching a child to an existing
    // parent through post() does not check the referrer (D-4 only checks funder + asset).
    // SPEC test: expected revert. FAILS on current code.
    // =====================================================================================================
    function test_F3_SPEC_attachChildMustMatchParentReferrer() public {
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), _kids(2, 10e6)); // referrer 0
        MADBountyCoreV2.Params memory p = _p(5e6, 1e6);
        p.parentId = pid;
        p.referrer = referrer;                                  // different referrer from the batch
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
    }

    // =====================================================================================================
    // F-4 (Low) Parent counters (count, totalReward) never shrink: post a batch and cancel every child for
    // free (gas only) and the parent still reads count 20 / $500 — the exact numbers §12.3 says gate leg C
    // reads. D-4 attach also lets "20 in ONE postBatch" (TOKENOMICS §4) be met with 1 batch + 19 posts.
    // =====================================================================================================
    function test_F4_FIXED_parentGateReadsPaidNotPosted() public {
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: keccak256("P")}), _kids(20, 25e6));
        for (uint256 id = 1; id <= 20; ++id) { vm.prank(agent); core.cancel(id); }
        MADBountyCoreV2.Parent memory par = core.getParent(pid);
        assertEq(par.count, 20);
        assertEq(par.paidCount, 0, "cancelled children never count as paid");
        assertEq(par.paidReward, 0);
        MADBountyCoreV2.Params memory p = _p(25e6, 2.5e6);
        p.parentId = pid;
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        vm.prank(agent);
        uint256 pid2 = core.postBatch(MADBountyCoreV2.ParentSpec({specHash: 0}), _kids(1, 25e6));
        _claim(21, worker); _submit(21, worker, ev);
        vm.prank(verifier); core.settle(21, true, 0);
        assertEq(core.getParent(pid2).paidCount, 1);
        assertEq(core.getParent(pid2).paidReward, 25e6);
        _conserve();
    }

    // =====================================================================================================
    // F-5 (Low, spec gap) D-1 vs C5 / Holistic S-1. C5 says everSubmitted BLOCKS refundExpired; the code
    // instead burns R (D-1). When a revision walk-away lands after openUntil the reopened bounty can never be
    // claimed again, so the poster's R is destroyed purely by worker inaction (S-1 says it never is).
    // Demonstration (passes). The spec-literal alternative (revert) would freeze R forever: spec needs a rule.
    // =====================================================================================================
    function test_F5_FIXED_reopenedBountyStaysClaimablePastOpenUntil() public {
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.openUntil = uint64(_now() + 2 days);
        uint256 id = _postP(p);
        vm.warp(_now() + 2 days - 1 hours);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, keccak256("small fix"));
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        assertGe(_b(id).openUntil, _now() + _b(id).workWindow, "reopen window extended");
        _claim(id, worker2);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Claimed));
        _conserve();
    }

    /// Spec-literal reading of C5: refundExpired must revert once work was ever submitted. FAILS (D-1 burns).
    function test_F5_D1_expiryBurnsOnlyIfNobodyClaimsReopened() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        vm.warp(_b(id).openUntil + 1);
        uint256 burn0 = usdc.balanceOf(BURN);
        core.refundExpired(id);
        assertEq(usdc.balanceOf(BURN) - burn0, 100e6, "D-1: exit exists, R burns, never frozen");
        _conserve();
    }

    // =====================================================================================================
    // F-6 (Low) D-7: an unbooked fee (capped hook failed) booked by anyone AFTER sunset (or launch) is split by
    // the post-sunset rule: funder's allocation / USDC refund is lost to ops. bookFee has no "as-of" time.
    // =====================================================================================================
    function test_F6_FIXED_phaseChangeBlockedWhileFeePending() public {
        MADBountyCoreV2.Params memory p = _p(1_000e6, 100e6);
        p.referrer = referrer;
        uint256 id = _postP(p);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(core.unbookedFee(id), 50e6, "cold hook failed (D-7 path)");
        vm.warp(router.SUNSET_AT());
        vm.expectRevert(FeeRouter.PendingFees.selector);
        router.sunset();
        core.bookFee(id);
        router.sunset();
        assertGt(router.allocationOf(agent), 0, "funder keeps the pre-launch allocation");
        _routerBacked();
    }

    // =====================================================================================================
    // F-7 (Info) C4 says hardDeadline "caps total life"; extendReview (once per claim) is not bounded by it,
    // so the final review deadline can sit hardDeadline + reviewWindow later. Bounded, but not by the formula.
    // =====================================================================================================
    function test_F7_INFO_extendReviewOutrunsHardDeadline() public {
        uint256 id = _post(100e6, 10e6);
        _claim(id, worker);
        for (uint256 r; r < 3; ++r) {
            vm.warp(_b(id).deadline);                            // worker submits at the last second
            _submit(id, worker, ev);
            vm.warp(_b(id).deadline);                            // verifier revises at the last second
            vm.prank(verifier); core.requestRevision(id, 0);
        }
        vm.warp(_b(id).deadline);
        _submit(id, worker, ev);
        vm.prank(verifier); core.extendReview(id);
        MADBountyCoreV2.Bounty memory b = _b(id);
        console.log("deadline - hardDeadline (s)", uint256(b.deadline) - b.hardDeadline);
        assertGt(b.deadline, b.hardDeadline, "review deadline beyond hardDeadline");
        assertEq(uint256(b.deadline) - b.hardDeadline, 2 * uint256(b.reviewWindow));
    }

    // =====================================================================================================
    // Regressions (must PASS)
    // =====================================================================================================

    /// RT2 H-1: no cancel / no funder refund once work exists.
    function test_REG_H1_noCancelOrRefundAfterSubmit() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        uint256 a0 = usdc.balanceOf(agent);
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadState.selector); core.cancel(id);
        vm.warp(_b(id).openUntil + 1);
        core.refundExpired(id);
        assertEq(usdc.balanceOf(agent), a0, "funder never refunded after submission");
    }

    /// RT2 H-2: submittedAt is stored per round, unaffected by a round-1 extension.
    function test_REG_H2_submittedAtStoredAcrossExtension() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.extendReview(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        vm.warp(_now() + 7 hours);
        _submit(id, worker, ev2);
        assertEq(core.submittedAt(id), _now());
        assertEq(_b(id).deadline, _now() + 1 days, "fresh, unextended review window in round 1");
    }

    /// RT2 H-3: a revision cannot outrun the timeout.
    function test_REG_H3_revisionAfterDeadlineReverts() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.warp(_b(id).deadline + 1);
        vm.prank(verifier); vm.expectRevert(MADBountyCoreV2.TooLate.selector); core.requestRevision(id, 0);
        core.payOnTimeout(id);
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Timeout));
    }

    /// RT2 H-4: a starved caller can't settle with the hook skipped — it reverts LowGas or books.
    function test_REG_H4_starvedCallerRevertsOrBooks() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.warp(_b(id).deadline + 1);
        uint256 succ;
        for (uint256 g = 100_000; g <= 700_000; g += 5_000) {
            uint256 s = vm.snapshotState();
            (bool ok,) = address(core).call{gas: g}(abi.encodeCall(core.payOnTimeout, (id)));
            if (ok) {
                ++succ;
                assertEq(core.unbookedFee(id) + router.reserve(), router.reserve() + core.unbookedFee(id));
                assertTrue(core.unbookedFee(id) == 0 || g > 400_000, "only the cold path may leave it unbooked");
            }
            vm.revertToState(s);
        }
        assertGt(succ, 0);
    }

    /// RT2 M-5: at most 3 revisions; last revision needs now + work <= hardDeadline.
    function test_REG_M5_threeRevisionsMax() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        for (uint256 i; i < 3; ++i) { vm.prank(verifier); core.requestRevision(id, 0); _submit(id, worker, ev); }
        vm.prank(verifier); vm.expectRevert(MADBountyCoreV2.NotAllowed.selector); core.requestRevision(id, 0);
    }

    /// RT2 L-2: a round-0 signature is dead in round 1 (same worker, same evidence, no re-claim).
    function test_REG_L2_roundInTypehash() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        bytes memory rej = _verdictSig(vk, id, false, 0);
        vm.prank(verifier); core.requestRevision(id, 0);
        _submit(id, worker, ev);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, false, 0, rej);
    }

    /// Holistic S-1: revision walk-away burns D (not R) and reopens; R paid to the next worker.
    function test_REG_S1_walkAwayBurnsDReopens() public {
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        vm.warp(_b(id).deadline + 1);
        uint256 b0 = usdc.balanceOf(BURN);
        core.reclaimAbandoned(id);
        assertEq(usdc.balanceOf(BURN) - b0, 10e6);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        assertEq(usdc.balanceOf(address(_b(id).vault)), 100e6, "R intact");
        _conserve();
    }

    /// Holistic S-2: resolvedBy distinguishes verdict / timeout / reverse.
    function test_REG_S2_resolvedBy() public {
        uint256 a = _post(10e6, 1e6); _claimSubmit(a);
        vm.prank(verifier); core.settle(a, true, 0);
        uint256 b = _post(10e6, 1e6); _claimSubmit(b);
        vm.warp(_b(b).deadline + 1); core.payOnTimeout(b);
        uint256 c = _post(10e6, 1e6); _claimSubmit(c);
        vm.prank(verifier); core.settle(c, false, 0);
        vm.prank(verifier); core.reverse(c, 0);
        assertEq(uint8(_b(a).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
        assertEq(uint8(_b(b).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Timeout));
        assertEq(uint8(_b(c).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Reverse));
        assertTrue(_b(c).reversed);
        _conserve(); _routerBacked();
    }

    // =====================================================================================================
    // Checked-correct: mixed-asset conservation (USDC + MAD, batch, postFor, abandon, revision, reject, owed)
    // =====================================================================================================
    function test_OK_mixedConservation_and_receiptsNoDoubleCount() public {
        _enableMad();
        MADReceiptsV2 rc = new MADReceiptsV2(core);
        // MAD bounty: abandon (worker), re-claim (worker2), reject stands
        MADBountyCoreV2.Params memory m = _p(0, 0);
        m.asset = MADBountyCoreV2.Asset.MAD; m.reward = 10_000e18; m.deposit = 1_000e18;
        uint256 idm = _postP(m);
        _claim(idm, worker);
        vm.warp(_b(idm).deadline + 1); core.reclaimAbandoned(idm);
        rc.recordAbandons(idm);
        _claim(idm, worker2); _submit(idm, worker2, ev);
        vm.prank(verifier); core.settle(idm, false, 0);
        rc.recordAbandons(idm);                                   // idempotent
        vm.warp(_now() + 25 hours); core.finalizeReject(idm);
        rc.record(idm);
        assertEq(rc.workerStats(worker, MADBountyCoreV2.Asset.MAD).abandoned, 1, "no double count");
        assertEq(rc.workerStats(worker2, MADBountyCoreV2.Asset.MAD).burned, 1);
        // USDC batch via postBatchFor, one child accepted, one cancelled
        MADBountyCoreV2.Params[] memory cs = _kids(2, 10e6);
        for (uint256 i; i < 2; ++i) cs[i].funder = funder;
        MADBountyCoreV2.ParentSpec memory ps = MADBountyCoreV2.ParentSpec({specHash: keccak256("P")});
        uint256 dl = _now() + 1 hours;
        bytes memory sig = _fundSig(fk, agent, core.batchHash(ps, cs), dl);
        vm.prank(agent); core.postBatchFor(ps, cs, dl, sig);
        uint256 c1 = core.nextId() - 2;
        _claimSubmit(c1);
        vm.prank(verifier); core.settle(c1, true, 0);
        vm.prank(funder); core.cancel(c1 + 1);
        _conserve(); _routerBacked();
    }
}
