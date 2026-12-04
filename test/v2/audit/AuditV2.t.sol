// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Phase 8 independent internal audit of src/v2/* and periphery/src/v2/* (audit/v2-internal/REPORT.md).
/// Every test here is self-contained: it builds its own core + router and asserts SPEC behaviour or
/// demonstrates a concrete finding. Nothing outside test/v2/audit/ is touched.

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../../MADBountyCore.t.sol";
import {FeeRouter} from "../../../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2, BountyVaultV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "../../../periphery/src/v2/AdapterBaseV2.sol";
import {MADReceiptsV2} from "../../../periphery/src/v2/MADReceiptsV2.sol";

contract AuditMAD {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    function mint(address to, uint256 a) external { balanceOf[to] += a; totalSupply += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; _move(f, to, a); return true;
    }
    function burn(uint256 a) external { balanceOf[msg.sender] -= a; totalSupply -= a; }
    function _move(address f, address to, uint256 a) internal { balanceOf[f] -= a; balanceOf[to] += a; }
}

contract AuditGenesis {
    address public token;
    function setToken(address t) external { token = t; }
}

/// Records the bounty vault's token balance at `onPost` time. Used to compare the single-post path with
/// the batch path (AUD-3).
contract VaultProbeAdapter is AdapterBaseV2 {
    mapping(uint256 => uint256) public vaultBalAtPost;
    mapping(uint256 => bool) internal _set;

    constructor(MADBountyCoreV2 c) AdapterBaseV2(c) {}

    function isConfigured(uint256 id) public view override returns (bool) { return _set[id]; }

    function _configure(uint256 id, MADBountyCoreV2.Bounty memory b, bytes calldata) internal override {
        _set[id] = true;
        vaultBalAtPost[id] = IERC20V2(address(core.usdc())).balanceOf(address(b.vault));
    }
}

address constant BURN_ADDR = 0x000000000000000000000000000000000000dEaD;

contract AuditV2Base is Test {
    MockUSDC usdc;
    AuditMAD mad;
    AuditGenesis genesis;
    FeeRouter router;
    MADBountyCoreV2 core;

    address ops = makeAddr("ops");
    address feeAdmin = makeAddr("feeAdmin");
    address team = makeAddr("team");
    address poster = makeAddr("poster");
    address funder;
    address worker = makeAddr("worker");
    address referrer = makeAddr("referrer");
    address stranger = makeAddr("stranger");

    uint256 vk = 0xB0B;
    address verifier;

    uint256 constant R = 100e6;      // $100 reward
    uint256 constant D = 10e6;       // $10 deposit (10%)
    uint256 constant FEE = R * 500 / 10_000;   // 5%

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new MockUSDC();
        mad = new AuditMAD();
        genesis = new AuditGenesis();
        address[] memory t = new address[](1);
        t[0] = team;
        router = new FeeRouter(IERC20(address(usdc)), ops, t, address(genesis));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), feeAdmin,
            "https://madbounty.org/manual/v2.txt", keccak256("manual-v2"));
        router.setCore(address(core));
        genesis.setToken(address(mad));
        verifier = vm.addr(vk);
        funder = vm.addr(0xF00D);

        address[6] memory people = [poster, funder, worker, stranger, referrer, team];
        for (uint256 i; i < people.length; ++i) {
            usdc.mint(people[i], 10_000_000e6);
            vm.prank(people[i]); usdc.approve(address(core), type(uint256).max);
            mad.mint(people[i], 10_000_000e18);
            vm.prank(people[i]); mad.approve(address(core), type(uint256).max);
        }
    }

    function _p(uint96 r, uint96 d) internal view returns (MADBountyCoreV2.Params memory p) {
        p.verifier = verifier;
        p.reward = r;
        p.deposit = d;
        p.workWindow = 1 days;
        p.reviewWindow = 1 days;
        p.openUntil = uint64(block.timestamp + 30 days);
        p.specHash = keccak256("spec");
    }

    function _post(uint96 r, uint96 d) internal returns (uint256 id) {
        vm.prank(poster);
        id = core.post(_p(r, d));
    }

    function _claimSubmit(uint256 id, address w) internal {
        vm.prank(w); core.claim(id, 0, "");
        vm.prank(w); core.submit(id, keccak256("ev"));
    }

    function _b(uint256 id) internal view returns (MADBountyCoreV2.Bounty memory) { return core.getBounty(id); }

    /// vault balance == live escrow for the state + owedTotal[id]; core never keeps tokens
    function _vaultConserved(uint256 id) internal view returns (bool) {
        MADBountyCoreV2.Bounty memory b = _b(id);
        uint256 bal = b.asset == MADBountyCoreV2.Asset.USDC
            ? usdc.balanceOf(address(b.vault)) : mad.balanceOf(address(b.vault));
        uint256 live;
        if (b.state == MADBountyCoreV2.State.Open) live = b.reward;
        else if (b.state == MADBountyCoreV2.State.Claimed || b.state == MADBountyCoreV2.State.Submitted
            || b.state == MADBountyCoreV2.State.Rejected) live = uint256(b.reward) + b.deposit;
        return bal == live + core.owedTotal(id);
    }

    function _unblacklist(address a) internal {
        vm.store(address(usdc), keccak256(abi.encode(a, uint256(2))), bytes32(0));
    }
}

