// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CoreV2Base} from "./CoreV2.t.sol";
import {MADBountyCoreV2} from "../../src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "../../src/v2/FeeRouter.sol";
import {PanelVerifierV2} from "../../periphery/src/v2/PanelVerifierV2.sol";
import {OnchainCheckVerifierV2} from "../../periphery/src/v2/OnchainCheckVerifierV2.sol";
import {HashRevealVerifierV2} from "../../periphery/src/v2/HashRevealVerifierV2.sol";
import {MADReceiptsV2} from "../../periphery/src/v2/MADReceiptsV2.sol";

contract Flag {
    uint256 public v;
    function set(uint256 x) external { v = x; }
}

/// Phase 4: core + real FeeRouter + v2 adapters + MADReceiptsV2 wired together; launch and sunset with a stub sink.
contract IntegrationV2Test is CoreV2Base {
    PanelVerifierV2 panel;
    OnchainCheckVerifierV2 oc;
    HashRevealVerifierV2 hr;
    MADReceiptsV2 rec;
    Flag flag;
    uint256[3] pk = [uint256(0x51), 0x52, 0x53];
    address[] signers;

    function setUp() public {
        vm.warp(1_000_000);
        _deploy();
        panel = new PanelVerifierV2(core);
        oc = new OnchainCheckVerifierV2(core);
        hr = new HashRevealVerifierV2(core);
        rec = new MADReceiptsV2(core);
        flag = new Flag();
        address[] memory s = new address[](3);
        for (uint256 i; i < 3; ++i) s[i] = vm.addr(pk[i]);
        // strictly ascending
        for (uint256 i; i < 3; ++i) for (uint256 j = i + 1; j < 3; ++j) if (s[j] < s[i]) (s[i], s[j]) = (s[j], s[i]);
        signers = s;
    }

    function _keyOf(address a) internal view returns (uint256) {
        for (uint256 i; i < 3; ++i) if (vm.addr(pk[i]) == a) return pk[i];
        revert("no key");
    }

    function _panelParams(uint96 r) internal view returns (MADBountyCoreV2.Params memory p) {
        p = _p(r, r / 10);
        p.verifier = address(panel);
        p.verifierInit = abi.encode(signers, uint8(2), new address[](0), uint32(0));
    }

    function _quorum(bytes32 digest) internal view returns (address[] memory s, bytes[] memory g) {
        s = new address[](2); g = new bytes[](2);
        for (uint256 i; i < 2; ++i) { s[i] = signers[i]; g[i] = _sign(_keyOf(signers[i]), digest); }
    }

    function _panelVerdict(uint256 id, bool accept) internal {
        (address[] memory s, bytes[] memory g) = _quorum(panel.currentVerdictDigest(id, accept, bytes32("n")));
        panel.resolve(id, accept, bytes32("n"), s, g);
    }

    function _panelRevise(uint256 id) internal {
        MADBountyCoreV2.Bounty memory b = _b(id);
        (address[] memory s, bytes[] memory g) =
            _quorum(panel.reviseDigest(id, b.worker, b.evidenceHash, b.round, bytes32("fix")));
        panel.requestRevision(id, bytes32("fix"), s, g);
    }

    function _panelReverse(uint256 id) internal {
        MADBountyCoreV2.Bounty memory b = _b(id);
        (address[] memory s, bytes[] memory g) =
            _quorum(panel.reverseDigest(id, b.worker, b.evidenceHash, b.round, bytes32("oops")));
        panel.reverse(id, bytes32("oops"), s, g);
    }

    /// Every settlement path through the real adapters + router, then receipts recorded from storage only.
    function test_E2E_allPaths_routerAndReceipts() public {
        _warmRouter();
        // 1) panel accept with a revision round in between, referrer set
        MADBountyCoreV2.Params memory p = _panelParams(100e6);
        p.referrer = referrer;
        uint256 a = _postP(p);
        _claimSubmit(a);
        _panelRevise(a);
        _submit(a, worker, ev2);
        _panelVerdict(a, true);
        assertEq(uint8(_b(a).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
        assertEq(router.referralOwed(referrer), 5e5, "10% of the 5 USDC fee");

        // 2) panel reject -> reverse
        uint256 b = _postP(_panelParams(50e6));
        _claimSubmit(b);
        _panelVerdict(b, false);
        _panelReverse(b);
        assertTrue(_b(b).reversed);

        // 3) panel reject stands -> burn
        uint256 c = _postP(_panelParams(20e6));
        _claimSubmit(c);
        _panelVerdict(c, false);
        vm.warp(_now() + 25 hours);
        core.finalizeReject(c);

        // 4) silent panel -> timeout pays
        uint256 d = _postP(_panelParams(10e6));
        _claimSubmit(d);
        vm.warp(_b(d).deadline + 1);
        core.payOnTimeout(d);
        assertEq(uint8(_b(d).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Timeout));

        // 5) onchain check accept, 6) onchain check rejectUnmet
        MADBountyCoreV2.Params memory q = _p(10e6, 1e6);
        q.verifier = address(oc);
        q.verifierInit = abi.encode(address(flag), abi.encodeWithSignature("v()"), keccak256(abi.encode(uint256(7))),
            uint32(6 hours));
        uint256 e = _postP(q);
        _claimSubmit(e);
        flag.set(7);
        oc.resolve(e);
        flag.set(0);
        q.specHash = bytes32("2");
        uint256 f = _postP(q);
        _claimSubmit(f);
        vm.warp(_now() + 6 hours);
        oc.rejectUnmet{gas: 2_000_000}(f);
        vm.warp(_now() + 25 hours);
        core.finalizeReject(f);

        // 7) hash reveal accept
        MADBountyCoreV2.Params memory h = _p(10e6, 1e6);
        h.verifier = address(hr);
        h.verifierInit = abi.encode(keccak256(abi.encode(bytes("secret-answer-0123456789abcdef"))), uint32(6 hours));
        uint256 g = _postP(h);
        _claimSubmit(g);
        vm.prank(worker); hr.reveal(g, bytes("secret-answer-0123456789abcdef"));

        // 8) abandon then cancel blocked? (never submitted -> cancel ok), 9) cancel
        uint256 i = _post(5e6, 1e6);
        _claim(i, worker2);
        vm.warp(_b(i).deadline + 1);
        core.reclaimAbandoned(i);
        vm.prank(agent); core.cancel(i);

        _conserve();
        _routerBacked();
        assertEq(core.unbookedFeeTotal(), 0);

        uint256[] memory ids = new uint256[](9);
        (ids[0], ids[1], ids[2], ids[3], ids[4], ids[5], ids[6], ids[7]) = (a, b, c, d, e, f, g, i);
        ids[8] = 9999; // unknown id: recordMany must skip, not revert
        rec.recordMany(ids);
        MADReceiptsV2.PosterStats memory ps = rec.posterStats(agent, MADBountyCoreV2.Asset.USDC);
        assertEq(ps.paid, 5, "a b d e g");
        assertEq(ps.burned, 2, "c f");
        assertEq(ps.cancelled, 1);
        assertEq(ps.reversed, 1);
        assertEq(ps.timeouts, 1);
        MADReceiptsV2.WorkerStats memory ws = rec.workerStats(worker2, MADBountyCoreV2.Asset.USDC);
        assertEq(ws.abandoned, 1);
        MADReceiptsV2.VerifierStats memory vs = rec.verifierStats(address(panel), MADBountyCoreV2.Asset.USDC);
        assertEq(vs.accepted, 1); assertEq(vs.rejected, 1); assertEq(vs.reversed, 1); assertEq(vs.silent, 1);
        // fee paid recorded == sum of feePaid in core storage
        uint256 fees = _b(a).feePaid + _b(b).feePaid + _b(d).feePaid + _b(e).feePaid + _b(g).feePaid;
        assertEq(rec.usdcFeePaid(agent), fees);
    }

    /// Launch path: reserve reaches LP_TARGET from real fees + team-funded sync; Genesis pulls the reserve once;
    /// post-launch fees split ops 30% / reserve; sunset becomes impossible.
    function test_E2E_launchPath() public {
        for (uint256 k; k < 4; ++k) {
            MADBountyCoreV2.Params memory p = _p(1_000e6, 100e6);
            p.specHash = bytes32(k);
            uint256 id = _postP(p);
            _claimSubmit(id);
            vm.prank(verifier); core.settle(id, true, 0);
        }
        assertEq(router.reserve(), 200e6);
        uint256 alloc = router.allocationOf(agent);
        assertEq(alloc, 200e6 * 1e18 / router.P0(), "allocation = unreturned fee / P0");
        vm.prank(address(genesis));
        vm.expectRevert(FeeRouter.BelowTarget.selector);
        router.launch();
        usdc.mint(address(router), 9_800e6); mintedUsdc += 9_800e6;
        router.sync();
        vm.prank(address(genesis));
        uint256 out = router.launch();
        assertEq(out, 10_000e6);
        assertTrue(router.launched());
        assertEq(usdc.balanceOf(address(genesis)), 10_000e6, "sink received the reserve");
        tracked.push(address(genesis));
        uint256 id2 = _post(1_000e6, 100e6);
        _claimSubmit(id2);
        vm.prank(verifier); core.settle(id2, true, 0);
        assertEq(router.opsOwed(), 15e6, "30% of 50 post-launch");
        assertEq(router.allocationOf(agent), alloc, "no allocation after launch");
        vm.warp(_now() + 731 days);
        vm.expectRevert(FeeRouter.Closed.selector);
        router.sunset();
        _conserve(); _routerBacked();
    }

    /// Sunset path: no launch in 730 days -> allocation holders refunded exactly allocation x P0, rest to ops,
    /// later v2 fees go to ops minus referral; settlement through the core keeps working.
    function test_E2E_sunsetPath() public {
        uint256 id = _post(1_000e6, 100e6);
        _claimSubmit(id);
        vm.prank(verifier); core.settle(id, true, 0);
        vm.prank(teamFunder); uint256 t = core.post(_p(1_000e6, 100e6));
        _claimSubmit(t);
        vm.prank(verifier); core.settle(t, true, 0);
        assertEq(router.reserve(), 100e6);
        vm.expectRevert(FeeRouter.TooEarly.selector);
        router.sunset();
        vm.warp(router.SUNSET_AT());
        router.sunset();
        uint256 before = usdc.balanceOf(agent);
        vm.prank(agent); router.claimRefund();
        assertEq(usdc.balanceOf(agent) - before, 50e6, "refund = allocation x P0 = agent's own unreturned fee");
        assertEq(router.opsOwed(), 50e6, "team-funded part to ops");
        MADBountyCoreV2.Params memory p = _p(100e6, 10e6);
        p.referrer = referrer;
        uint256 late = _postP(p);
        _claimSubmit(late);
        vm.prank(verifier); core.settle(late, true, 0);
        assertEq(router.opsOwed(), 50e6 + 4.5e6, "post-sunset fee to ops minus referral");
        assertEq(router.referralOwed(referrer), 5e5);
        _conserve(); _routerBacked();
    }
}
