// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "../../src/v2/AdapterBaseV2.sol";
import {PanelVerifierV2} from "../../src/v2/PanelVerifierV2.sol";
import {PeripheryBaseV2, Mock1271V2} from "./PeripheryBaseV2.sol";

contract NoSigCode {} // code at an EOA's address (EIP-7702 delegate without isValidSignature)

contract PanelVerifierV2Test is PeripheryBaseV2 {
    PanelVerifierV2 pv;
    uint256[] keys;
    address[] addrs; // sorted ascending
    uint256 constant B0 = 0xB000;
    uint256 constant B1 = 0xB001;
    bytes32 constant NOTE = keccak256("note");

    function setUp() public {
        _setUpCore();
        pv = new PanelVerifierV2(core);
        for (uint256 i = 1; i <= 5; ++i) keys.push(0x1000 + i);
        for (uint256 i; i < keys.length; ++i)
            for (uint256 j = i + 1; j < keys.length; ++j)
                if (vm.addr(keys[j]) < vm.addr(keys[i])) (keys[i], keys[j]) = (keys[j], keys[i]);
        for (uint256 i; i < keys.length; ++i) addrs.push(vm.addr(keys[i]));
    }

    // ------------------------------------------------------------------ helpers

    function _panel(uint8 m) internal view returns (bytes memory) {
        return abi.encode(addrs, m, new address[](0), uint32(0));
    }

    function _panelWithBackups(uint8 m, uint32 step) internal view returns (bytes memory) {
        address[] memory bk = new address[](2);
        bk[0] = vm.addr(B0);
        bk[1] = vm.addr(B1);
        return abi.encode(addrs, m, bk, step);
    }

    function _setup(uint8 m) internal returns (uint256 id) {
        id = _post(address(pv), _panel(m));
        _claimSubmit(id, ev);
    }

    function _idx(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory r) {
        r = new uint256[](3); r[0] = a; r[1] = b; r[2] = c;
    }

    function _signAll(bytes32 d, uint256[] memory idx) internal view returns (address[] memory s, bytes[] memory g) {
        s = new address[](idx.length); g = new bytes[](idx.length);
        for (uint256 i; i < idx.length; ++i) { s[i] = addrs[idx[i]]; g[i] = _sign(keys[idx[i]], d); }
    }

    function _verdictSigs(uint256 id, bool accept, bytes32 note, uint256[] memory idx)
        internal view returns (address[] memory, bytes[] memory)
    {
        return _signAll(pv.currentVerdictDigest(id, accept, note), idx);
    }

    function _reviseSigs(uint256 id, bytes32 note, uint256[] memory idx)
        internal view returns (address[] memory, bytes[] memory)
    {
        MADBountyCoreV2.Bounty memory b = _b(id);
        return _signAll(pv.reviseDigest(id, b.worker, b.evidenceHash, b.round, note), idx);
    }

    function _reverseSigs(uint256 id, bytes32 note, uint256[] memory idx)
        internal view returns (address[] memory, bytes[] memory)
    {
        MADBountyCoreV2.Bounty memory b = _b(id);
        return _signAll(pv.reverseDigest(id, b.worker, b.evidenceHash, b.round, note), idx);
    }

    // ------------------------------------------------------------------ config

    function test_coreView_and_atomicConfig() public {
        assertEq(address(pv.core()), address(core));
        uint256 id = _post(address(pv), _panelWithBackups(3, 2 hours));
        (address[] memory s, uint8 m, address[] memory bk, uint32 step) = pv.config(id);
        assertEq(s.length, 5);
        assertEq(m, 3);
        assertEq(bk.length, 2);
        assertEq(bk[1], vm.addr(B1));
        assertEq(step, 2 hours);
        assertTrue(pv.isConfigured(id));
        assertTrue(pv.isSigner(id, addrs[0]));
        assertFalse(pv.isSigner(id, vm.addr(B0)));
    }

    function test_onPostOnlyCore() public {
        uint256 id = _post(address(pv), _panel(1));
        vm.expectRevert(AdapterBaseV2.NotCore.selector);
        pv.onPost(id, agent, _panel(1));
    }

    function _expectPostRevert(bytes memory init, bytes4 sel) internal {
        MADBountyCoreV2.Params memory p = _params(address(pv), init);
        vm.prank(agent);
        vm.expectRevert(sel);
        core.post(p);
    }

    function test_badConfigs() public {
        _expectPostRevert(_panel(0), AdapterBaseV2.BadConfig.selector);
        _expectPostRevert(_panel(6), AdapterBaseV2.BadConfig.selector);
        address[] memory unsorted = new address[](2);
        unsorted[0] = addrs[1]; unsorted[1] = addrs[0];
        _expectPostRevert(abi.encode(unsorted, uint8(1), new address[](0), uint32(0)), PanelVerifierV2.NotSorted.selector);
        address[] memory dup = new address[](2);
        dup[0] = addrs[0]; dup[1] = addrs[0];
        _expectPostRevert(abi.encode(dup, uint8(1), new address[](0), uint32(0)), PanelVerifierV2.NotSorted.selector);
        address[] memory zero = new address[](1);
        _expectPostRevert(abi.encode(zero, uint8(1), new address[](0), uint32(0)), PanelVerifierV2.NotSorted.selector);
        address[] memory eight = new address[](8);
        for (uint256 i; i < 8; ++i) eight[i] = address(uint160(i + 1));
        _expectPostRevert(abi.encode(eight, uint8(1), new address[](0), uint32(0)), AdapterBaseV2.BadConfig.selector);
        // plain panel must not carry a step
        _expectPostRevert(abi.encode(addrs, uint8(1), new address[](0), uint32(1 hours)), AdapterBaseV2.BadConfig.selector);
        // ladder: step too short / last backup inside the inclusion margin (2*7h + 12h > 24h)
        _expectPostRevert(_panelWithBackups(1, 1 hours - 1), AdapterBaseV2.BadConfig.selector);
        _expectPostRevert(_panelWithBackups(1, 6 hours + 1), AdapterBaseV2.BadConfig.selector);
        // three backups, zero / duplicate backup
        address[] memory bk3 = new address[](3);
        bk3[0] = address(1); bk3[1] = address(2); bk3[2] = address(3);
        _expectPostRevert(abi.encode(addrs, uint8(1), bk3, uint32(1 hours)), AdapterBaseV2.BadConfig.selector);
        address[] memory bkz = new address[](1);
        _expectPostRevert(abi.encode(addrs, uint8(1), bkz, uint32(1 hours)), AdapterBaseV2.BadConfig.selector);
        address[] memory bkd = new address[](2);
        bkd[0] = address(7); bkd[1] = address(7);
        _expectPostRevert(abi.encode(addrs, uint8(1), bkd, uint32(1 hours)), AdapterBaseV2.BadConfig.selector);
        // boundary: 2 * 6h + 12h == 24h is allowed
        uint256 id = _post(address(pv), _panelWithBackups(1, 6 hours));
        assertTrue(pv.isConfigured(id));
    }

    // ------------------------------------------------------------------ verdicts

    function test_3of5_accept() public {
        uint256 id = _setup(3);
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, true, NOTE, _idx(0, 2, 4));
        vm.prank(stranger); pv.resolve(id, true, NOTE, s, g);
        _assertPaidWorker();
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Verdict));
        _assertConservation();
    }

    function test_3of5_reject_thenBurn() public {
        uint256 id = _setup(3);
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, false, NOTE, _idx(1, 2, 3));
        pv.resolve(id, false, NOTE, s, g);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(id);
        assertEq(usdc.balanceOf(BURN), R + D);
        _assertConservation();
    }

    function test_belowThreshold_unknown_unsorted_badSig() public {
        uint256 id = _setup(3);
        bytes32 d = pv.currentVerdictDigest(id, true, NOTE);
        uint256[] memory two = new uint256[](2); two[0] = 0; two[1] = 1;
        (address[] memory s, bytes[] memory g) = _signAll(d, two);
        vm.expectRevert(PanelVerifierV2.BelowThreshold.selector);
        pv.resolve(id, true, NOTE, s, g);

        (s, g) = _signAll(d, _idx(0, 1, 2));
        (s[0], s[1]) = (s[1], s[0]); (g[0], g[1]) = (g[1], g[0]);
        vm.expectRevert(PanelVerifierV2.NotSorted.selector);
        pv.resolve(id, true, NOTE, s, g);

        (s, g) = _signAll(d, _idx(0, 1, 2));
        g[2] = _sign(0xBAD, d);
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.resolve(id, true, NOTE, s, g);

        (s, g) = _signAll(d, _idx(0, 1, 2));
        s[2] = address(type(uint160).max); g[2] = _sign(0xBAD, d);
        vm.expectRevert(PanelVerifierV2.UnknownSigner.selector);
        pv.resolve(id, true, NOTE, s, g);

        // duplicate signer (same address twice) fails sorting
        (s, g) = _signAll(d, _idx(0, 0, 1));
        vm.expectRevert(PanelVerifierV2.NotSorted.selector);
        pv.resolve(id, true, NOTE, s, g);

        // signed accept, relayed as reject
        (s, g) = _signAll(d, _idx(0, 1, 2));
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.resolve(id, false, NOTE, s, g);

        // note swap: signed NOTE, relayed with another note
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.resolve(id, true, keccak256("other"), s, g);
    }

    function test_verdictNotUsableOnOtherBounty_orAdapterDomain() public {
        uint256 a = _setup(1);
        uint256 b = _post(address(pv), _panel(1));
        vm.prank(worker2); core.claim(b, 0, "");
        vm.prank(worker2); core.submit(b, ev);
        uint256[] memory one = new uint256[](1);
        (address[] memory s, bytes[] memory g) = _verdictSigs(a, false, NOTE, one);
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.resolve(b, false, NOTE, s, g);
        // a second adapter instance (different domain) can't replay it either
        PanelVerifierV2 pv2 = new PanelVerifierV2(core);
        assertTrue(pv2.domainSeparator() != pv.domainSeparator());
    }

    function test_erc1271_and_7702_signers() public {
        uint256 k1271 = 0xC0FFEE;
        Mock1271V2 wallet = new Mock1271V2(vm.addr(k1271));
        uint256 k7702 = 0xD00D;
        address eoa7702 = vm.addr(k7702);
        vm.etch(eoa7702, address(new NoSigCode()).code);
        address[] memory s = new address[](2);
        (s[0], s[1]) = address(wallet) < eoa7702 ? (address(wallet), eoa7702) : (eoa7702, address(wallet));
        uint256 id = _post(address(pv), abi.encode(s, uint8(2), new address[](0), uint32(0)));
        _claimSubmit(id, ev);
        bytes32 d = pv.currentVerdictDigest(id, true, NOTE);
        bytes[] memory g = new bytes[](2);
        for (uint256 i; i < 2; ++i) g[i] = _sign(s[i] == eoa7702 ? k7702 : k1271, d);
        pv.resolve(id, true, NOTE, s, g);
        _assertPaidWorker();
    }

    /// adapters are not ERC-1271 wallets: nobody can use the core's settleWithSig "as" the adapter
    function test_coreWithSig_cannotImpersonateAdapter() public {
        uint256 id = _setup(1);
        vm.expectRevert(MADBountyCoreV2.BadSig.selector);
        core.settleWithSig(id, true, NOTE, _sign(keys[0], bytes32(uint256(1))));
    }

    // ------------------------------------------------------------------ revisions

    function test_revise_byQuorum_roundBindsSignatures() public {
        uint256 id = _setup(2);
        uint256[] memory two = new uint256[](2); two[0] = 1; two[1] = 3;
        // a verdict pre-signed for round 0 ...
        (address[] memory vs, bytes[] memory vg) = _verdictSigs(id, false, NOTE, two);
        (address[] memory s, bytes[] memory g) = _reviseSigs(id, NOTE, two);
        pv.requestRevision(id, NOTE, s, g);
        MADBountyCoreV2.Bounty memory b = _b(id);
        assertEq(b.round, 1);
        assertEq(uint8(b.state), uint8(MADBountyCoreV2.State.Claimed));
        // replaying the revise sigs while Claimed fails, and after resubmission they are stale (round 1)
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        pv.requestRevision(id, NOTE, s, g);
        vm.prank(worker); core.submit(id, ev); // same evidence hash on purpose
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.requestRevision(id, NOTE, s, g);
        // ... cannot settle round 1 even with identical worker + evidence
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.resolve(id, false, NOTE, vs, vg);
        (vs, vg) = _verdictSigs(id, true, NOTE, two);
        pv.resolve(id, true, NOTE, vs, vg);
        _assertPaidWorker();
    }

    function test_revise_maxThreeRounds_thenVerdict() public {
        uint256 id = _setup(1);
        uint256[] memory one = new uint256[](1);
        for (uint8 r; r < 3; ++r) {
            (address[] memory s, bytes[] memory g) = _reviseSigs(id, NOTE, one);
            pv.requestRevision(id, NOTE, s, g);
            vm.warp(block.timestamp + 1 hours);
            vm.prank(worker); core.submit(id, keccak256(abi.encode(r)));
        }
        assertEq(_b(id).round, 3);
        (address[] memory s4, bytes[] memory g4) = _reviseSigs(id, NOTE, one);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        pv.requestRevision(id, NOTE, s4, g4);
        (s4, g4) = _verdictSigs(id, false, NOTE, one);
        pv.resolve(id, false, NOTE, s4, g4);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
    }

    function test_revise_worker_walksAway_depositBurns_reopens() public {
        uint256 id = _setup(1);
        uint256[] memory one = new uint256[](1);
        (address[] memory s, bytes[] memory g) = _reviseSigs(id, NOTE, one);
        pv.requestRevision(id, NOTE, s, g);
        vm.warp(block.timestamp + WORK + 1);
        core.reclaimAbandoned(id);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Open));
        assertEq(usdc.balanceOf(BURN), D);
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.cancel(id); // C5: everSubmitted blocks cancel
        _assertConservation();
    }

    function test_backup_cannotRevise() public {
        uint256 id = _post(address(pv), _panelWithBackups(3, 2 hours));
        _claimSubmit(id, ev);
        MADBountyCoreV2.Bounty memory b = _b(id);
        address[] memory s = new address[](1); s[0] = vm.addr(B0);
        bytes[] memory g = new bytes[](1);
        g[0] = _sign(B0, pv.reviseDigest(id, b.worker, b.evidenceHash, b.round, NOTE));
        vm.warp(block.timestamp + 5 hours);
        vm.expectRevert(PanelVerifierV2.BelowThreshold.selector);
        pv.requestRevision(id, NOTE, s, g);
    }

    // ------------------------------------------------------------------ reverse

    function test_reverse_byQuorum_inCooling() public {
        uint256 id = _setup(2);
        uint256[] memory two = new uint256[](2); two[0] = 0; two[1] = 4;
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, false, NOTE, two);
        // reverse before any reject: no valid intent
        (address[] memory rs, bytes[] memory rg) = _reverseSigs(id, NOTE, two);
        vm.expectRevert(PanelVerifierV2.NotRejected.selector);
        pv.reverse(id, NOTE, rs, rg);
        pv.resolve(id, false, NOTE, s, g);
        // one signature is not enough
        uint256[] memory one = new uint256[](1);
        (address[] memory s1, bytes[] memory g1) = _reverseSigs(id, NOTE, one);
        vm.expectRevert(PanelVerifierV2.BelowThreshold.selector);
        pv.reverse(id, NOTE, s1, g1);
        // a verdict signature is not a reverse signature
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.reverse(id, NOTE, s, g);
        pv.reverse(id, NOTE, rs, rg);
        _assertPaidWorker();
        assertTrue(_b(id).reversed);
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Reverse));
        _assertConservation();
    }

    function test_reverse_afterCooling_fails() public {
        uint256 id = _setup(1);
        uint256[] memory one = new uint256[](1);
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, false, NOTE, one);
        pv.resolve(id, false, NOTE, s, g);
        vm.warp(block.timestamp + 24 hours + 1);
        (s, g) = _reverseSigs(id, NOTE, one);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        pv.reverse(id, NOTE, s, g);
    }

    // ------------------------------------------------------------------ backup ladder

    function test_backupLadder_timing() public {
        uint256 id = _post(address(pv), _panelWithBackups(3, 2 hours));
        _claimSubmit(id, ev);
        uint256 sAt = core.submittedAt(id);
        assertEq(pv.backupActiveFrom(id, 0), sAt + 2 hours);
        assertEq(pv.backupActiveFrom(id, 1), sAt + 4 hours);
        vm.expectRevert(PanelVerifierV2.BadIndex.selector);
        pv.backupActiveFrom(id, 2);
        bytes32 d = pv.currentVerdictDigest(id, false, NOTE);
        bytes memory s0 = _sign(B0, d);
        bytes memory s1 = _sign(B1, d);
        vm.warp(sAt + 2 hours - 1);
        vm.expectRevert(AdapterBaseV2.TooEarly.selector);
        pv.resolveBackup(id, false, NOTE, 0, s0);
        vm.warp(sAt + 2 hours);
        vm.expectRevert(AdapterBaseV2.TooEarly.selector);
        pv.resolveBackup(id, false, NOTE, 1, s1);
        vm.expectRevert(PanelVerifierV2.BadSig.selector);
        pv.resolveBackup(id, false, NOTE, 0, s1); // B1's sig at index 0
        vm.expectRevert(PanelVerifierV2.BadIndex.selector);
        pv.resolveBackup(id, false, NOTE, 2, s1);
        vm.warp(sAt + 4 hours);
        pv.resolveBackup(id, false, NOTE, 1, s1);
        assertEq(uint8(_state(id)), uint8(MADBountyCoreV2.State.Rejected));
    }

    function test_backupLadder_panelStillValidLate_firstWins() public {
        uint256 id = _post(address(pv), _panelWithBackups(1, 2 hours));
        _claimSubmit(id, ev);
        vm.warp(block.timestamp + 5 hours);
        uint256[] memory one = new uint256[](1);
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, true, NOTE, one);
        pv.resolve(id, true, NOTE, s, g);
        _assertPaidWorker();
        bytes memory b0 = _sign(B0, pv.currentVerdictDigest(id, false, NOTE));
        vm.expectRevert(AdapterBaseV2.NotSubmitted.selector);
        pv.resolveBackup(id, false, NOTE, 0, b0);
    }

    function test_backupLadder_restartsEachRound() public {
        uint256 id = _post(address(pv), _panelWithBackups(1, 2 hours));
        _claimSubmit(id, ev);
        uint256[] memory one = new uint256[](1);
        (address[] memory s, bytes[] memory g) = _reviseSigs(id, NOTE, one);
        vm.warp(block.timestamp + 3 hours);
        pv.requestRevision(id, NOTE, s, g);
        vm.warp(block.timestamp + 10 hours);
        vm.prank(worker); core.submit(id, keccak256("v2"));
        // the ladder counts from the NEW stored submittedAt
        bytes memory b0 = _sign(B0, pv.currentVerdictDigest(id, true, NOTE));
        vm.expectRevert(AdapterBaseV2.TooEarly.selector);
        pv.resolveBackup(id, true, NOTE, 0, b0);
        vm.warp(block.timestamp + 2 hours);
        pv.resolveBackup(id, true, NOTE, 0, b0);
        _assertPaidWorker();
    }

    function test_backup_cannotReverse() public {
        uint256 id = _post(address(pv), _panelWithBackups(2, 2 hours));
        _claimSubmit(id, ev);
        vm.warp(block.timestamp + 2 hours);
        pv.resolveBackup(id, false, NOTE, 0, _sign(B0, pv.currentVerdictDigest(id, false, NOTE)));
        MADBountyCoreV2.Bounty memory b = _b(id);
        address[] memory s = new address[](1); s[0] = vm.addr(B0);
        bytes[] memory g = new bytes[](1);
        g[0] = _sign(B0, pv.reverseDigest(id, b.worker, b.evidenceHash, b.round, NOTE));
        vm.expectRevert(PanelVerifierV2.BelowThreshold.selector);
        pv.reverse(id, NOTE, s, g);
    }

    function test_plainPanel_noBackups() public {
        uint256 id = _setup(1);
        vm.expectRevert(PanelVerifierV2.BadIndex.selector);
        pv.resolveBackup(id, true, NOTE, 0, "");
    }

    // ------------------------------------------------------------------ silence / unconfigured

    function test_silentPanel_timeoutPaysWorker() public {
        uint256 id = _setup(3);
        vm.warp(block.timestamp + REVIEW + 1);
        core.payOnTimeout(id);
        _assertPaidWorker();
        assertEq(uint8(_b(id).resolvedBy), uint8(MADBountyCoreV2.ResolvedBy.Timeout));
    }

    /// D-6: core refuses an unconfigured adapter of this core, so the "never configured" state is unreachable.
    function test_unconfigured_postReverts() public {
        MADBountyCoreV2.Params memory p = _params(address(pv), "");
        vm.prank(agent);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
    }

    /// batch children each get an independent atomic config through onPost
    function test_postBatch_configuresEachChild() public {
        MADBountyCoreV2.Params[] memory c = new MADBountyCoreV2.Params[](3);
        for (uint256 i; i < 3; ++i) c[i] = _params(address(pv), _panel(uint8(i + 1)));
        vm.prank(agent);
        core.postBatch(MADBountyCoreV2.ParentSpec(keccak256("parent")), c);
        for (uint256 i = 1; i <= 3; ++i) assertEq(pv.threshold(i), uint8(i));
    }

    // ------------------------------------------------------------------ windows / fuzz

    function test_verdictAfterReviewDeadline_tooLate_timeoutPays() public {
        uint256 id = _setup(1);
        uint256[] memory one = new uint256[](1);
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, false, NOTE, one);
        vm.warp(block.timestamp + REVIEW + 1);
        vm.expectRevert(MADBountyCoreV2.TooLate.selector);
        pv.resolve(id, false, NOTE, s, g);
        core.payOnTimeout(id);
        _assertPaidWorker();
    }

    function test_postFor_configuresAtomically() public {
        uint256 fk = 0xF00D;
        address funder = vm.addr(fk);
        usdc.mint(funder, R);
        vm.prank(funder); usdc.approve(address(core), type(uint256).max);
        MADBountyCoreV2.Params memory p = _params(address(pv), _panel(2));
        p.funder = funder;
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sign(fk, core.fundPostDigest(funder, agent, core.paramsHash(p), 0, dl));
        vm.prank(agent);
        uint256 id = core.postFor(p, dl, sig);
        assertEq(pv.threshold(id), 2);
    }

    /// any subset of size >= m, sorted, accepts; any subset below m reverts
    function testFuzz_quorumSubsets(uint8 mask, uint8 m) public {
        m = uint8(bound(m, 1, 5));
        mask = uint8(bound(mask, 1, 31));
        uint256 id = _setup(m);
        uint256 cnt;
        for (uint256 i; i < 5; ++i) if (mask & (1 << i) != 0) ++cnt;
        uint256[] memory idx = new uint256[](cnt);
        uint256 k;
        for (uint256 i; i < 5; ++i) if (mask & (1 << i) != 0) idx[k++] = i;
        (address[] memory s, bytes[] memory g) = _verdictSigs(id, true, NOTE, idx);
        if (cnt < m) vm.expectRevert(PanelVerifierV2.BelowThreshold.selector);
        pv.resolve(id, true, NOTE, s, g);
        if (cnt >= m) _assertPaidWorker();
    }
}