// ======================================================================= AUD-1: MAX_BATCH reachability

contract AuditBatchGasTest is AuditV2Base {
    /// AUD-1 (Info): MAX_BATCH = 150 is a sanity cap, not a reachable batch size. Measures the marginal
    /// cost of one extra child and reports the largest children count that fits Base's 30M block gas limit.
    function test_AUD1_measure_max_children_per_tx() public {
        uint256[3] memory ns = [uint256(2), 10, 25];
        uint256 baseGas;
        uint256 lastPerChild;
        for (uint256 k; k < ns.length; ++k) {
            uint256 n = ns[k];
            MADBountyCoreV2.Params[] memory kids = new MADBountyCoreV2.Params[](n);
            for (uint256 i; i < n; ++i) {
                kids[i] = _p(1e6, 1e5);       // the cheapest legal child ($1 reward, $0.10 deposit)
                kids[i].parentId = 0;
            }
            MADBountyCoreV2.ParentSpec memory ps = MADBountyCoreV2.ParentSpec({specHash: keccak256("parent")});
            vm.prank(poster);
            uint256 g0 = gasleft();
            core.postBatch(ps, kids);
            uint256 used = g0 - gasleft();
            console.log("batch n =", n, "gas =", used);
            if (k == 0) baseGas = used;
            if (k == ns.length - 1) lastPerChild = (used - baseGas) / (n - ns[0]);
        }
        uint256 maxN = (30_000_000 - baseGas) / lastPerChild + ns[0];
        console.log("marginal gas per child =", lastPerChild);
        console.log("max children in a 30M-gas block (est) =", maxN);
        // finding: the documented 150 does not fit; a real tx simply cannot be mined above the block limit
        assertGt(maxN, 0, "measurement");   // the number itself is the finding (see REPORT.md)
    }
}

// ======================================================================= AUD-2: C8 fail-open on verifier contracts

contract AuditC8Test is AuditV2Base {
    /// AUD-2 (Low, exploit demo): `_checkVerifierCore` is fail-OPEN. A contract verifier that does not expose
    /// `core()` never gets the C8 check and never needs `verifierInit`, so a bounty can be posted naming an
    /// address that can never call settle/reject. It is then decided only by silence (payOnTimeout) or by the
    /// expiry burn. Poster self-harm, but C8's stated guarantee ("post reverts if the verifier reports a
    /// different core()") does not cover this shape, and a worker has no on-chain way to know the verifier is
    /// inert beyond isConfigured() == false on adapters it does not control.
    function test_AUD2_contractVerifierWithoutCore_isAccepted() public {
        MADBountyCoreV2.Params memory p = _p(uint96(R), uint96(D));
        p.verifier = address(usdc);           // has code, no core(), no onPost
        p.verifierInit = "";                  // C8 would demand init for an adapter of THIS core
        vm.prank(poster);
        uint256 id = core.post(p);            // does NOT revert: fail-open
        assertEq(uint256(core.stateOf(id)), uint256(MADBountyCoreV2.State.Open), "posted");

        _claimSubmit(id, worker);
        // nobody can ever settle: the only exit is silence
        vm.warp(block.timestamp + 1 days + 1);
        core.payOnTimeout(id);
        assertEq(uint256(core.stateOf(id)), uint256(MADBountyCoreV2.State.Paid), "silence pays");
        assertEq(usdc.balanceOf(worker), 10_000_000e6 + R - FEE, "worker paid by silence");
    }

    /// Control: an adapter of THIS core is held to the C8 rule (init required, core must match).
    function test_AUD2_control_adapterOfThisCore_needsInit() public {
        VaultProbeAdapter ad = new VaultProbeAdapter(core);
        MADBountyCoreV2.Params memory p = _p(uint96(R), uint96(D));
        p.verifier = address(ad);
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
    }
}

