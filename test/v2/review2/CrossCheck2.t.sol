// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CoreV2Base, Wallet1271} from "../CoreV2.t.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "../../../src/v2/FeeRouter.sol";
import {HashRevealVerifierV2} from "../../../periphery/src/v2/HashRevealVerifierV2.sol";
import {PanelVerifierV2} from "../../../periphery/src/v2/PanelVerifierV2.sol";
import {MADReceiptsV2} from "../../../periphery/src/v2/MADReceiptsV2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract CrossCheck2 is CoreV2Base {
    function setUp() public { vm.warp(1_000_000); _deploy(); }

    // F2-1: the rule-check window is explicitly the deadline for a valid reveal,
    // not merely the earliest time a third party can race a late worker reveal.
    function test_F2_1_INFO_correctLateRevealMayWinRace() public {
        HashRevealVerifierV2 h = new HashRevealVerifierV2(core);
        bytes memory answer = abi.encodePacked("high-entropy-answer-for-worker");
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.verifier = address(h);
        p.verifierInit = abi.encode(keccak256(abi.encode(answer)), uint32(1 hours));
        uint256 id = _postP(p);
        _claimSubmit(id);
        vm.warp(_b(id).submittedAt + 1 hours + 1);
        vm.prank(worker);
        h.reveal(id, answer);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
    }

    // F2-2: repeat the F-5 reopened extension without a new submission; every
    // subsequent empty claim/abandon buys another full workWindow extension.
    function test_F2_2_FIXED_reopenExtensionGrantedOnce() public {
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.openUntil = uint64(_now() + 1 hours);
        uint256 id = _postP(p);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, bytes32("revise"));
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        uint256 firstOpen = _b(id).openUntil;
        _claim(id, worker);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        assertEq(_b(id).openUntil, firstOpen, "extension granted only once");
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        _claim(id, worker);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        assertEq(usdc.balanceOf(address(_b(id).vault)), 100e6);
        _conserve();
    }

    // A funder signature for one batch must cover its parent spec, every child's
    // parameters, the ordering and the poster, and cannot replay at another core.
    function test_OK_batchSigIntegrityAndDomainIsolation() public {
        MADBountyCoreV2.Params[] memory cs = new MADBountyCoreV2.Params[](2);
        cs[0] = _p(20e6, 2e6); cs[1] = _p(30e6, 3e6);
        for (uint256 i; i < 2; ++i) cs[i].funder = funder;
        MADBountyCoreV2.ParentSpec memory ps = MADBountyCoreV2.ParentSpec(bytes32("parent"));
        uint256 dl = _now() + 1 days;
        bytes memory sig = _fundSig(fk, agent, core.batchHash(ps, cs), dl);
        cs[1].reward = 31e6;
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, cs, dl, sig);
        cs[1].reward = 30e6;
        ps.specHash = bytes32("changed");
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, cs, dl, sig);
        ps.specHash = bytes32("parent");
        vm.prank(stranger); vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, cs, dl, sig);
        MADBountyCoreV2 second = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)),
            feeAdmin, "manual", bytes32(0));
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        second.postBatchFor(ps, cs, dl, sig);
        uint256 old = block.chainid;
        vm.chainId(old + 1);
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, cs, dl, sig);
        vm.chainId(31337);
        vm.prank(agent); core.postBatchFor(ps, cs, dl, sig);
        assertEq(core.fundNonce(funder), 1);
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.postBatchFor(ps, cs, dl, sig);
        assertEq(_b(1).funder, funder);
    }

    function test_OK_madFailureAndReceiptsSeparated() public {
        _enableMad();
        MADReceiptsV2 receipts = new MADReceiptsV2(core);
        MADBountyCoreV2.Params memory p = _p(500e18, 50e18);
        p.asset = MADBountyCoreV2.Asset.MAD;
        uint256 id = _postP(p);
        _claimSubmit(id);
        mad.setBurnPaused(true);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(core.owed(id, BURN), 25e18);
        receipts.record(id);
        assertEq(receipts.usdcFeePaid(agent), 0);
        assertEq(receipts.posterStats(agent, MADBountyCoreV2.Asset.MAD).feePaid, 25e18);
        mad.setBurnPaused(false);
        core.retryBurn(id);
        assertEq(core.owed(id, BURN), 0);
        assertEq(receipts.usdcFeePaid(agent), 0);
    }

    function test_OK_coldFeePendingBlocksSunsetAndSyncPreservesBacking() public {
        MADBountyCoreV2.Params memory p = _p(1_000e6, 100e6);
        p.referrer = referrer;
        uint256 id = _postP(p);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(core.unbookedFee(id), 50e6);
        router.sync();
        assertEq(router.reserve(), 0);
        vm.warp(router.SUNSET_AT());
        vm.expectRevert(FeeRouter.PendingFees.selector); router.sunset();
        core.bookFee(id);
        router.sunset();
        vm.prank(agent); router.claimRefund();
        assertEq(router.referralOwed(referrer), 5e6);
        assertEq(core.unbookedFeeTotal(), 0);
    }

    function test_OK_abandonAndReverseReceiptsCursorNoDoubleCount() public {
        MADReceiptsV2 receipts = new MADReceiptsV2(core);
        uint256 id = _post(100e6, 10e6);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, 0);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        receipts.recordAbandons(id);
        receipts.recordAbandons(id);
        assertEq(receipts.workerStats(worker, MADBountyCoreV2.Asset.USDC).abandoned, 1);
        _claim(id, worker2); _submit(id, worker2, ev2);
        vm.prank(verifier); core.settle(id, false, 0);
        vm.prank(verifier); core.reverse(id, 0);
        receipts.record(id);
        assertEq(receipts.workerStats(worker, MADBountyCoreV2.Asset.USDC).abandoned, 1);
        assertEq(receipts.workerStats(worker2, MADBountyCoreV2.Asset.USDC).reversed, 1);
        assertEq(receipts.posterStats(agent, MADBountyCoreV2.Asset.USDC).reversed, 1);
        assertEq(receipts.usdcFeePaid(agent), 5e6);
        vm.expectRevert(MADReceiptsV2.AlreadyRecorded.selector); receipts.record(id);
    }

    function test_OK_panelBackupLadderResetsFromStoredSubmissionTimestamp() public {
        PanelVerifierV2 panel = new PanelVerifierV2(core);
        uint256 backupKey = 0xBAD0;
        address[] memory signers = new address[](1);
        signers[0] = verifier;
        address[] memory backups = new address[](1);
        backups[0] = vm.addr(backupKey);
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.verifier = address(panel);
        p.verifierInit = abi.encode(signers, uint8(1), backups, uint32(1 hours));
        uint256 id = _postP(p);
        _claimSubmit(id);
        uint64 first = _b(id).submittedAt;
        assertEq(panel.backupActiveFrom(id, 0), first + 1 hours);
        vm.warp(first + 1 hours);
        bytes memory sig = _sign(backupKey, panel.currentVerdictDigest(id, true, 0));
        panel.resolveBackup(id, true, 0, 0, sig);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
    }

    // Panel ladder: a backup signature made for round 0 is dead after a revision, even with identical evidence.
    function test_OK_panelStaleRoundBackupSigDeadAfterRevision() public {
        PanelVerifierV2 panel = new PanelVerifierV2(core);
        uint256 backupKey = 0xBAD0;
        address[] memory signers = new address[](1);
        signers[0] = verifier;
        address[] memory backups = new address[](1);
        backups[0] = vm.addr(backupKey);
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.verifier = address(panel);
        p.verifierInit = abi.encode(signers, uint8(1), backups, uint32(1 hours));
        uint256 id = _postP(p);
        _claimSubmit(id);
        bytes memory stale = _sign(backupKey, panel.verdictDigest(id, worker, ev, 0, true, 0));
        bytes[] memory sigs = new bytes[](1);
        sigs[0] = _sign(vk, panel.reviseDigest(id, worker, ev, 0, bytes32("n")));
        panel.requestRevision(id, bytes32("n"), signers, sigs);
        assertEq(_b(id).round, 1);
        _submit(id, worker, ev);
        vm.warp(_b(id).submittedAt + 1 hours);
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        panel.resolveBackup(id, true, 0, 0, stale);
        panel.resolveBackup(id, true, 0, 0, _sign(backupKey, panel.currentVerdictDigest(id, true, 0)));
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Paid));
        _conserve();
    }

    // F2-2 cost side: every prolongation cycle burns the griefer's D, and an honest worker can still finish.
    function test_F2_2b_FIXED_permissionlessExpiryAfterOneExtension() public {
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.openUntil = uint64(_now() + 1 hours);
        uint256 id = _postP(p);
        _claimSubmit(id);
        vm.prank(verifier); core.requestRevision(id, bytes32("revise"));
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        _claim(id, worker);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        vm.prank(stranger); core.refundExpired(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Burned));
        _conserve();
    }

    // MAD: set-once, deployer-only, token must equal Genesis.token(); pre-set posts refused.
    function test_OK_madSetOnceDeployerOnlyAndPreSetRefused() public {
        MADBountyCoreV2.Params memory p = _p(500e18, 50e18);
        p.asset = MADBountyCoreV2.Asset.MAD;
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadParam.selector); core.post(p);
        vm.prank(stranger); vm.expectRevert(MADBountyCoreV2.NotAllowed.selector); core.setMad(address(mad));
        vm.expectRevert(MADBountyCoreV2.BadParam.selector); core.setMad(address(0xBEEF));
        core.setMad(address(mad));
        vm.expectRevert(MADBountyCoreV2.BadState.selector); core.setMad(address(mad));
    }

    function test_OK_madCapsReferrerAndMixedBatch() public {
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(499e18, 50e18);
        p.asset = MADBountyCoreV2.Asset.MAD;
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadParam.selector); core.post(p);
        p.reward = 500_001e18; p.deposit = 50_001e18;
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadParam.selector); core.post(p);
        p.reward = 500e18; p.deposit = 50e18; p.referrer = referrer;
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadParam.selector); core.post(p);
        p.referrer = address(0);
        _postP(p);
        MADBountyCoreV2.Params[] memory cs = new MADBountyCoreV2.Params[](2);
        cs[0] = _p(10e6, 1e6); cs[1] = p;
        vm.prank(agent); vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.postBatch(MADBountyCoreV2.ParentSpec(bytes32(0)), cs);
    }

    // MAD burn failure on an abandon: D stays in the vault as owed[BURN], BURN cannot withdraw, retryBurn burns supply.
    function test_OK_madBurnFailureOnAbandonRecoverable() public {
        _enableMad();
        MADBountyCoreV2.Params memory p = _p(500e18, 50e18);
        p.asset = MADBountyCoreV2.Asset.MAD;
        uint256 id = _postP(p);
        _claim(id, worker);
        mad.setBurnPaused(true);
        vm.warp(_b(id).deadline + 1);
        core.reclaimAbandoned(id);
        assertEq(core.owed(id, BURN), 50e18);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        _conserve();
        vm.prank(BURN); vm.expectRevert(MADBountyCoreV2.BadParam.selector); core.withdraw(id);
        uint256 supply = mad.totalSupply();
        mad.setBurnPaused(false);
        core.retryBurn(id);
        assertEq(mad.totalSupply(), supply - 50e18);
        assertEq(core.owedTotal(id), 0);
        _conserve();
    }

    // §12.3's grouped view needs an on-chain child enumeration for a parent id.
    function test_F2_4_FIXED_groupedViewEnumeratesBatchChildren() public {
        MADBountyCoreV2.Params[] memory cs = new MADBountyCoreV2.Params[](2);
        cs[0] = _p(20e6, 2e6); cs[1] = _p(30e6, 3e6);
        vm.prank(agent);
        uint256 pid = core.postBatch(MADBountyCoreV2.ParentSpec(bytes32("group")), cs);
        (bool ok, bytes memory ret) = address(core).staticcall(abi.encodeWithSignature("childrenOf(uint256)", pid));
        assertTrue(ok && ret.length >= 96, "no grouped child view exists");
        uint256[] memory ids = abi.decode(ret, (uint256[]));
        assertEq(ids.length, 2);
        assertEq(ids[0], 1);
        assertEq(ids[1], 2);
    }

}
