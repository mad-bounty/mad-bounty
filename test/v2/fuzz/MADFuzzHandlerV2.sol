// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// v2 port of audit/fuzz/harness/MADFuzzHandler.sol (v1). One stateful handler shared by Foundry
/// (test/v2/fuzz/FuzzInvariantV2.t.sol), medusa and echidna (audit/fuzz/v2/{medusa.json,echidna.yaml}).
///
/// Every core call goes through _exec: snapshot all tracked balances (USDC + MAD), every vault, every owed
/// entry, unbookedFee and the router's books; run the call as the chosen actor; then check the exact per-entry-point
/// state transition, the exact value delta per party (balance + owed, in the bounty's asset), per-call
/// conservation, "other bounties untouched", signature freshness (id/worker/evidence/round bound), and the exact
/// FeeRouter booking (referral / ops / reserve / allocation). Any mismatch latches `violated` + a reason.
/// No forge-std: only cheatcodes that Foundry, medusa and echidna all implement (warp, prank, sign, addr).

import {MADBountyCoreV2, BountyVaultV2, IERC20V2, IFeeRouterV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "../../../src/v2/FeeRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IHevm {
    function warp(uint256) external;
    function prank(address) external;
    function sign(uint256, bytes32) external returns (uint8, bytes32, bytes32);
    function addr(uint256) external returns (address);
    // Foundry-only (guidedBookFee); medusa/echidna do not implement these.
    function mockCallRevert(address, bytes calldata, bytes calldata) external;
    function clearMockedCalls() external;
}

/// USDC-like: pausable, blacklist checks from / to / msg.sender (FiatToken semantics).
contract FuzzUSDCv2 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => bool) public blacklisted;
    bool public paused;
    uint256 public totalSupply;
    address public immutable admin;
    constructor() { admin = msg.sender; }
    modifier onlyAdmin() { require(msg.sender == admin, "admin"); _; }
    function mint(address to, uint256 a) external onlyAdmin { balanceOf[to] += a; totalSupply += a; }
    function setAllowance(address o, address s, uint256 a) external onlyAdmin { allowance[o][s] = a; }
    function setBlacklist(address a, bool b) external onlyAdmin { blacklisted[a] = b; }
    function setPaused(bool p) external onlyAdmin { paused = p; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; _move(f, to, a); return true;
    }
    function _move(address f, address to, uint256 a) internal {
        require(!paused, "paused");
        require(!blacklisted[f] && !blacklisted[to] && !blacklisted[msg.sender], "blacklisted");
        balanceOf[f] -= a; balanceOf[to] += a;
    }
}

/// MAD-like: real supply burn; transfers and burns can be paused independently.
contract FuzzMADv2 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    bool public paused;
    bool public burnPaused;
    address public immutable admin;
    constructor() { admin = msg.sender; }
    modifier onlyAdmin() { require(msg.sender == admin, "admin"); _; }
    function mint(address to, uint256 a) external onlyAdmin { balanceOf[to] += a; totalSupply += a; }
    function setAllowance(address o, address s, uint256 a) external onlyAdmin { allowance[o][s] = a; }
    function setPaused(bool p) external onlyAdmin { paused = p; }
    function setBurnPaused(bool p) external onlyAdmin { burnPaused = p; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { _move(msg.sender, to, a); return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; _move(f, to, a); return true;
    }
    function burn(uint256 a) external { require(!burnPaused, "burn paused"); balanceOf[msg.sender] -= a; totalSupply -= a; }
    function _move(address f, address to, uint256 a) internal { require(!paused, "paused"); balanceOf[f] -= a; balanceOf[to] += a; }
}

contract GenesisStubV2 {
    address public token;
    constructor(address t) { token = t; }
}