// ======================================================================= AUD-3: batch onPost ordering

contract AuditOnPostOrderTest is AuditV2Base {
    /// AUD-3 (Info): `post` funds the vault BEFORE calling onPost; `postBatch` calls onPost first and funds
    /// each vault afterwards. An adapter that reads the vault in onPost therefore sees 0 on the batch path.
    /// No shipped adapter reads the vault, so this is a latent trap for third-party adapters, not a bug today.
    function test_AUD3_batch_onPost_sees_unfunded_vault() public {
        VaultProbeAdapter ad = new VaultProbeAdapter(core);

        MADBountyCoreV2.Params memory p = _p(uint96(R), uint96(D));
        p.verifier = address(ad);
        p.verifierInit = hex"01";
        vm.prank(poster);
        uint256 single = core.post(p);
        assertEq(ad.vaultBalAtPost(single), R, "single post: vault funded before onPost");

        MADBountyCoreV2.Params[] memory kids = new MADBountyCoreV2.Params[](2);
        for (uint256 i; i < 2; ++i) {
            kids[i] = _p(uint96(R), uint96(D));
            kids[i].verifier = address(ad);
            kids[i].verifierInit = hex"01";
        }
        MADBountyCoreV2.ParentSpec memory ps = MADBountyCoreV2.ParentSpec({specHash: keccak256("parent")});
        vm.prank(poster);
        uint256 pid = core.postBatch(ps, kids);
        uint256[] memory ids = core.childrenOf(pid);
        assertEq(ad.vaultBalAtPost(ids[0]), 0, "batch post: vault still empty during onPost");
        assertEq(usdc.balanceOf(address(_b(ids[0]).vault)), R, "and funded right after");
    }
}

// ======================================================================= AUD-4: hardDeadline scope

contract AuditHardDeadlineTest is AuditV2Base {
    /// AUD-4 (Info): V2-SPEC C4 says hardDeadline "caps total life". It only gates `requestRevision`:
    /// the last permitted submission still buys a full reviewWindow on top of it, so a bounty's review
    /// phase can (and here does) end after hardDeadline. Revisions themselves are correctly capped.
    /// NOTE for test authors: `vm.warp(block.timestamp + X)` twice in one test is a no-op on forge 1.5.1
    /// with via_ir (TIMESTAMP caching), so every warp here targets an absolute stored deadline.
    function test_AUD4_review_can_run_past_hardDeadline() public {
        uint256 id = _post(uint96(R), uint96(D));
        uint256 t0 = block.timestamp;
        vm.prank(worker); core.claim(id, 0, "");
        assertEq(_b(id).hardDeadline, uint64(t0 + 1 days + 3 * (1 days + 1 days)), "hardDeadline formula");

        for (uint256 i; i < 3; ++i) {
            vm.warp(_b(id).deadline);                     // submit at the last second of the work window
            vm.prank(worker); core.submit(id, keccak256("ev"));
            vm.warp(_b(id).deadline);                     // revise at the last second of review
            vm.prank(verifier); core.requestRevision(id, keccak256("note"));
        }
        assertEq(core.roundOf(id), 3, "3 revisions used");
        assertEq(_b(id).deadline, _b(id).hardDeadline, "round-3 work deadline == hardDeadline");

        vm.warp(_b(id).deadline);                          // submit right at the hard deadline
        vm.prank(worker); core.submit(id, keccak256("final"));
        assertGt(uint256(_b(id).deadline), uint256(_b(id).hardDeadline), "review deadline exceeds hardDeadline");
        assertEq(uint256(_b(id).deadline) - uint256(_b(id).hardDeadline), 1 days, "by exactly one reviewWindow");

        // and a 4th revision is refused, so hardDeadline does bound the revision count
        vm.prank(verifier);
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        core.requestRevision(id, keccak256("note4"));
    }
}

// ======================================================================= AUD-5/6/7: fund-flow conservation

contract AuditFlowTest is AuditV2Base {
    /// AUD-5 (regression proof): the owed/retry paths keep the vault conserved and the router backed.
    /// USDC cannot be pushed out of a blacklisted vault, so BOTH the worker payout and the fee land in `owed`;
    /// withdraw() and retryFee() complete them later and retryFee books the fee exactly once.
    function test_AUD5_failedOutboundPays_becomeOwed_thenComplete() public {
        uint256 id = _post(uint96(R), uint96(D));
        _claimSubmit(id, worker);
        address vault = address(_b(id).vault);

        usdc.blacklist(vault);                       // vault can no longer move USDC out
        vm.prank(verifier); core.settle(id, true, 0); // settle must NOT revert

        assertEq(uint256(core.stateOf(id)), uint256(MADBountyCoreV2.State.Paid), "paid");
        assertEq(core.owed(id, worker), R + D - FEE, "worker payout owed");
        assertEq(core.owed(id, address(router)), FEE, "fee owed to router");
        assertEq(core.owedTotal(id), R + D, "owedTotal");
        assertTrue(_vaultConserved(id), "vault == owed while blocked");
        assertEq(router.reserve(), 0, "nothing booked yet");
        assertEq(core.unbookedFeeTotal(), 0, "and nothing unbooked");

        _unblacklist(vault);
        vm.prank(worker); core.withdraw(id);
        assertEq(usdc.balanceOf(worker), 10_000_000e6 + R - FEE, "worker paid on withdraw");
        assertEq(core.owedTotal(id), FEE, "fee still owed");

        core.retryFee(id);                            // permissionless
        assertEq(usdc.balanceOf(address(router)), FEE, "fee delivered");
        assertEq(router.reserve(), FEE, "fee booked to reserve (pre-launch, no referrer, not team)");
        assertEq(router.allocationOf(funder), 0, "poster is not the funder: no allocation");
        assertEq(router.allocationOf(poster), uint256(FEE) * 1e18 / router.P0(), "allocation keyed on the funder");
        assertEq(core.owedTotal(id), 0, "nothing left owed");
        assertTrue(_vaultConservedAfterEmpty(id), "vault emptied exactly");
        assertTrue(core.unbookedFeeTotal() == 0, "booked on the first try");
    }

    function _vaultConservedAfterEmpty(uint256 id) internal view returns (bool) {
        MADBountyCoreV2.Bounty memory b = _b(id);
        return usdc.balanceOf(address(b.vault)) == 0 && core.owedTotal(id) == 0;
    }

    /// AUD-6 (regression proof): MAD asset — fee is burned, worker gets R-fee+D, router untouched.
    function test_AUD6_madAsset_feeBurns_routerUntouched() public {
        core.setMad(address(mad));
        MADBountyCoreV2.Params memory p = _p(uint96(R), uint96(D));
        p.asset = MADBountyCoreV2.Asset.MAD;
        p.reward = uint96(100_000e18);
        p.deposit = uint96(10_000e18);
        vm.prank(poster);
        uint256 id = core.post(p);
        uint256 supplyBefore = mad.totalSupply();

        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("ev"));
        vm.prank(verifier); core.settle(id, true, 0);

        uint256 fee = uint256(100_000e18) * 500 / 10_000;
        assertEq(uint256(core.feeBpsOf(id)), 500, "fee locked at post");
        assertEq(mad.totalSupply(), supplyBefore - fee, "fee burned from supply");
        assertEq(mad.balanceOf(worker), 10_000_000e18 + 100_000e18 - fee, "worker paid");
        assertEq(usdc.balanceOf(address(router)), 0, "router untouched by a MAD bounty");
        assertTrue(_vaultConserved(id), "vault conserved");
    }

    /// AUD-7 (regression proof): referral is 10% of the fee, to `referrer`, and only when != funder.
    function test_AUD7_referral_split_and_selfReferralGap() public {
        // referrer == funder (self-referral): pays nothing
        MADBountyCoreV2.Params memory p = _p(uint96(R), uint96(D));
        p.funder = funder;
        p.referrer = funder;
        bytes memory sig = _fundSig(p);
        vm.prank(poster); uint256 id = core.postFor(p, block.timestamp + 1 hours, sig);
        _claimSubmit(id, worker);
        vm.recordLogs();
        vm.prank(verifier); core.settle(id, true, 0);
        assertEq(router.referralOwed(funder), 0, "self-referral pays nothing");
        assertEq(router.reserve(), FEE, "whole fee to reserve");

        // referrer != funder: 10% of the fee
        p = _p(uint96(R), uint96(D));
        p.funder = funder;
        p.referrer = referrer;
        sig = _fundSig(p);
        vm.prank(poster); id = core.postFor(p, block.timestamp + 1 hours, sig);
        _claimSubmit(id, worker);
        vm.prank(verifier); core.settle(id, true, 0);
        uint256 refShare = FEE * 1000 / 10_000;
        assertEq(router.referralOwed(referrer), refShare, "referrer gets 10% of fee");
        assertEq(router.reserve(), FEE + (FEE - refShare), "rest to reserve");
        vm.prank(referrer); router.claimReferral();
        assertEq(usdc.balanceOf(referrer), 10_000_000e6 + refShare, "referrer paid");
    }

    function _fundSig(MADBountyCoreV2.Params memory p) internal view returns (bytes memory) {
        uint256 nonce = core.fundNonce(funder);
        bytes32 digest = core.fundPostDigest(funder, poster, core.paramsHash(p), nonce, block.timestamp + 1 hours);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xF00D, digest);
        require(vm.addr(0xF00D) == funder, "funder key");
        return abi.encodePacked(r, s, v);
    }
}