/// ERC-1271 verifier wallet (owner key signs).
contract Wallet1271V2 {
    address public immutable owner;
    constructor(address o) { owner = o; }
    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        if (sig.length != 65) return 0xffffffff;
        bytes32 r = bytes32(sig[0:32]); bytes32 s = bytes32(sig[32:64]); uint8 v = uint8(sig[64]);
        return ecrecover(h, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// v2 adapter stand-in: reports core(), must be configured via onPost, acts as verifier only for its owner.
contract AdapterV2Stub {
    address public immutable core;
    address public immutable owner;
    mapping(uint256 => bool) public configured;
    constructor(address c, address o) { core = c; owner = o; }
    function onPost(uint256 id, address, bytes calldata) external { require(msg.sender == core, "core"); configured[id] = true; }
    function settle(uint256 id, bool a, bytes32 n) external { require(msg.sender == owner, "own"); MADBountyCoreV2(core).settle(id, a, n); }
    function revise(uint256 id, bytes32 n) external { require(msg.sender == owner, "own"); MADBountyCoreV2(core).requestRevision(id, n); }
    function reverse(uint256 id, bytes32 n) external { require(msg.sender == owner, "own"); MADBountyCoreV2(core).reverse(id, n); }
}

/// An adapter bound to some other core (C8: must be refused by post).
contract ForeignAdapterV2 { address public core = address(0xC0FFEE); }

contract MADFuzzHandlerV2 {
    IHevm internal constant vm = IHevm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    address internal constant BURN = 0x000000000000000000000000000000000000dEaD;
    uint256 internal constant NP = 14;
    uint256 internal constant BPS = 10_000;

    enum K { Cancel, Expire, Claim, Submit, Reclaim, AcceptV, RejectV, AcceptSig, RejectSig, ReviseV, ReviseSig,
        Timeout, ReverseV, ReverseSig, Final, Extend, Withdraw, RetryBurn, RetryFee, BookFee }
    uint256 internal constant NK = 20;
    // non-_exec counters
    enum P { Post, PostFor, PostBatch, PostBatchFor, LowerFee, ClaimReferral, ClaimOps, Sunset, ClaimRefund,
        InvalidPostRefused, GriefRefused, FundSigReplayRefused, Unbooked, OwedCredited, GasGriefCalls, ReopenExtended }
    uint256 internal constant NPC = 16;

    MADBountyCoreV2 public core;
    FeeRouter public router;
    FuzzUSDCv2 public usdc;
    FuzzMADv2 public mad;
    GenesisStubV2 public genesis;
    Wallet1271V2 public wallet;
    AdapterV2Stub public adapter;
    ForeignAdapterV2 public foreign;

    uint256 internal constant V0K = 0xA11CE;
    uint256 internal constant V1K = 0xB0B0B;   // also the ERC-1271 wallet owner
    uint256 internal constant AUTHK = 0xA0A0A;
    uint256 internal constant FK = 0xF00D;     // separate funder (postFor / postBatchFor)
    address public v0; address public v1; address public authSigner; address public funderF;
    address public constant OPS = address(0x0B5);
    address public constant FEEADMIN = address(0xFEEAD);

    // tracked parties:
    // 0 agentA | 1 agentB (router team) | 2 funderF | 3 workerA | 4 workerB | 5 griefer | 6 v0 | 7 v1
    // 8 referrer | 9 router | 10 BURN | 11 ops | 12 wallet1271 | 13 adapter
    address[14] public T;
    uint256[] public ids;
    uint256[] public pids;
    uint256 public usdcMinted;
    uint256 public madMinted;

    // ---- latches / ghosts
    bool public violated;
    string public why;
    uint256 public why_id;
    mapping(uint256 => uint256) public terminalEntries;
    mapping(uint256 => mapping(address => uint256)) public credited;
    mapping(uint256 => mapping(address => uint256)) public withdrawnAmt;
    mapping(uint256 => mapping(address => bool)) public authUsedGhost;
    uint256 public funderPaidAfterSubmit;
    uint256 public gasGriefOwed;
    uint256 public refundsPaid;
    uint256 public minFeeSeen = 500;
    uint256 public referralClaimed;
    mapping(address => uint256) public refGhost;   // expected router.referralOwed per address
    bool internal lastFundedUsed;
    bytes internal lastFundedSig;
    uint256 internal lastFundedDl;
    address internal lastFundedPoster;

    struct Sig { uint8 kind; uint256 id; address worker; bytes32 ev; uint8 round; bool accept; bytes32 note; bytes sig; }
    Sig[] internal bank;          // 0 verdict, 1 revise, 2 reverse
    struct FSig { bytes32 kindHash; uint256 deadline; bytes sig; address poster; bytes32 ph; }
    FSig[] internal fbank;
    MADBountyCoreV2.Params[] internal lastFundedParams; // params used for the most recent postFor (for replay)

    // pending signature binding for the call in flight
    bool internal sigActive;
    Sig internal pending;

    uint256[20] public okCount;
    uint256[16] public pCount;
    uint256 public callsTotal;
    bool internal gasMode;

    struct Snap {
        uint256[14] u; uint256[14] m; uint256 madSupply; uint256 usdcSupply;
        uint256[] vbal; uint8[] st; uint256[][] owed; uint256[] unbooked;
    }
    struct RB {
        uint256 gmv; uint256 reserve; uint256 ops; uint256 payables; uint256 allocTotal; uint256 allocF;
        uint256 refR; uint256 extNet; uint256 unbookedTotal; uint256 bal; bool sunsetted; bool launched;
    }

    constructor() {
        usdc = new FuzzUSDCv2();
        mad = new FuzzMADv2();
        genesis = new GenesisStubV2(address(mad));
        address[] memory team = new address[](1);
        team[0] = address(0xA6E1);
        router = new FeeRouter(IERC20(address(usdc)), OPS, team, address(genesis));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), FEEADMIN, "ipfs://m2", bytes32(0));
        router.setCore(address(core));
        core.setMad(address(mad));
        v0 = vm.addr(V0K); v1 = vm.addr(V1K); authSigner = vm.addr(AUTHK); funderF = vm.addr(FK);
        wallet = new Wallet1271V2(v1);
        adapter = new AdapterV2Stub(address(core), address(this));
        foreign = new ForeignAdapterV2();
        T = [address(0xA6E0), address(0xA6E1), funderF, address(0xB0E0), address(0xB0E1), address(0x6E1EF), v0, v1,
            address(0x4EF), address(router), BURN, OPS, address(wallet), address(adapter)];
        for (uint256 i; i < 6; i++) {
            usdc.mint(T[i], 100_000e6); usdcMinted += 100_000e6;
            usdc.setAllowance(T[i], address(core), type(uint256).max);
            mad.mint(T[i], 50_000_000e18); madMinted += 50_000_000e18;
            mad.setAllowance(T[i], address(core), type(uint256).max);
        }
    }

    // ================================================================ utils
    function _bd(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) { return lo + x % (hi - lo + 1); }
    function _b(uint256 id) internal view returns (MADBountyCoreV2.Bounty memory) { return core.getBounty(id); }
    function _id(uint256 s) internal view returns (uint256) {
        if (ids.length == 0) return 1;
        if (s % 16 == 0) return core.nextId() + (s >> 4) % 2;          // occasionally a nonexistent id
        return ids[(s >> 4) % ids.length];
    }
    function _idIn(uint256 s, MADBountyCoreV2.State st) internal view returns (uint256) {
        if (s % 7 == 0 || ids.length == 0) return _id(s >> 3);
        uint256 n;
        for (uint256 i; i < ids.length; i++) if (core.stateOf(ids[i]) == st) n++;
        if (n == 0) return _id(s >> 3);
        uint256 k = (s >> 3) % n;
        for (uint256 i; i < ids.length; i++) if (core.stateOf(ids[i]) == st) { if (k == 0) return ids[i]; k--; }
        return _id(s);
    }
    function _fail(string memory r, uint256 id) internal { if (!violated) { violated = true; why = r; why_id = id; } }
    function _idx(address a) internal view returns (uint256) { for (uint256 i; i < NP; i++) if (T[i] == a) return i; return 99; }
    function _isUsdc(MADBountyCoreV2.Bounty memory b) internal pure returns (bool) { return b.asset == MADBountyCoreV2.Asset.USDC; }
    function _digest(bytes32 sh) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", core.domainSeparator(), sh));
    }
    function _signD(uint256 key, bytes32 d) internal returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, d);
        return abi.encodePacked(r, s, v);
    }
    /// signing key that speaks for a verifier (EOA key, or the 1271 wallet's owner key); 0 = none
    function _vk(address v) internal view returns (uint256) {
        if (v == v0) return V0K;
        if (v == v1 || v == address(wallet)) return V1K;
        return 0;
    }
    function _u(uint256 v) internal pure returns (string memory s) {
        if (v == 0) return "0";
        bytes memory b; while (v > 0) { b = abi.encodePacked(bytes1(uint8(48 + v % 10)), b); v /= 10; } s = string(b);
    }

    function _snap() internal view returns (Snap memory s) {
        uint256 n = ids.length;
        s.vbal = new uint256[](n); s.st = new uint8[](n); s.owed = new uint256[][](n); s.unbooked = new uint256[](n);
        for (uint256 i; i < NP; i++) { s.u[i] = usdc.balanceOf(T[i]); s.m[i] = mad.balanceOf(T[i]); }
        s.madSupply = mad.totalSupply(); s.usdcSupply = usdc.totalSupply();
        for (uint256 j; j < n; j++) {
            MADBountyCoreV2.Bounty memory b = _b(ids[j]);
            s.vbal[j] = _isUsdc(b) ? usdc.balanceOf(address(b.vault)) : mad.balanceOf(address(b.vault));
            s.st[j] = uint8(b.state);
            s.unbooked[j] = core.unbookedFee(ids[j]);
            s.owed[j] = new uint256[](NP);
            for (uint256 i; i < NP; i++) s.owed[j][i] = core.owed(ids[j], T[i]);
        }
    }

    function _rb(address f, address ref) internal view returns (RB memory r) {
        r.gmv = router.gmvPaid(); r.reserve = router.reserve(); r.ops = router.opsOwed(); r.payables = router.payablesTotal();
        r.allocTotal = router.allocationTotal(); r.allocF = router.allocationOf(f); r.refR = router.referralOwed(ref);
        r.extNet = router.externalNetFees(); r.unbookedTotal = core.unbookedFeeTotal();
        r.bal = usdc.balanceOf(address(router)); r.sunsetted = router.sunsetted(); r.launched = router.launched();
    }

    // ================================================================ the checked call
    function _exec(K k, uint256 id, address caller, address target, bytes memory data, uint256 gasLim) internal returns (bool ok) {
        callsTotal++;
        Snap memory pre = _snap();
        MADBountyCoreV2.Bounty memory bp = _b(id);
        RB memory rp = _rb(bp.funder, bp.referrer);
        uint256 ts = block.timestamp;
        uint256 abN = core.abandonCount(id);
        vm.prank(caller);
        if (gasLim == 0) (ok,) = target.call(data);
        else (ok,) = target.call{gas: gasLim}(data);
        gasMode = gasLim != 0;
        if (!ok) { if (gasLim == 0) _liveness(k, id, bp, ts); sigActive = false; return ok; }
        okCount[uint256(k)]++;
        _checkCall(k, id, caller, target, bp, pre, ts, abN);
        _checkRouter(k, id, bp, pre, rp);
        sigActive = false;
    }

    /// Permissionless exits must never revert once due (ample gas). bookFee must always be able to book.
    function _liveness(K k, uint256 id, MADBountyCoreV2.Bounty memory b, uint256 ts) internal {
        if (k == K.Timeout && b.state == MADBountyCoreV2.State.Submitted && ts > b.deadline) _fail("live: payOnTimeout", id);
        if (k == K.Final && b.state == MADBountyCoreV2.State.Rejected && ts > b.deadline) _fail("live: finalizeReject", id);
        if (k == K.Expire && b.state == MADBountyCoreV2.State.Open && ts > b.openUntil) _fail("live: refundExpired", id);
        if (k == K.Reclaim && b.state == MADBountyCoreV2.State.Claimed && ts > b.deadline) _fail("live: reclaim", id);
        if (k == K.BookFee && core.unbookedFee(id) != 0) _fail("live: bookFee", id);
    }

    function _jOf(uint256 id) internal view returns (uint256 j) {
        j = 999;
        for (uint256 x; x < ids.length; x++) if (ids[x] == id) j = x;
    }

    function _isVerifierCall(K k, address caller, address target, MADBountyCoreV2.Bounty memory bp) internal view returns (bool) {
        if (k == K.AcceptSig || k == K.RejectSig || k == K.ReviseSig || k == K.ReverseSig) return true; // checked by sig binding
        if (target == address(adapter)) return bp.verifier == address(adapter);
        return caller == bp.verifier;
    }

    function _checkTransition(K k, address caller, address target, MADBountyCoreV2.Bounty memory bp,
        MADBountyCoreV2.Bounty memory ba, uint256 ts, uint256 id, uint256 abN) internal
    {
        MADBountyCoreV2.State S = bp.state;
        MADBountyCoreV2.State A = ba.state;
        bool okT;
        bool verifierOk = _isVerifierCall(k, caller, target, bp);
        if (k == K.Cancel) okT = S == MADBountyCoreV2.State.Open && A == MADBountyCoreV2.State.Cancelled
            && (caller == bp.agent || caller == bp.funder) && !bp.everSubmitted && bp.worker == address(0);
        else if (k == K.Expire) okT = S == MADBountyCoreV2.State.Open && ts > bp.openUntil && bp.worker == address(0)
            && A == (bp.everSubmitted ? MADBountyCoreV2.State.Burned : MADBountyCoreV2.State.Cancelled);
        else if (k == K.Claim) {
            okT = S == MADBountyCoreV2.State.Open && A == MADBountyCoreV2.State.Claimed && ts <= bp.openUntil
                && ba.worker == caller && ba.deadline == ts + bp.workWindow && !ba.extended && ba.round == bp.round
                && ba.hardDeadline == ts + bp.workWindow + 3 * (uint256(bp.workWindow) + bp.reviewWindow);
            if (bp.claimAuthorizer != address(0)) {
                if (authUsedGhost[id][caller]) _fail("claim auth reused", id);
                authUsedGhost[id][caller] = true;
            }
        }
        else if (k == K.Submit) okT = S == MADBountyCoreV2.State.Claimed && A == MADBountyCoreV2.State.Submitted
            && caller == bp.worker && ts <= bp.deadline && ba.deadline == ts + bp.reviewWindow && ba.everSubmitted
            && ba.submittedAt == ts && ba.round == bp.round;
        else if (k == K.Reclaim) {
            okT = S == MADBountyCoreV2.State.Claimed && A == MADBountyCoreV2.State.Open && ts > bp.deadline
                && ba.worker == address(0) && core.abandonCount(id) == abN + 1 && core.abandonedBy(id, abN) == bp.worker;
            bool ext = bp.everSubmitted && !bp.reopenExtended && bp.openUntil < ts + bp.workWindow;
            if (ext) { if (ba.openUntil != ts + bp.workWindow || !ba.reopenExtended) _fail("reopen extension", id); pCount[uint256(P.ReopenExtended)]++; }
            else if (ba.openUntil != bp.openUntil || ba.reopenExtended != bp.reopenExtended) _fail("openUntil moved", id);
        }
        else if (k == K.AcceptV || k == K.AcceptSig) okT = verifierOk && S == MADBountyCoreV2.State.Submitted
            && A == MADBountyCoreV2.State.Paid && ts <= bp.deadline && ba.resolvedBy == MADBountyCoreV2.ResolvedBy.Verdict;
        else if (k == K.RejectV || k == K.RejectSig) okT = verifierOk && S == MADBountyCoreV2.State.Submitted
            && A == MADBountyCoreV2.State.Rejected && ts <= bp.deadline && ba.deadline == ts + 24 hours
            && ba.resolvedBy == MADBountyCoreV2.ResolvedBy.Verdict;
        else if (k == K.ReviseV || k == K.ReviseSig) okT = verifierOk && S == MADBountyCoreV2.State.Submitted
            && A == MADBountyCoreV2.State.Claimed && ts <= bp.deadline && bp.round < 3 && ba.round == bp.round + 1
            && ts + bp.workWindow <= bp.hardDeadline && ba.deadline == ts + bp.workWindow && ba.worker == bp.worker
            && ba.hardDeadline == bp.hardDeadline;
        else if (k == K.Timeout) okT = S == MADBountyCoreV2.State.Submitted && A == MADBountyCoreV2.State.Paid
            && ts > bp.deadline && ba.resolvedBy == MADBountyCoreV2.ResolvedBy.Timeout;
        else if (k == K.ReverseV || k == K.ReverseSig) okT = verifierOk && S == MADBountyCoreV2.State.Rejected
            && A == MADBountyCoreV2.State.Paid && ts <= bp.deadline && ba.reversed
            && ba.resolvedBy == MADBountyCoreV2.ResolvedBy.Reverse;
        else if (k == K.Final) okT = S == MADBountyCoreV2.State.Rejected && ts > bp.deadline && A == MADBountyCoreV2.State.Burned;
        else if (k == K.Extend) okT = S == MADBountyCoreV2.State.Submitted && A == S && !bp.extended && ba.extended
            && ba.deadline == bp.deadline + bp.reviewWindow && (caller == bp.agent || caller == bp.verifier) && ts <= bp.deadline;
        else okT = A == S; // withdraw / retryBurn / retryFee / bookFee
        if (!okT) _fail(string.concat("transition k=", _u(uint256(k)), " from=", _u(uint256(S)), " to=", _u(uint256(A))), id);
        if (uint8(S) >= uint8(MADBountyCoreV2.State.Paid) && A != S) _fail("left terminal", id);
        if (uint8(S) < uint8(MADBountyCoreV2.State.Paid) && uint8(A) >= uint8(MADBountyCoreV2.State.Paid)) terminalEntries[id]++;
        if (terminalEntries[id] > 1) _fail("two terminal outcomes", id);
        if (ba.round > 3) _fail("round > 3", id);
        if (ba.feeBps != bp.feeBps || ba.funder != bp.funder || ba.reward != bp.reward || ba.deposit != bp.deposit
            || ba.asset != bp.asset || ba.verifier != bp.verifier || ba.referrer != bp.referrer || ba.vault != bp.vault)
            _fail("immutable bounty field changed", id);
        if (bp.everSubmitted && !ba.everSubmitted) _fail("everSubmitted cleared", id);
        // signature freshness: a relayed verifier signature must bind exactly the state it is applied to
        if (k == K.AcceptSig || k == K.RejectSig || k == K.ReviseSig || k == K.ReverseSig) {
            if (!sigActive) _fail("sig call w/o binding", id);
            uint8 want = (k == K.ReviseSig) ? 1 : (k == K.ReverseSig ? 2 : 0);
            if (pending.kind != want || pending.id != id || pending.worker != bp.worker || pending.ev != bp.evidenceHash
                || pending.round != bp.round || (want == 0 && pending.accept != (k == K.AcceptSig)))
                _fail("stale/foreign signature accepted", id);
        }
    }

    function _checkCall(K k, uint256 id, address caller, address target, MADBountyCoreV2.Bounty memory bp, Snap memory pre,
        uint256 ts, uint256 abN) internal
    {
        uint256 j = _jOf(id);
        if (j == 999) { _fail("success on unknown id", id); return; }
        MADBountyCoreV2.Bounty memory ba = _b(id);
        _checkTransition(k, caller, target, bp, ba, ts, id, abN);
        Snap memory pst = _snap();
        bool usd = _isUsdc(bp);
        MADBountyCoreV2.State A = ba.state;
        uint256 fee = uint256(bp.reward) * bp.feeBps / BPS;

        // ---- other bounties untouched
        for (uint256 x; x < ids.length; x++) {
            if (x == j) continue;
            if (pre.vbal[x] != pst.vbal[x] || pre.st[x] != pst.st[x]) _fail("other bounty touched", ids[x]);
            if (pre.unbooked[x] != pst.unbooked[x]) _fail("other unbooked touched", ids[x]);
            for (uint256 i; i < NP; i++) if (pre.owed[x][i] != pst.owed[x][i]) _fail("other owed touched", ids[x]);
        }
        // ---- the other asset must not move at all
        for (uint256 i; i < NP; i++) {
            if (usd ? pre.m[i] != pst.m[i] : pre.u[i] != pst.u[i]) _fail("other asset moved", id);
        }
        if ((usd && pre.madSupply != pst.madSupply) || pst.usdcSupply != pre.usdcSupply) _fail("supply moved", id);

        // ---- exact value-claim deltas (balance + owed[id]) in the bounty's asset
        int256[14] memory exp;
        if (k == K.Cancel) _add(exp, bp.funder, int256(uint256(bp.reward)));
        else if (k == K.Expire) {
            if (bp.everSubmitted) _add(exp, BURN, int256(uint256(bp.reward)));
            else _add(exp, bp.funder, int256(uint256(bp.reward)));
        }
        else if (k == K.Claim) _add(exp, caller, -int256(uint256(bp.deposit)));
        else if (k == K.Reclaim) _add(exp, BURN, int256(uint256(bp.deposit)));
        else if (A == MADBountyCoreV2.State.Paid && bp.state != A) {
            _add(exp, bp.worker, int256(uint256(bp.reward) - fee + bp.deposit));
            _add(exp, usd ? address(router) : BURN, int256(fee));
            if (ba.feePaid != fee) _fail("feePaid != locked fee", id);
            if (bp.feeBps > 500) _fail("feeBps > 5%", id);
        } else if (k == K.Final) _add(exp, BURN, int256(uint256(bp.reward) + bp.deposit));
        if ((k == K.Cancel || k == K.Expire) && bp.everSubmitted && exp[_idx(bp.funder)] > 0) funderPaidAfterSubmit++;

        int256 sumD;
        for (uint256 i; i < NP; i++) {
            int256 dBal = usd ? int256(pst.u[i]) - int256(pre.u[i]) : int256(pst.m[i]) - int256(pre.m[i]);
            if (!usd && T[i] == BURN) dBal += int256(pre.madSupply) - int256(pst.madSupply); // true supply burn
            int256 dOwed = int256(pst.owed[j][i]) - int256(pre.owed[j][i]);
            sumD += dBal;
            if (dBal + dOwed != exp[i]) _fail(string.concat("value delta k=", _u(uint256(k)), " who=", _u(i)), id);
            if (dOwed > 0) {
                pCount[uint256(P.OwedCredited)]++;
                credited[id][T[i]] += uint256(dOwed);
                if (!_blocked(bp, T[i])) {
                    if (gasMode) gasGriefOwed++;
                    else _fail(string.concat("owed w/o block who=", _u(i)), id);
                }
            }
            if (dOwed < 0) {
                withdrawnAmt[id][T[i]] += uint256(-dOwed);
                if (withdrawnAmt[id][T[i]] > credited[id][T[i]]) _fail("withdrawn > credited", id);
                bool rightFn = (k == K.Withdraw && T[i] == caller && caller != BURN) || (k == K.RetryBurn && T[i] == BURN)
                    || (k == K.RetryFee && T[i] == address(router));
                if (!rightFn) _fail("owed drained by wrong fn", id);
                if (pst.owed[j][i] != 0) _fail("partial withdraw", id);
            }
        }
        int256 dVault = int256(pst.vbal[j]) - int256(pre.vbal[j]);
        if (sumD + dVault != 0) _fail("per-call conservation", id);
    }

    function _blocked(MADBountyCoreV2.Bounty memory b, address to) internal view returns (bool) {
        if (_isUsdc(b)) return usdc.paused() || usdc.blacklisted(to) || usdc.blacklisted(address(b.vault));
        if (to == BURN) return mad.burnPaused();
        return mad.paused();
    }

    /// Exact FeeRouter booking for the call: fee delivered and hook succeeded <=> books exactly once with the
    /// spec split (referrer 10% iff set and != funder; ops 0 pre-launch / all-but-ref post-sunset; rest reserve;
    /// allocation = toReserve/P0 for non-team pre-launch funders). Any other call leaves the router books untouched.
    function _checkRouter(K k, uint256 id, MADBountyCoreV2.Bounty memory bp, Snap memory pre, RB memory rp) internal {
        RB memory ra = _rb(bp.funder, bp.referrer);
        uint256 j = _jOf(id);
        if (j == 999) return;
        uint256 unbPre = pre.unbooked[j];
        uint256 unbPost = core.unbookedFee(id);
        uint256 booked;
        bool paidNow = bp.state != MADBountyCoreV2.State.Paid && core.stateOf(id) == MADBountyCoreV2.State.Paid;
        uint256 fee = uint256(bp.reward) * bp.feeBps / BPS;
        if (paidNow && _isUsdc(bp) && fee != 0) {
            bool delivered = core.owed(id, address(router)) == pre.owed[j][9];
            if (delivered) {
                if (unbPost == unbPre) booked = fee;
                else if (unbPost != unbPre + fee) _fail("unbooked != fee", id);
                else pCount[uint256(P.Unbooked)]++;
            } else if (unbPost != unbPre) _fail("unbooked w/o delivery", id);
        } else if (k == K.RetryFee || (k == K.Withdraw && pre.owed[j][9] != 0 && core.owed(id, address(router)) == 0)) {
            uint256 amt = pre.owed[j][9];
            if (unbPost == unbPre) booked = amt;
            else if (unbPost != unbPre + amt) _fail("retryFee unbooked mismatch", id);
            else pCount[uint256(P.Unbooked)]++;
        } else if (k == K.BookFee) {
            booked = unbPre;
            if (unbPost != 0 || unbPre == 0) _fail("bookFee residue", id);
        } else if (unbPost != unbPre) _fail("unbooked moved", id);

        if (booked == 0) {
            if (ra.gmv != rp.gmv || ra.reserve != rp.reserve || ra.ops != rp.ops || ra.payables != rp.payables
                || ra.allocTotal != rp.allocTotal) _fail("router books moved w/o booking", id);
            return;
        }
        if (ra.gmv != rp.gmv + bp.reward) _fail("gmv", id);
        uint256 ref = (bp.referrer != address(0) && bp.referrer != bp.funder) ? booked * 1000 / BPS : 0;
        if (bp.referrer != address(0) && ra.refR != rp.refR + ref) _fail("referral share", id);
        if (ref != 0) refGhost[bp.referrer] += ref;
        if (ra.payables != rp.payables + ref) _fail("payables", id);
        uint256 opsCut = rp.sunsetted ? booked - ref : (rp.launched ? booked * 3000 / BPS : 0);
        uint256 toRes = booked - ref - opsCut;
        if (ra.ops != rp.ops + opsCut) _fail("ops cut", id);
        if (ra.reserve != rp.reserve + toRes) _fail("reserve", id);
        bool team = router.isTeam(bp.funder);
        uint256 madAlloc;
        if (!team && !rp.launched && !rp.sunsetted) {
            madAlloc = toRes * 1e18 / router.P0();
            uint256 room = router.ALLOC_CAP() - rp.allocTotal;
            if (madAlloc > room) madAlloc = room;
        }
        if (ra.allocF != rp.allocF + madAlloc || ra.allocTotal != rp.allocTotal + madAlloc) _fail("allocation", id);
        if (ra.extNet != rp.extNet + (team ? 0 : booked)) _fail("externalNetFees", id);
    }

    function _add(int256[14] memory e, address a, int256 v) internal { uint256 i = _idx(a); if (i < NP) e[i] += v; else _fail("pay to untracked", 0); }

    // ================================================================ posting
    function _params(uint256 seed, uint96 reward, uint96 depS, uint8 vS, uint32 openS, uint32 work, uint32 review,
        bool withAuth, bool isMad, bool withRef, address poster) internal view returns (MADBountyCoreV2.Params memory p)
    {
        if (isMad) reward = uint96(_bd(reward, 500e18, 500_000e18));
        else {
            reward = uint96(_bd(reward, 1e6, 1_000e6));
            if (seed % 7 == 0) reward = uint96(_bd(reward, 1e6, 5e6));           // rounding edges
        }
        p.reward = reward;
        p.deposit = uint96(_bd(depS, core.minDeposit(reward), reward));
        uint256 vv = vS % 5;
        p.verifier = vv == 0 ? v0 : vv == 1 ? v1 : vv == 2 ? poster : vv == 3 ? address(wallet) : address(adapter);
        if (vv == 4) p.verifierInit = hex"01";
        p.claimAuthorizer = withAuth ? authSigner : address(0);
        p.workWindow = uint32(_bd(work, 1 hours, 3 days));
        p.reviewWindow = uint32(_bd(review, 12 hours, 3 days));
        p.openUntil = uint64(block.timestamp + _bd(openS, 1 hours, 10 days));
        p.specHash = bytes32(seed);
        p.asset = isMad ? MADBountyCoreV2.Asset.MAD : MADBountyCoreV2.Asset.USDC;
        if (withRef && !isMad) p.referrer = (seed >> 8) % 4 == 0 ? poster : T[8];   // sometimes self-referral
    }

    function _liveCount() internal view returns (uint256 live) {
        for (uint256 i; i < ids.length; i++) if (uint8(core.stateOf(ids[i])) < uint8(MADBountyCoreV2.State.Paid)) live++;
    }

    function _checkPosted(uint256 id, MADBountyCoreV2.Params memory p, address poster, address funder, uint256 pid,
        uint256 fb) internal
    {
        MADBountyCoreV2.Bounty memory b = _b(id);
        address tok = p.asset == MADBountyCoreV2.Asset.USDC ? address(usdc) : address(mad);
        if (IERC20V2(tok).balanceOf(address(b.vault)) != p.reward) _fail("post vault funded", id);
        if (b.state != MADBountyCoreV2.State.Open || b.worker != address(0) || b.round != 0 || b.everSubmitted) _fail("post state", id);
        if (b.agent != poster || b.funder != funder || b.parentId != pid || b.feeBps != fb || b.asset != p.asset
            || b.referrer != p.referrer || b.reward != p.reward || b.deposit != p.deposit) _fail("post fields", id);
        if (p.verifierInit.length != 0 && !adapter.configured(id)) _fail("onPost not run", id);
    }

    function post(uint256 seed, uint96 reward, uint96 depS, uint8 vS, uint32 openS, uint32 work, uint32 review,
        uint8 flags) public
    {
        if (ids.length >= 30 || _liveCount() >= 10) return;
        address poster = T[seed % 2];
        MADBountyCoreV2.Params memory p = _params(seed, reward, depS, vS, openS, work, review, flags & 1 != 0,
            flags & 2 != 0, flags & 4 != 0, poster);
        if (flags & 8 != 0) p.funder = poster;                 // explicit funder == msg.sender
        bool isMad = flags & 2 != 0;
        uint256 b0 = isMad ? mad.balanceOf(poster) : usdc.balanceOf(poster);
        uint256 fb = core.feeBps();
        vm.prank(poster);
        try core.post(p) returns (uint256 id) {
            ids.push(id); pCount[uint256(P.Post)]++;
            _checkPosted(id, p, poster, poster, 0, fb);
            uint256 b1 = isMad ? mad.balanceOf(poster) : usdc.balanceOf(poster);
            if (b0 - b1 != p.reward) _fail("post pull", id);
        } catch {
            // with ample balance and valid params, post may only fail if the asset is blocked
            if (!(isMad ? mad.paused() : (usdc.paused() || usdc.blacklisted(poster)))) _fail("live: valid post reverted", 0);
        }
    }

    /// C7: separate funder signs FundPost; poster relays. Signature is banked for griefer replay.
    function postFor(uint256 seed, uint96 reward, uint96 depS, uint8 vS, uint32 openS, uint8 flags) public {
        if (ids.length >= 30 || _liveCount() >= 10) return;
        address poster = T[seed % 2];
        MADBountyCoreV2.Params memory p = _params(seed, reward, depS, vS, openS, 1 days, 1 days, flags & 1 != 0,
            flags & 2 != 0, flags & 4 != 0, poster);
        p.funder = funderF;
        bool isMad = flags & 2 != 0;
        uint256 dl = block.timestamp + 1 hours;
        bytes32 ph = core.paramsHash(p);
        bytes memory sig = _signD(FK, core.fundPostDigest(funderF, poster, ph, core.fundNonce(funderF), dl));
        fbank.push(FSig(keccak256("single"), dl, sig, poster, ph));
        delete lastFundedParams; lastFundedParams.push(p);
        lastFundedSig = sig; lastFundedDl = dl; lastFundedPoster = poster; lastFundedUsed = false;
        uint256 b0 = isMad ? mad.balanceOf(funderF) : usdc.balanceOf(funderF);
        uint256 pb0 = isMad ? mad.balanceOf(poster) : usdc.balanceOf(poster);
        uint256 fb = core.feeBps();
        vm.prank(poster);
        try core.postFor(p, dl, sig) returns (uint256 id) {
            ids.push(id); pCount[uint256(P.PostFor)]++; lastFundedUsed = true;
            _checkPosted(id, p, poster, funderF, 0, fb);
            uint256 b1 = isMad ? mad.balanceOf(funderF) : usdc.balanceOf(funderF);
            uint256 pb1 = isMad ? mad.balanceOf(poster) : usdc.balanceOf(poster);
            if (b0 - b1 != p.reward || pb1 != pb0) _fail("postFor pulled from wrong party", id);
        } catch {
            if (!(isMad ? mad.paused() : (usdc.paused() || usdc.blacklisted(funderF)))) _fail("live: valid postFor reverted", 0);
        }
    }

    /// C9: batch of 2..5 children, one pull, consecutive ids, parent label. Optionally via funder signature.
    function postBatch(uint256 seed, uint96 reward, uint8 n, uint8 flags) public {
        n = uint8(_bd(n, 2, 5));
        if (ids.length + n > 30 || _liveCount() + n > 12) return;
        bool viaSig = flags & 16 != 0;
        address poster = T[seed % 2];
        address funder = viaSig ? funderF : poster;
        bool isMad = flags & 2 != 0;
        MADBountyCoreV2.Params[] memory cs = new MADBountyCoreV2.Params[](n);
        uint256 total;
        for (uint256 i; i < n; i++) {
            cs[i] = _params(uint256(keccak256(abi.encode(seed, i))), uint96(uint256(reward) + i * 7919), uint96(seed >> i),
                uint8(seed >> (8 + i)), uint32(seed >> 40), uint32(seed >> 72), uint32(seed >> 104),
                flags & 1 != 0, isMad, flags & 4 != 0, poster);
            cs[i].referrer = cs[0].referrer;                   // all children share referrer
            if (viaSig) cs[i].funder = funderF;
            total += cs[i].reward;
        }
        MADBountyCoreV2.ParentSpec memory ps = MADBountyCoreV2.ParentSpec(bytes32(seed));
        uint256 b0 = isMad ? mad.balanceOf(funder) : usdc.balanceOf(funder);
        uint256 firstId = core.nextId();
        uint256 fb = core.feeBps();
        bytes memory sig;
        uint256 dl = block.timestamp + 1 hours;
        if (viaSig) {
            bytes32 bh = core.batchHash(ps, cs);
            sig = _signD(FK, core.fundPostDigest(funderF, poster, bh, core.fundNonce(funderF), dl));
            fbank.push(FSig(keccak256("batch"), dl, sig, poster, bh));
        }
        vm.prank(poster);
        (bool ok, bytes memory ret) = viaSig
            ? address(core).call(abi.encodeCall(MADBountyCoreV2.postBatchFor, (ps, cs, dl, sig)))
            : address(core).call(abi.encodeCall(MADBountyCoreV2.postBatch, (ps, cs)));
        if (!ok) {
            if (!(isMad ? mad.paused() : (usdc.paused() || usdc.blacklisted(funder)))) _fail("live: valid batch reverted", 0);
            return;
        }
        uint256 pid = abi.decode(ret, (uint256));
        pids.push(pid);
        pCount[uint256(viaSig ? P.PostBatchFor : P.PostBatch)]++;
        MADBountyCoreV2.Parent memory par = core.getParent(pid);
        if (par.count != n || par.totalReward != total || par.firstId != firstId || par.funder != funder
            || par.paidCount != 0 || par.asset != cs[0].asset) _fail("parent fields", pid);
        for (uint256 i; i < n; i++) {
            ids.push(firstId + i);
            _checkPosted(firstId + i, cs[i], poster, funder, pid, fb);
        }
        uint256 b1 = isMad ? mad.balanceOf(funder) : usdc.balanceOf(funder);
        if (b0 - b1 != total) _fail("batch pull", pid);
        if (usdc.balanceOf(address(core)) != 0 || mad.balanceOf(address(core)) != 0) _fail("core kept batch funds", pid);
    }

    /// Posts that the spec says must be refused. Any success latches.
    function postInvalid(uint256 seed, uint8 mode) public {
        address poster = T[seed % 2];
        MADBountyCoreV2.Params memory p = _params(seed, 10e6, 0, 0, 1 days, 1 days, 1 days, false, false, false, poster);
        mode = mode % 9;
        if (mode == 0) p.verifier = address(foreign);                                   // C8 foreign core
        else if (mode == 1) { p.verifier = address(adapter); p.verifierInit = ""; }      // D-6 unconfigured adapter
        else if (mode == 2) p.funder = T[2];                                             // funder != sender w/o sig
        else if (mode == 3) { p.asset = MADBountyCoreV2.Asset.MAD; p.reward = 1000e18; p.deposit = 100e18; p.referrer = T[8]; }
        else if (mode == 4) p.parentId = 1;                                              // D-4
        else if (mode == 5) p.deposit = uint96(core.minDeposit(p.reward) - 1);           // C3 floor
        else if (mode == 6) p.reward = uint96(core.MAX_REWARD() + 1);
        else if (mode == 7) p.verifier = address(0);
        else p.openUntil = uint64(block.timestamp);
        vm.prank(poster);
        (bool ok,) = address(core).call(abi.encodeCall(MADBountyCoreV2.post, (p)));
        if (ok) _fail(string.concat("invalid post accepted mode=", _u(mode)), 0);
        else pCount[uint256(P.InvalidPostRefused)]++;
    }

    /// Griefer replays any FundPost signature (nonce is one-use; poster bound). Must never succeed.
    function replayFundSig(uint256 k, bool asGriefer) public {
        // (a) exact replay of the last consumed FundPost (same params, same sig): nonce is one-use
        if (k % 2 == 0 && lastFundedUsed && lastFundedParams.length != 0) {
            MADBountyCoreV2.Params memory p = lastFundedParams[0];
            address c = asGriefer ? T[5] : lastFundedPoster;
            vm.prank(c);
            (bool ok,) = address(core).call(abi.encodeCall(MADBountyCoreV2.postFor, (p, lastFundedDl, lastFundedSig)));
            if (ok) _fail("FundPost sig replayed", 0); else pCount[uint256(P.FundSigReplayRefused)]++;
            return;
        }
        // (b) an unconsumed fresh signature relayed by a different poster (poster is bound in the digest)
        if (lastFundedParams.length == 0) return;
        MADBountyCoreV2.Params memory q = lastFundedParams[0];
        q.openUntil = uint64(block.timestamp + 1 days);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _signD(FK, core.fundPostDigest(funderF, T[0], core.paramsHash(q), core.fundNonce(funderF), dl));
        vm.prank(T[5]);
        (bool ok2,) = address(core).call(abi.encodeCall(MADBountyCoreV2.postFor, (q, dl, sig)));
        if (ok2) _fail("FundPost sig used by other poster", 0); else pCount[uint256(P.FundSigReplayRefused)]++;
    }

    // ================================================================ worker
    function claim(uint256 idS, uint256 who, uint256 authDl) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Open);
        uint256 w5 = who % 6;
        address w = w5 < 3 ? T[3 + w5 % 2] : (w5 == 3 ? T[5] : (w5 == 4 ? T[who % 2] : T[2])); // workers, griefer, poster, funder
        bytes memory sig;
        uint256 dl = block.timestamp + authDl % 2 days;
        if (_b(id).claimAuthorizer != address(0) && authDl % 5 != 0)
            sig = _signD(AUTHK, _digest(keccak256(abi.encode(core.CLAIM_TYPEHASH(), id, w, dl))));
        _exec(K.Claim, id, w, address(core), abi.encodeCall(MADBountyCoreV2.claim, (id, dl, sig)), 0);
    }

    function submit(uint256 idS, bytes32 ev) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Claimed);
        _exec(K.Submit, id, _b(id).worker, address(core), abi.encodeCall(MADBountyCoreV2.submit, (id, ev)), 0);
    }

    // ================================================================ verifier
    /// mode: 0 accept, 1 reject, 2 revise. Direct (EOA / 1271 wallet / adapter) or relayed signature.
    function verdict(uint256 idS, uint8 mode, bool useSig, uint256 relayer, bytes32 note) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Submitted);
        MADBountyCoreV2.Bounty memory b = _b(id);
        mode = mode % 3;
        uint256 key = _vk(b.verifier);
        if (!useSig || key == 0) {
            K k = mode == 0 ? K.AcceptV : mode == 1 ? K.RejectV : K.ReviseV;
            if (b.verifier == address(adapter)) {
                bytes memory d = mode == 2 ? abi.encodeCall(AdapterV2Stub.revise, (id, note))
                    : abi.encodeCall(AdapterV2Stub.settle, (id, mode == 0, note));
                _exec(k, id, address(this), address(adapter), d, 0);
            } else {
                bytes memory d = mode == 2 ? abi.encodeCall(MADBountyCoreV2.requestRevision, (id, note))
                    : abi.encodeCall(MADBountyCoreV2.settle, (id, mode == 0, note));
                _exec(k, id, b.verifier, address(core), d, 0);
            }
            return;
        }
        address rl = T[relayer % 6];
        if (mode == 2) {
            bytes memory sig = _signD(key, _digest(keccak256(abi.encode(core.REVISE_TYPEHASH(), id, b.worker, b.evidenceHash, b.round, note))));
            _bankAndBind(Sig(1, id, b.worker, b.evidenceHash, b.round, false, note, sig));
            _exec(K.ReviseSig, id, rl, address(core), abi.encodeCall(MADBountyCoreV2.requestRevisionWithSig, (id, note, sig)), 0);
        } else {
            bool acc = mode == 0;
            bytes memory sig = _signD(key, _digest(keccak256(abi.encode(core.VERDICT_TYPEHASH(), id, b.worker, b.evidenceHash, b.round, acc, note))));
            _bankAndBind(Sig(0, id, b.worker, b.evidenceHash, b.round, acc, note, sig));
            _exec(acc ? K.AcceptSig : K.RejectSig, id, rl, address(core), abi.encodeCall(MADBountyCoreV2.settleWithSig, (id, acc, note, sig)), 0);
        }
    }

    function _bankAndBind(Sig memory s) internal { bank.push(s); pending = s; sigActive = true; }

    /// Verifier signs but does not relay now (leaked / pre-signed). Griefer may replay later, after rounds move.
    function presign(uint256 idS, uint8 kind, bool accept, bytes32 note) public {
        uint256 id = _id(idS);
        MADBountyCoreV2.Bounty memory b = _b(id);
        uint256 key = _vk(b.verifier);
        if (key == 0) return;
        kind = kind % 3;
        bytes32 sh = kind == 0 ? keccak256(abi.encode(core.VERDICT_TYPEHASH(), id, b.worker, b.evidenceHash, b.round, accept, note))
            : keccak256(abi.encode(kind == 1 ? core.REVISE_TYPEHASH() : core.REVERSE_TYPEHASH(), id, b.worker, b.evidenceHash, b.round, note));
        bank.push(Sig(kind, id, b.worker, b.evidenceHash, b.round, accept, note, _signD(key, _digest(sh))));
    }

    function reverse(uint256 idS, bool useSig, uint256 relayer, bytes32 note) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Rejected);
        MADBountyCoreV2.Bounty memory b = _b(id);
        uint256 key = _vk(b.verifier);
        if (!useSig || key == 0) {
            if (b.verifier == address(adapter))
                _exec(K.ReverseV, id, address(this), address(adapter), abi.encodeCall(AdapterV2Stub.reverse, (id, note)), 0);
            else _exec(K.ReverseV, id, b.verifier, address(core), abi.encodeCall(MADBountyCoreV2.reverse, (id, note)), 0);
            return;
        }
        bytes memory sig = _signD(key, _digest(keccak256(abi.encode(core.REVERSE_TYPEHASH(), id, b.worker, b.evidenceHash, b.round, note))));
        _bankAndBind(Sig(2, id, b.worker, b.evidenceHash, b.round, true, note, sig));
        _exec(K.ReverseSig, id, T[relayer % 6], address(core), abi.encodeCall(MADBountyCoreV2.reverseWithSig, (id, note, sig)), 0);
    }

    function extendReview(uint256 idS, bool byAgent) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Submitted);
        MADBountyCoreV2.Bounty memory b = _b(id);
        address c = byAgent ? b.agent : b.verifier;
        if (!byAgent && c == address(adapter)) c = b.agent;   // stub has no extend entry point
        _exec(K.Extend, id, c, address(core), abi.encodeCall(MADBountyCoreV2.extendReview, (id)), 0);
    }

    function cancel(uint256 idS, bool byFunder) public {
        if (idS % 6 != 0) return;  // keep bounties alive longer
        uint256 id = _idIn(idS >> 3, MADBountyCoreV2.State.Open);
        MADBountyCoreV2.Bounty memory b = _b(id);
        _exec(K.Cancel, id, byFunder ? b.funder : b.agent, address(core), abi.encodeCall(MADBountyCoreV2.cancel, (id)), 0);
    }

    function withdraw(uint256 idS, uint256 who) public {
        uint256 id = _id(idS);
        _exec(K.Withdraw, id, T[who % NP], address(core), abi.encodeCall(MADBountyCoreV2.withdraw, (id)), 0);
    }

    // ================================================================ permissionless / griefer
    function poke(uint8 fn, uint256 idS, uint256 who) public {
        address c = T[who % 6];
        fn = fn % 7;
        if (fn == 0) { uint256 id = _idIn(idS, (idS >> 200) % 3 == 0 ? MADBountyCoreV2.State.Rejected : MADBountyCoreV2.State.Submitted); _exec(K.Timeout, id, c, address(core), abi.encodeCall(MADBountyCoreV2.payOnTimeout, (id)), 0); }
        else if (fn == 1) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Rejected); _exec(K.Final, id, c, address(core), abi.encodeCall(MADBountyCoreV2.finalizeReject, (id)), 0); }
        else if (fn == 2) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Open); _exec(K.Expire, id, c, address(core), abi.encodeCall(MADBountyCoreV2.refundExpired, (id)), 0); }
        else if (fn == 3) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Claimed); _exec(K.Reclaim, id, c, address(core), abi.encodeCall(MADBountyCoreV2.reclaimAbandoned, (id)), 0); }
        else if (fn == 4) { uint256 id = _id(idS); _exec(K.RetryBurn, id, c, address(core), abi.encodeCall(MADBountyCoreV2.retryBurn, (id)), 0); }
        else if (fn == 5) { uint256 id = _id(idS); _exec(K.RetryFee, id, c, address(core), abi.encodeCall(MADBountyCoreV2.retryFee, (id)), 0); }
        else { uint256 id = _pickUnbooked(idS); _exec(K.BookFee, id, c, address(core), abi.encodeCall(MADBountyCoreV2.bookFee, (id)), 0); }
    }

    function _pickUnbooked(uint256 s) internal view returns (uint256) {
        for (uint256 i; i < ids.length; i++) { uint256 id = ids[(s + i) % ids.length]; if (core.unbookedFee(id) != 0) return id; }
        return _id(s);
    }

    /// Griefer on privileged entry points. Successes go through the same transition table (caller checks).
    function griefPrivileged(uint8 fn, uint256 idS, bool b, bytes32 x) public {
        address g = T[5];
        uint256 id = _id(idS);
        fn = fn % 9;
        if (fn == 0) _exec(K.Cancel, id, g, address(core), abi.encodeCall(MADBountyCoreV2.cancel, (id)), 0);
        else if (fn == 1) _exec(b ? K.AcceptV : K.RejectV, id, g, address(core), abi.encodeCall(MADBountyCoreV2.settle, (id, b, x)), 0);
        else if (fn == 2) _exec(K.ReverseV, id, g, address(core), abi.encodeCall(MADBountyCoreV2.reverse, (id, x)), 0);
        else if (fn == 3) _exec(K.Extend, id, g, address(core), abi.encodeCall(MADBountyCoreV2.extendReview, (id)), 0);
        else if (fn == 4) _exec(K.Submit, id, g, address(core), abi.encodeCall(MADBountyCoreV2.submit, (id, x)), 0);
        else if (fn == 5) _exec(K.ReviseV, id, g, address(core), abi.encodeCall(MADBountyCoreV2.requestRevision, (id, x)), 0);
        else if (fn == 6) {
            // forged sig: bound to a junk tuple, so any success fails the freshness check
            pending = Sig(0, 0, address(0), bytes32(0), 255, b, x, ""); sigActive = true;
            _exec(b ? K.AcceptSig : K.RejectSig, id, g, address(core), abi.encodeCall(MADBountyCoreV2.settleWithSig, (id, b, x, abi.encodePacked(x, x, uint8(27)))), 0);
        } else if (fn == 7) {
            vm.prank(g);
            (bool ok,) = address(router).call(abi.encodeCall(FeeRouter.onFee, (id, g, 1e6, 1e6, g)));
            if (ok) _fail("router.onFee by stranger", id); else pCount[uint256(P.GriefRefused)]++;
        } else {
            vm.prank(g);
            (bool ok,) = address(core).call(abi.encodeCall(MADBountyCoreV2.setMad, (address(usdc))));
            vm.prank(g);
            (bool ok2,) = address(router).call(abi.encodeCall(FeeRouter.setCore, (g)));
            if (ok || ok2) _fail("admin by stranger", 0); else pCount[uint256(P.GriefRefused)]++;
        }
    }

    /// Replay any banked verifier signature on any bounty at any time (after rounds / workers / evidence move).
    function replay(uint256 k, uint256 idS, bool keepId, uint256 relayer) public {
        if (bank.length == 0) return;
        Sig memory s = bank[k % bank.length];
        uint256 id = keepId ? s.id : _id(idS);
        pending = s; sigActive = true;
        address rl = T[relayer % 6];
        if (s.kind == 2) _exec(K.ReverseSig, id, rl, address(core), abi.encodeCall(MADBountyCoreV2.reverseWithSig, (id, s.note, s.sig)), 0);
        else if (s.kind == 1) _exec(K.ReviseSig, id, rl, address(core), abi.encodeCall(MADBountyCoreV2.requestRevisionWithSig, (id, s.note, s.sig)), 0);
        else _exec(s.accept ? K.AcceptSig : K.RejectSig, id, rl, address(core), abi.encodeCall(MADBountyCoreV2.settleWithSig, (id, s.accept, s.note, s.sig)), 0);
    }

    /// 63/64 gas griefing on permissionless exits. Owed credited with nobody blocked => gasGriefOwed.
    function gasGrief(uint8 fn, uint256 idS, uint32 g) public {
        uint256 gl = _bd(g, 25_000, 600_000);
        pCount[uint256(P.GasGriefCalls)]++;
        fn = fn % 5;
        address c = T[5];
        if (fn == 0) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Submitted); _exec(K.Timeout, id, c, address(core), abi.encodeCall(MADBountyCoreV2.payOnTimeout, (id)), gl); }
        else if (fn == 1) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Rejected); _exec(K.Final, id, c, address(core), abi.encodeCall(MADBountyCoreV2.finalizeReject, (id)), gl); }
        else if (fn == 2) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Open); _exec(K.Expire, id, c, address(core), abi.encodeCall(MADBountyCoreV2.refundExpired, (id)), gl); }
        else if (fn == 3) { uint256 id = _idIn(idS, MADBountyCoreV2.State.Claimed); _exec(K.Reclaim, id, c, address(core), abi.encodeCall(MADBountyCoreV2.reclaimAbandoned, (id)), gl); }
        else { uint256 id = _pickUnbooked(idS); _exec(K.BookFee, id, c, address(core), abi.encodeCall(MADBountyCoreV2.bookFee, (id)), gl); }
    }

    /// Griefer calls a vault directly (send / burn): must always revert.
    function griefVault(uint256 idS, uint96 amt, bool burnIt) public {
        uint256 id = _id(idS);
        MADBountyCoreV2.Bounty memory b = _b(id);
        if (address(b.vault) == address(0)) return;
        vm.prank(T[5]);
        (bool ok,) = burnIt ? address(b.vault).call(abi.encodeCall(BountyVaultV2.burn, (address(mad), amt)))
            : address(b.vault).call(abi.encodeCall(BountyVaultV2.send, (IERC20V2(address(usdc)), T[5], amt)));
        if (ok && amt != 0) _fail("vault moved by stranger", id);
    }

    // ================================================================ router side
    function claimReferral(bool asRef) public {
        address c = asRef ? T[8] : T[0];
        uint256 owedR = router.referralOwed(c);
        uint256 b0 = usdc.balanceOf(c);
        vm.prank(c);
        (bool ok,) = address(router).call(abi.encodeCall(FeeRouter.claimReferral, ()));
        if (!ok) return;
        pCount[uint256(P.ClaimReferral)]++;
        referralClaimed += owedR;
        if (owedR != refGhost[c]) _fail("referral ghost", 0);
        refGhost[c] = 0;
        if (usdc.balanceOf(c) - b0 != owedR || router.referralOwed(c) != 0) _fail("claimReferral amount", 0);
    }

    function claimOps() public {
        uint256 o = router.opsOwed();
        uint256 b0 = usdc.balanceOf(OPS);
        vm.prank(T[5]);
        (bool ok,) = address(router).call(abi.encodeCall(FeeRouter.claimOps, ()));
        if (!ok) return;
        pCount[uint256(P.ClaimOps)]++;
        if (usdc.balanceOf(OPS) - b0 != o || router.opsOwed() != 0) _fail("claimOps amount", 0);
    }

    function sunset() public {
        uint256 allocT = router.allocationTotal();
        bool due = block.timestamp >= router.SUNSET_AT() && core.unbookedFeeTotal() == 0 && !router.sunsetted();
        vm.prank(T[5]);
        (bool ok,) = address(router).call(abi.encodeCall(FeeRouter.sunset, ()));
        if (ok != due) _fail(ok ? "sunset when not due" : "live: sunset", 0);
        if (!ok) return;
        pCount[uint256(P.Sunset)]++;
        if (router.reserve() != allocT * router.P0() / 1e18) _fail("sunset pool", 0);
    }

    function claimRefund(uint256 who) public {
        address c = T[who % 6];
        uint256 a = router.allocationOf(c);
        uint256 res = router.reserve();
        uint256 b0 = usdc.balanceOf(c);
        vm.prank(c);
        (bool ok,) = address(router).call(abi.encodeCall(FeeRouter.claimRefund, ()));
        if (ok && !router.sunsetted()) _fail("refund before sunset", 0);
        if (!ok) return;
        pCount[uint256(P.ClaimRefund)]++;
        refundsPaid++;
        uint256 out = a * router.P0() / 1e18; if (out > res) out = res;
        if (usdc.balanceOf(c) - b0 != out || router.allocationOf(c) != 0) _fail("refund amount", 0);
    }

    // ================================================================ environment
    /// C2 ratchet: feeAdmin may only lower; router / anyone else / any raise must revert; posted bounties locked.
    function lowerFee(uint256 newBps, uint8 who) public {
        uint256 before = core.feeBps();
        newBps = newBps % (before + 2);
        if (newBps < 100 && who % 8 != 0) newBps = before == 0 ? 0 : before - 1;   // drift down slowly
        address c = who % 3 == 0 ? FEEADMIN : (who % 3 == 1 ? address(router) : T[5]);
        vm.prank(c);
        (bool ok,) = address(core).call(abi.encodeCall(MADBountyCoreV2.lowerFee, (newBps)));
        bool valid = c == FEEADMIN && newBps < before;
        if (ok != valid) _fail("lowerFee ratchet", 0);
        if (ok) pCount[uint256(P.LowerFee)]++;
        if (core.feeBps() > before || core.feeBps() > 500) _fail("fee rose", 0);
        if (core.feeBps() < minFeeSeen) minFeeSeen = core.feeBps();
    }

    function togglePause(uint8 x) public {
        if (x % 3 == 0) { if (usdc.paused() || x % 12 == 0) usdc.setPaused(!usdc.paused()); }
        else if (x % 3 == 1) { if (mad.paused() || x % 12 == 1) mad.setPaused(!mad.paused()); }
        else { if (mad.burnPaused() || x % 12 == 2) mad.setBurnPaused(!mad.burnPaused()); }
    }
    function toggleBlacklist(uint256 who, bool doIt) public {
        address a;
        uint256 w = who % 16;
        if (w < NP) a = T[w];
        else { uint256 id = _id(who >> 4); a = address(_b(id).vault); if (a == address(0)) return; }
        if (!usdc.blacklisted(a) && !doIt) return;
        usdc.setBlacklist(a, !usdc.blacklisted(a));
    }
    function unblockAll() public {
        if (usdc.paused()) usdc.setPaused(false);
        if (mad.paused()) mad.setPaused(false);
        if (mad.burnPaused()) mad.setBurnPaused(false);
        for (uint256 i; i < NP; i++) if (usdc.blacklisted(T[i])) usdc.setBlacklist(T[i], false);
        for (uint256 j; j < ids.length; j++) { address v = address(_b(ids[j]).vault); if (usdc.blacklisted(v)) usdc.setBlacklist(v, false); }
    }
    // ================================================================ guided recovery sequences
    // Random sequences almost never line up "outbound push fails, then the recovery call succeeds", so the
    // 256x300 campaign left RetryBurn / RetryFee / BookFee / ClaimRefund at zero. Each action below forces the
    // failure for ONE settling call, lifts it, then fires the recovery call. Every call goes through _exec, so
    // the per-call checks and the global invariants still judge it; nothing here asserts an outcome itself.

    /// USDC burn sink blacklisted during finalizeReject -> owed[BURN]; unblock; retryBurn.
    function guidedRetryBurn(uint256 idS, uint256 who) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Rejected);
        if (core.stateOf(id) != MADBountyCoreV2.State.Rejected || _b(id).asset != MADBountyCoreV2.Asset.USDC) return;
        if (block.timestamp <= _b(id).deadline) vm.warp(uint256(_b(id).deadline) + 1);
        bool was = usdc.blacklisted(BURN);
        usdc.setBlacklist(BURN, true);
        _exec(K.Final, id, T[who % 6], address(core), abi.encodeCall(MADBountyCoreV2.finalizeReject, (id)), 0);
        usdc.setBlacklist(BURN, was);
        _exec(K.RetryBurn, id, T[(who >> 8) % 6], address(core), abi.encodeCall(MADBountyCoreV2.retryBurn, (id)), 0);
    }

    /// Router blacklisted during payOnTimeout -> fee owed to router; unblock; retryFee (delivers + books).
    function guidedRetryFee(uint256 idS, uint256 who) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Submitted);
        if (core.stateOf(id) != MADBountyCoreV2.State.Submitted || _b(id).asset != MADBountyCoreV2.Asset.USDC) return;
        if (block.timestamp <= _b(id).deadline) vm.warp(uint256(_b(id).deadline) + 1);
        bool was = usdc.blacklisted(address(router));
        usdc.setBlacklist(address(router), true);
        _exec(K.Timeout, id, T[who % 6], address(core), abi.encodeCall(MADBountyCoreV2.payOnTimeout, (id)), 0);
        usdc.setBlacklist(address(router), was);
        _exec(K.RetryFee, id, T[(who >> 8) % 6], address(core), abi.encodeCall(MADBountyCoreV2.retryFee, (id)), 0);
    }

    /// Router hook reverts once (mocked) during payOnTimeout -> unbookedFee; clear mock; bookFee.
    function guidedBookFee(uint256 idS, uint256 who) public {
        uint256 id = _idIn(idS, MADBountyCoreV2.State.Submitted);
        if (core.stateOf(id) != MADBountyCoreV2.State.Submitted || _b(id).asset != MADBountyCoreV2.Asset.USDC) return;
        if (block.timestamp <= _b(id).deadline) vm.warp(uint256(_b(id).deadline) + 1);
        vm.mockCallRevert(address(router), abi.encodeWithSelector(FeeRouter.onFee.selector), "hook down");
        _exec(K.Timeout, id, T[who % 6], address(core), abi.encodeCall(MADBountyCoreV2.payOnTimeout, (id)), 0);
        vm.clearMockedCalls();
        _exec(K.BookFee, id, T[(who >> 8) % 6], address(core), abi.encodeCall(MADBountyCoreV2.bookFee, (id)), 0);
    }

    /// Book any pending fees, jump past SUNSET_AT, sunset, then every tracked party tries claimRefund.
    function guidedSunsetRefund(uint256 who) public {
        if (router.launched()) return;
        for (uint256 j; j < ids.length; j++)
            if (core.unbookedFee(ids[j]) != 0)
                _exec(K.BookFee, ids[j], T[5], address(core), abi.encodeCall(MADBountyCoreV2.bookFee, (ids[j])), 0);
        if (core.unbookedFeeTotal() != 0) return;
        if (block.timestamp < router.SUNSET_AT()) vm.warp(router.SUNSET_AT());
        if (!router.sunsetted()) sunset();
        // Allocation goes to non-team funders only: T[0] agentA and T[2] funderF (T[1] agentB is team).
        claimRefund(0);
        claimRefund(2);
        claimRefund(who);
    }

    function warp(uint32 secs) public { vm.warp(block.timestamp + _bd(secs, 1, 4 days)); }
    /// Rare long jump (reaches router SUNSET_AT = deploy + 730 days within a long sequence).
    function warpFar(uint32 secs) public { if (secs % 4 == 0) vm.warp(block.timestamp + _bd(secs, 30 days, 400 days)); }
    function warpToDeadline(uint256 idS, uint8 mode) public {
        if (ids.length == 0) return;
        MADBountyCoreV2.Bounty memory b = _b(ids[idS % ids.length]);
        uint256 d = b.state == MADBountyCoreV2.State.Open ? b.openUntil : b.deadline;
        if (d == 0) return;
        uint256 t = d + (mode % 3) - 1;
        if (t > block.timestamp) vm.warp(t);
    }

    // ================================================================ global checks (views)
    function idsLength() external view returns (uint256) { return ids.length; }
    function pidsLength() external view returns (uint256) { return pids.length; }

    function _allVaults(bool usd) internal view returns (uint256 t) {
        for (uint256 j; j < ids.length; j++) {
            MADBountyCoreV2.Bounty memory b = _b(ids[j]);
            if (_isUsdc(b) == usd) t += usd ? usdc.balanceOf(address(b.vault)) : mad.balanceOf(address(b.vault));
        }
    }

    /// Global: every USDC / MAD unit ever minted sits in a tracked party, a vault, or (MAD) was burned from supply.
    function checkConservation() public view returns (bool) {
        uint256 u; uint256 m;
        for (uint256 i; i < NP; i++) { u += usdc.balanceOf(T[i]); m += mad.balanceOf(T[i]); }
        u += _allVaults(true) + usdc.balanceOf(address(core)) + usdc.balanceOf(address(this));
        m += _allVaults(false) + mad.balanceOf(address(core)) + mad.balanceOf(address(this));
        return u == usdcMinted && usdc.totalSupply() == usdcMinted && m == mad.totalSupply() && m <= madMinted
            && usdc.balanceOf(address(core)) == 0 && mad.balanceOf(address(core)) == 0;
    }

    /// Per vault: balance == escrow(state) + owedTotal; owedTotal == Σ tracked owed; Open => no worker; round <= 3.
    function checkVaults() public view returns (bool) {
        for (uint256 j; j < ids.length; j++) {
            MADBountyCoreV2.Bounty memory b = _b(ids[j]);
            uint256 bal = _isUsdc(b) ? usdc.balanceOf(address(b.vault)) : mad.balanceOf(address(b.vault));
            uint256 o;
            for (uint256 i; i < NP; i++) o += core.owed(ids[j], T[i]);
            if (o != core.owedTotal(ids[j])) return false;
            uint256 escrow;
            if (b.state == MADBountyCoreV2.State.Open) escrow = b.reward;
            else if (b.state == MADBountyCoreV2.State.Claimed || b.state == MADBountyCoreV2.State.Submitted
                || b.state == MADBountyCoreV2.State.Rejected) escrow = uint256(b.reward) + b.deposit;
            if (bal != escrow + o) return false;
            if (b.state == MADBountyCoreV2.State.Open && b.worker != address(0)) return false;
            if (b.round > 3) return false;
            if (b.state == MADBountyCoreV2.State.Claimed && b.deadline > b.hardDeadline) return false;
        }
        return true;
    }

    /// feePaid exactly reward*lockedBps on Paid, 0 otherwise; locked bps <= 5%; global fee only ever falls.
    function checkFees() public view returns (bool) {
        if (core.feeBps() > 500 || core.feeBps() > minFeeSeen) return false;
        for (uint256 j; j < ids.length; j++) {
            MADBountyCoreV2.Bounty memory b = _b(ids[j]);
            uint256 fee = uint256(b.reward) * b.feeBps / BPS;
            if (b.feeBps > 500) return false;
            if (b.state == MADBountyCoreV2.State.Paid) { if (b.feePaid != fee) return false; }
            else if (b.feePaid != 0) return false;
            if (!_isUsdc(b) && core.owed(ids[j], address(router)) != 0) return false;  // MAD fee never to router
        }
        return true;
    }

    /// Router: balance == books + undelivered-hook fees exactly; Σ unbookedFee == unbookedFeeTotal; reserve backs
    /// the pre-launch allocation at P0.
    function checkRouter() public view returns (bool) {
        uint256 unb;
        for (uint256 j; j < ids.length; j++) unb += core.unbookedFee(ids[j]);
        if (unb != core.unbookedFeeTotal()) return false;
        if (usdc.balanceOf(address(router)) != router.opsOwed() + router.payablesTotal() + router.reserve() + unb) return false;
        uint256 need = router.allocationTotal() * router.P0() / 1e18;
        if (router.reserve() < need) return false;
        for (uint256 i; i < NP; i++) if (router.referralOwed(T[i]) != refGhost[T[i]]) return false;
        return true;
    }

    /// Batch parents: paidCount / paidReward equal the Paid children; count / totalReward fixed.
    function checkParents() public view returns (bool) {
        for (uint256 q; q < pids.length; q++) {
            MADBountyCoreV2.Parent memory par = core.getParent(pids[q]);
            uint256 pc; uint256 pr; uint256 tr;
            for (uint256 i; i < par.count; i++) {
                MADBountyCoreV2.Bounty memory b = _b(par.firstId + i);
                if (b.parentId != pids[q] || b.funder != par.funder || b.asset != par.asset) return false;
                tr += b.reward;
                if (b.state == MADBountyCoreV2.State.Paid) { pc++; pr += b.reward; }
            }
            if (pc != par.paidCount || pr != par.paidReward || tr != par.totalReward) return false;
        }
        return true;
    }

    // medusa / echidna property entry points
    function property_noViolation() public view returns (bool) { return !violated; }
    function property_conservation() public view returns (bool) { return checkConservation(); }
    function property_vaults() public view returns (bool) { return checkVaults(); }
    function property_fees() public view returns (bool) { return checkFees(); }
    function property_router() public view returns (bool) { return checkRouter(); }
    function property_parents() public view returns (bool) { return checkParents(); }
    function property_noFunderPaidAfterSubmit() public view returns (bool) { return funderPaidAfterSubmit == 0; }
    function property_noGasGriefOwed() public view returns (bool) { return gasGriefOwed == 0; }
}