// ======================================================================= AUD-8: receipts attribution

contract AuditReceiptsAttributionTest is AuditV2Base {
    /// AUD-8 (Info): MADReceiptsV2 books `verifierStats[..].silent` against whatever address the POSTER named
    /// as `verifier`. A stranger's record can therefore be polluted for the price of one fee (~5% of R): the
    /// poster names the victim as verifier on a bounty nobody will judge, is its own worker, and waits out the
    /// silence. Display-only today (the scorer weights funder usdcFeePaid), but it is an unauthenticated write
    /// into someone else's reputation record.
    function test_AUD8_anyone_can_pollute_a_verifiers_silent_count() public {
        MADReceiptsV2 rec = new MADReceiptsV2(core);
        address victim = makeAddr("victim");
        MADBountyCoreV2.Params memory p = _p(uint96(R), uint96(D));
        p.verifier = victim;
        vm.prank(poster);
        uint256 id = core.post(p);

        _claimSubmit(id, poster);                 // the attacker is its own worker
        vm.warp(_b(id).deadline + 1);
        core.payOnTimeout(id);
        rec.record(id);

        assertEq(rec.verifierStats(victim, MADBountyCoreV2.Asset.USDC).silent, 1, "victim got a silent mark");
        assertEq(rec.verifierStats(victim, MADBountyCoreV2.Asset.USDC).judged, 0, "and no verdict");
        assertEq(10_000_000e6 - usdc.balanceOf(poster), FEE, "cost of one mark == the fee");
    }
}

// ======================================================================= AUD-9: residual poster exit gap

contract AuditPosterExitTest is AuditV2Base {
    /// AUD-9 (Info, design gap already flagged by the owner): once ANY submission exists, the funder can never
    /// get its reward back — `cancel` reverts BadState (C5) and `refundExpired` BURNS R. A worker can create that
    /// state deliberately for the price of its deposit: submit, wait for a revision, then abandon. `reclaimAbandoned`
    /// burns D (10% of R) and reopens the bounty with `everSubmitted` still set. The funder's only remaining exits
    /// are "a new worker completes it" or "burn R". No attacker profit, so this is griefing, not theft.
    function test_AUD9_abandonAfterSubmit_locksTheFundersRewardForever() public {
        uint256 id = _post(uint96(R), uint96(D));
        _claimSubmit(id, worker);
        vm.prank(verifier); core.requestRevision(id, keccak256("fix"));   // state Claimed, round 1

        vm.warp(_b(id).deadline + 1);                    // worker walks away from the revision
        core.reclaimAbandoned(id);                        // permissionless; burns the worker's D
        assertEq(uint256(core.stateOf(id)), uint256(MADBountyCoreV2.State.Open), "reopened");
        assertTrue(_b(id).everSubmitted, "everSubmitted is permanent");
        assertEq(usdc.balanceOf(BURN_ADDR), D, "worker lost exactly D");
        assertTrue(_vaultConserved(id), "vault = R only");

        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        core.cancel(id);                                  // the funder can never cancel again

        vm.warp(_b(id).openUntil + 1);
        core.refundExpired(id);                           // the only "exit" left burns R
        assertEq(uint256(core.stateOf(id)), uint256(MADBountyCoreV2.State.Burned), "R burned, not returned");
        assertEq(usdc.balanceOf(BURN_ADDR), D + R, "R joined D at the burn address");
        assertTrue(_vaultConserved(id), "vault emptied");
    }
}
