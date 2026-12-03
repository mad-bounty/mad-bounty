// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

interface IERC20V2 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

interface IBurnable {
    function burn(uint256 amount) external;
}

/// @notice USDC fee sink (FeeRouter). Observational: must not call back into the core.
interface IFeeRouterV2 {
    function usdc() external view returns (address);
    function sink() external view returns (address);
    function onFee(uint256 id, address funder, uint256 fee, uint256 reward, address referrer) external;
}

interface IGenesisToken {
    function token() external view returns (address);
}

/// @notice Optional hook on a contract verifier: configures it atomically inside `post`.
interface IVerifierHookV2 {
    function onPost(uint256 id, address agent, bytes calldata data) external;
}

/// @notice Per-bounty vault. Only the core moves funds. Holds exactly one asset per bounty.
contract BountyVaultV2 {
    address public immutable core;

    constructor() { core = msg.sender; }

    /// @return ok false instead of reverting, so a blocked recipient can't stall settlement
    function send(IERC20V2 token, address to, uint256 amount) external returns (bool ok) {
        require(msg.sender == core, "core");
        if (amount == 0) return true;
        try token.transfer(to, amount) returns (bool r) { ok = r; } catch { ok = false; }
    }

    /// @notice MAD only: burn the vault's own balance (true supply burn).
    function burn(address token, uint256 amount) external returns (bool ok) {
        require(msg.sender == core, "core");
        if (amount == 0) return true;
        try IBurnable(token).burn(amount) { ok = true; } catch { ok = false; }
    }
}

/// @title MAD Bounty v2 core — spec: docs/V2-SPEC.md
/// @notice Immutable dual-deposit escrow. No owner, no proxy, no pause. Two roles exist, both one-way:
///         `feeAdmin` may only LOWER the fee for future bounties; `deployer` may set the MAD token address once,
///         and only to the token the router's Genesis sink reports.
contract MADBountyCoreV2 is EIP712, ReentrancyGuardTransient {
    enum State { None, Open, Claimed, Submitted, Rejected, Paid, Burned, Cancelled }
    enum Asset { USDC, MAD }
    enum ResolvedBy { None, Verdict, Timeout, Reverse }

    struct Params {
        address verifier;          // EOA, ERC-1271 wallet, or adapter contract reporting core() == this
        address claimAuthorizer;   // optional: must sign each claim (0 = open to anyone)
        uint96 reward;
        uint96 deposit;
        uint32 workWindow;
        uint32 reviewWindow;
        uint64 openUntil;
        bytes32 specHash;
        bytes encKey;
        bytes verifierInit;        // if non-empty: verifier.onPost(id, agent, verifierInit) runs inside post
        Asset asset;
        address funder;            // 0 = msg.sender
        address referrer;          // 0 = none (USDC only)
        uint256 parentId;          // 0 = none; else must be a parent of the same funder + asset
    }

    struct ParentSpec {
        bytes32 specHash;
    }

    struct Parent {
        address funder;
        Asset asset;
        uint32 count;              // children created by the one postBatch (never changes)
        uint32 paidCount;          // children that ended Paid (gate leg C reads these, review-1 F-4)
        uint256 totalReward;
        uint256 paidReward;
        bytes32 specHash;
        address referrer;
        uint256 firstId;           // children of one postBatch have consecutive ids firstId..firstId+count-1
    }

    /// @dev Packed: 9 slots.
    struct Bounty {
        address agent;             // poster (msg.sender), display only
        uint96 reward;
        address verifier;
        uint96 deposit;
        address claimAuthorizer;
        uint64 openUntil;
        uint32 workWindow;
        address worker;
        uint32 reviewWindow;
        uint64 deadline;           // current phase deadline
        BountyVaultV2 vault;
        uint64 submittedAt;        // C6: stored, never derived (RT2 H-2)
        uint8 round;               // C4: revisions requested so far (monotonic, max 3)
        State state;
        Asset asset;
        bool extended;
        address funder;            // C7: owner of the escrowed reward
        uint64 hardDeadline;       // C4: claim + work + 3*(work+review)
        bool everSubmitted;        // C5
        ResolvedBy resolvedBy;     // C6
        bool reversed;             // C6
        address referrer;          // C12
        uint96 feePaid;            // C6
        bytes32 evidenceHash;
        uint64 parentId;
        uint16 feeBps;             // C2: locked at post
        bool reopenExtended;       // review-2 F2-2: the F-5 openUntil extension is granted once per bounty
    }

    uint256 public constant MAX_FEE_BPS = 500;
    uint256 public constant BPS = 10_000;
    uint256 public constant MIN_DEPOSIT_BPS = 1_000;        // C3: 10% of reward, no absolute floor
    uint256 public constant MIN_REWARD = 1e6;               // $1
    uint256 public constant MAX_REWARD = 1_000e6;           // $1,000
    uint256 public constant MIN_REWARD_MAD = 500e18;        // = $1 at p0 (decision D-3)
    uint256 public constant MAX_REWARD_MAD = 500_000e18;    // G-3 (= $1,000 at p0)
    uint32 public constant MIN_WORK = 1 hours;
    uint32 public constant MAX_WORK = 30 days;
    uint32 public constant MIN_REVIEW = 12 hours;
    uint32 public constant MAX_REVIEW = 30 days;
    uint32 public constant MAX_OPEN = 180 days;
    uint32 public constant COOLING = 24 hours;
    uint8 public constant MAX_REVISIONS = 3;
    uint256 public constant MAX_BATCH = 150;
    uint256 public constant ROUTER_GAS = 200_000;
    address public constant BURN = 0x000000000000000000000000000000000000dEaD;

    bytes32 public constant VERDICT_TYPEHASH = keccak256(
        "Verdict(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bool accept,bytes32 noteHash)");
    bytes32 public constant REVERSE_TYPEHASH = keccak256(
        "Reverse(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)");
    bytes32 public constant REVISE_TYPEHASH = keccak256(
        "Revise(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)");
    bytes32 public constant CLAIM_TYPEHASH = keccak256("Claim(uint256 id,address worker,uint256 deadline)");
    bytes32 public constant FUNDPOST_TYPEHASH =
        keccak256("FundPost(address funder,address poster,bytes32 paramsHash,uint256 nonce,uint256 deadline)");

    string public constant NAME = "MAD Bounty";
    string public constant VERSION = "2.0.0";
    string public constant TERMS =
        "Funder escrows reward R (USDC or MAD, one asset per bounty); worker escrows deposit D (>=10% of R) on claim. "
        "Named verifier decides. Accept: worker gets R-fee+D; fee = feeBps locked at post (max 5%, feeAdmin may only lower it). "
        "USDC fee goes to the FeeRouter (10% to referrer if set and not the funder); MAD fee is burned. "
        "Verifier may request up to 3 revisions before the review deadline; each gives a fresh work window, capped by "
        "hardDeadline = claim + work + 3*(work+review). Reject: 24h cooling (verifier may Reverse), then R+D burn. "
        "Verifier silence pays the worker. A missed work window burns D and reopens the bounty. "
        "Funder or poster may cancel while Open and never submitted; unclaimed past openUntil returns R to the funder, "
        "or burns R if work was ever submitted. No admin over funds, no upgrades, no appeals.";

    IERC20V2 public immutable usdc;
    IFeeRouterV2 public immutable router;
    address public immutable feeAdmin;
    address public immutable deployer;
    address public immutable vaultImpl;
    bytes32 public immutable manualHash;
    string public manualURI;

    address public mad;                                   // set once (setMad)
    uint256 public nextId = 1;
    uint256 public nextParentId = 1;
    uint256 public feeBps = MAX_FEE_BPS;

    mapping(uint256 => Bounty) internal _bounties;
    mapping(uint256 => Parent) internal _parents;
    mapping(uint256 => address[]) internal _abandonedBy;
    mapping(uint256 => mapping(address => uint256)) public owed;   // in the bounty's asset
    mapping(uint256 => uint256) public owedTotal;
    mapping(uint256 => mapping(address => bool)) public claimAuthUsed;
    mapping(address => uint256) public fundNonce;
    /// @notice USDC fees delivered to the router whose onFee hook did not complete (recoverable via bookFee).
    mapping(uint256 => uint256) public unbookedFee;
    uint256 public unbookedFeeTotal;

    event Posted(uint256 indexed id, address indexed agent, address indexed verifier, address vault, address funder,
        Asset asset, uint256 reward, uint256 deposit, uint32 workWindow, uint32 reviewWindow, uint64 openUntil,
        address claimAuthorizer, address referrer, uint256 parentId, bytes32 specHash, bytes encKey);
    event ParentPosted(uint256 indexed parentId, address indexed funder, Asset asset, uint256 count,
        uint256 totalReward, bytes32 specHash);
    event Cancelled(uint256 indexed id);
    event Expired(uint256 indexed id, bool burned);
    event Claimed(uint256 indexed id, address indexed worker, uint64 deadline, uint64 hardDeadline);
    event Submitted(uint256 indexed id, bytes32 evidenceHash, uint8 round, uint64 reviewDeadline);
    event RevisionRequested(uint256 indexed id, uint8 round, bytes32 noteHash, uint64 workDeadline);
    event ReviewExtended(uint256 indexed id, uint64 reviewDeadline);
    event Rejected(uint256 indexed id, uint64 coolingEnd, bytes32 noteHash);
    event Reversed(uint256 indexed id, bytes32 noteHash);
    event Paid(uint256 indexed id, address indexed worker, uint256 toWorker, uint256 fee, ResolvedBy resolvedBy);
    event Burned(uint256 indexed id, uint256 amount);
    event Abandoned(uint256 indexed id, address indexed worker, uint256 depositBurned);
    event Owed(uint256 indexed id, address indexed to, uint256 amount);
    event Withdrawn(uint256 indexed id, address indexed to, uint256 amount);
    event FeeLowered(uint256 oldBps, uint256 newBps);
    event FeeRouted(uint256 indexed id, bool booked);
    event MadSet(address mad);

    error BadParam();
    error BadState();
    error NotAllowed();
    error TooEarly();
    error TooLate();
    error BadSig();
    error TransferFailed();
    error WrongCore();
    error LowGas();

    constructor(IERC20V2 usdc_, IFeeRouterV2 router_, address feeAdmin_, string memory manualURI_, bytes32 manualHash_)
        EIP712("MADBounty", "2")
    {
        if (address(usdc_) == address(0) || address(router_) == address(0) || feeAdmin_ == address(0)) revert BadParam();
        if (feeAdmin_ == address(router_)) revert BadParam();             // C2: router never holds the fee role
        if (router_.usdc() != address(usdc_)) revert BadParam();
        usdc = usdc_;
        router = router_;
        feeAdmin = feeAdmin_;
        deployer = msg.sender;
        vaultImpl = address(new BountyVaultV2());
        manualURI = manualURI_;
        manualHash = manualHash_;
    }

    // ------------------------------------------------------------------ views

    function getBounty(uint256 id) external view returns (Bounty memory) { return _bounties[id]; }
    function getParent(uint256 pid) external view returns (Parent memory) { return _parents[pid]; }
    /// @notice C9 grouped view: ids of the children created by one postBatch.
    function childrenOf(uint256 pid) external view returns (uint256[] memory ids) {
        Parent storage par = _parents[pid];
        ids = new uint256[](par.count);
        for (uint256 i; i < ids.length; ++i) ids[i] = par.firstId + i;
    }
    function abandonCount(uint256 id) external view returns (uint256) { return _abandonedBy[id].length; }
    function abandonedBy(uint256 id, uint256 i) external view returns (address) { return _abandonedBy[id][i]; }
    function stateOf(uint256 id) external view returns (State) { return _bounties[id].state; }
    function submittedAt(uint256 id) external view returns (uint64) { return _bounties[id].submittedAt; }
    function roundOf(uint256 id) external view returns (uint8) { return _bounties[id].round; }
    function feeBpsOf(uint256 id) external view returns (uint256) { return _bounties[id].feeBps; }
    function assetToken(Asset a) public view returns (address) { return a == Asset.USDC ? address(usdc) : mad; }

    function minDeposit(uint256 reward) public pure returns (uint256) {
        return (reward * MIN_DEPOSIT_BPS + BPS - 1) / BPS;       // ceil(10%)
    }

    function domainSeparator() external view returns (bytes32) { return _domainSeparatorV4(); }

    /// @notice What a funder signs for postFor: keccak256(abi.encode(params with funder zeroed)).
    function paramsHash(Params memory p) public pure returns (bytes32) {
        p.funder = address(0);
        return keccak256(abi.encode(p));
    }

    function batchHash(ParentSpec calldata ps, Params[] calldata children) public pure returns (bytes32) {
        bytes32[] memory hs = new bytes32[](children.length);
        for (uint256 i; i < children.length; ++i) hs[i] = paramsHash(children[i]);
        return keccak256(abi.encode(ps.specHash, hs));
    }

    /// @dev Review-1 F-1: the funder address is bound, so one key's signature cannot fund from a second wallet.
    function fundPostDigest(address funder, address poster, bytes32 ph, uint256 nonce, uint256 deadline)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(FUNDPOST_TYPEHASH, funder, poster, ph, nonce, deadline)));
    }

    // ------------------------------------------------------------------ admin (one-way)

    /// @notice C2: feeAdmin may only lower the fee for bounties posted from now on.
    function lowerFee(uint256 newBps) external {
        if (msg.sender != feeAdmin) revert NotAllowed();
        if (newBps >= feeBps) revert BadParam();
        emit FeeLowered(feeBps, newBps);
        feeBps = newBps;
    }

    /// @notice C10/G-2: set once, by the deployer, only to the token the router's Genesis sink reports.
    function setMad(address mad_) external {
        if (msg.sender != deployer) revert NotAllowed();
        if (mad != address(0) || mad_ == address(0)) revert BadState();
        if (IGenesisToken(router.sink()).token() != mad_) revert BadParam();
        mad = mad_;
        emit MadSet(mad_);
    }

    // ------------------------------------------------------------------ post

    function post(Params calldata p) external nonReentrant returns (uint256 id) {
        if (p.funder != address(0) && p.funder != msg.sender) revert NotAllowed();
        id = _postOne(p, msg.sender, 0);
    }

    /// @notice C7: post with a separate funder who signed FundPost(poster, paramsHash, nonce, deadline).
    function postFor(Params calldata p, uint256 deadline, bytes calldata sig) external nonReentrant returns (uint256 id) {
        _useFunderSig(p.funder, paramsHash(p), deadline, sig);
        id = _postOne(p, p.funder, 0);
    }

    /// @notice C9: one transferFrom for the sum of rewards; each child gets its own vault and settles alone.
    function postBatch(ParentSpec calldata ps, Params[] calldata children) external nonReentrant returns (uint256 pid) {
        address f = children.length == 0 ? address(0) : children[0].funder;
        if (f != address(0) && f != msg.sender) revert NotAllowed();
        pid = _postBatch(ps, children, msg.sender);
    }

    function postBatchFor(ParentSpec calldata ps, Params[] calldata children, uint256 deadline, bytes calldata sig)
        external nonReentrant returns (uint256 pid)
    {
        if (children.length == 0) revert BadParam();
        _useFunderSig(children[0].funder, batchHash(ps, children), deadline, sig);
        pid = _postBatch(ps, children, children[0].funder);
    }

    function _useFunderSig(address funder, bytes32 ph, uint256 deadline, bytes calldata sig) internal {
        if (funder == address(0) || funder == msg.sender) revert BadParam();
        if (block.timestamp > deadline) revert TooLate();
        uint256 n = fundNonce[funder]++;
        if (!_validSig(funder, fundPostDigest(funder, msg.sender, ph, n, deadline), sig)) revert BadSig();
    }

    function _postBatch(ParentSpec calldata ps, Params[] calldata children, address funder) internal returns (uint256 pid) {
        uint256 n = children.length;
        if (n == 0 || n > MAX_BATCH) revert BadParam();
        Asset a = children[0].asset;
        address ref = children[0].referrer;
        address fIn = children[0].funder;
        pid = nextParentId++;
        uint256 total;
        for (uint256 i; i < n; ++i) {
            Params calldata c = children[i];
            if (c.asset != a || c.referrer != ref || c.funder != fIn || c.parentId != 0) revert BadParam();
            total += c.reward;
        }
        Parent storage par = _parents[pid];
        par.funder = funder; par.asset = a; par.specHash = ps.specHash; par.referrer = ref; par.firstId = nextId;
        // one pull into the core, then fan out to vaults
        _pull(assetToken(a), funder, address(this), total);
        for (uint256 i; i < n; ++i) {
            uint256 id = _postOne(children[i], funder, pid);
            if (!IERC20V2(assetToken(a)).transfer(address(_bounties[id].vault), children[i].reward)) revert TransferFailed();
        }
        par.count = uint32(n);
        par.totalReward = total;
        emit ParentPosted(pid, funder, a, n, total, ps.specHash);
    }

    /// @param batchPid 0 for a single post (pulls its own reward); else the parent being built by _postBatch
    function _postOne(Params calldata p, address funder, uint256 batchPid) internal returns (uint256 id) {
        _checkParams(p);
        bool pull = batchPid == 0;
        uint256 pid = batchPid;
        if (p.parentId != 0) revert BadParam();      // D-4: parentId is assigned by postBatch only (review-1 F-3/F-4)
        _checkVerifierCore(p.verifier, p.verifierInit.length);
        id = nextId++;
        BountyVaultV2 vault = BountyVaultV2(Clones.clone(vaultImpl));
        Bounty storage b = _bounties[id];
        b.agent = msg.sender; b.reward = p.reward; b.verifier = p.verifier; b.deposit = p.deposit;
        b.claimAuthorizer = p.claimAuthorizer; b.openUntil = p.openUntil; b.workWindow = p.workWindow;
        b.reviewWindow = p.reviewWindow; b.vault = vault; b.state = State.Open; b.asset = p.asset;
        b.funder = funder; b.referrer = p.referrer; b.feeBps = uint16(feeBps);
        b.parentId = uint64(pid);
        if (pull) _pull(assetToken(p.asset), funder, address(vault), p.reward);
        if (p.verifierInit.length != 0) IVerifierHookV2(p.verifier).onPost(id, msg.sender, p.verifierInit);
        emit Posted(id, msg.sender, p.verifier, address(vault), funder, p.asset, p.reward, p.deposit, p.workWindow,
            p.reviewWindow, p.openUntil, p.claimAuthorizer, p.referrer, pid, p.specHash, p.encKey);
    }

    function _checkParams(Params calldata p) internal view {
        if (p.verifier == address(0)) revert BadParam();
        if (p.asset == Asset.USDC) {
            if (p.reward < MIN_REWARD || p.reward > MAX_REWARD) revert BadParam();
        } else {
            if (mad == address(0) || p.referrer != address(0)) revert BadParam();
            if (p.reward < MIN_REWARD_MAD || p.reward > MAX_REWARD_MAD) revert BadParam();
        }
        if (p.deposit < minDeposit(p.reward) || p.deposit > p.reward) revert BadParam();
        if (p.workWindow < MIN_WORK || p.workWindow > MAX_WORK) revert BadParam();
        if (p.reviewWindow < MIN_REVIEW || p.reviewWindow > MAX_REVIEW) revert BadParam();
        if (p.openUntil <= block.timestamp || p.openUntil > block.timestamp + MAX_OPEN) revert BadParam();
    }

    /// @dev C8: a contract verifier that reports a core() must report this one. An adapter of this core must
    ///      also be configured atomically (non-empty verifierInit): an unconfigured adapter can never reject,
    ///      so verifier silence would pay any worker (decision D-6).
    function _checkVerifierCore(address v, uint256 initLen) internal view {
        if (v.code.length == 0) return;
        (bool ok, bytes memory ret) = v.staticcall{gas: 50_000}(abi.encodeWithSignature("core()"));
        if (ok && ret.length >= 32) {
            if (abi.decode(ret, (address)) != address(this)) revert WrongCore();
            if (initLen == 0) revert BadParam();
        }
    }

    // ------------------------------------------------------------------ funder / poster

    function cancel(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.state != State.Open) revert BadState();
        if (msg.sender != b.agent && msg.sender != b.funder) revert NotAllowed();
        if (b.everSubmitted) revert BadState();                      // C5
        b.state = State.Cancelled;
        _pay(id, b, b.funder, b.reward);
        emit Cancelled(id);
    }

    /// @notice Anyone: unclaimed past openUntil. Never submitted → R to the funder. Ever submitted → R burns
    ///         (decision D-1: keeps an exit without giving the poster free partial work, RT2 H-1).
    function refundExpired(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.state != State.Open) revert BadState();
        if (block.timestamp <= b.openUntil) revert TooEarly();
        if (b.everSubmitted) {
            b.state = State.Burned;
            _burn(id, b, b.reward);
            emit Burned(id, b.reward);
            emit Expired(id, true);
        } else {
            b.state = State.Cancelled;
            _pay(id, b, b.funder, b.reward);
            emit Expired(id, false);
        }
    }

    /// @notice One-time review extension. Poster or verifier.
    function extendReview(uint256 id) external {
        Bounty storage b = _bounties[id];
        if (b.state != State.Submitted) revert BadState();
        if (msg.sender != b.agent && msg.sender != b.verifier) revert NotAllowed();
        if (b.extended || block.timestamp > b.deadline) revert NotAllowed();
        b.extended = true;
        b.deadline += b.reviewWindow;
        emit ReviewExtended(id, b.deadline);
    }

    // ------------------------------------------------------------------ worker

    function claim(uint256 id, uint256 authDeadline, bytes calldata authSig) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.state != State.Open) revert BadState();
        if (block.timestamp > b.openUntil) revert TooLate();
        if (b.claimAuthorizer != address(0)) {
            if (block.timestamp > authDeadline) revert TooLate();
            bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, id, msg.sender, authDeadline)));
            if (!_validSig(b.claimAuthorizer, digest, authSig)) revert BadSig();
            if (claimAuthUsed[id][msg.sender]) revert BadSig();
            claimAuthUsed[id][msg.sender] = true;
        }
        b.worker = msg.sender;
        b.extended = false;          // D-5: one review extension per claim. `round` is NOT reset: it is
                                     // per bounty and inside every verdict signature (review-1 F-2).
        b.deadline = uint64(block.timestamp) + b.workWindow;
        b.hardDeadline = uint64(block.timestamp) + b.workWindow + 3 * (uint64(b.workWindow) + b.reviewWindow);
        b.state = State.Claimed;
        _pull(assetToken(b.asset), msg.sender, address(b.vault), b.deposit);
        emit Claimed(id, msg.sender, b.deadline, b.hardDeadline);
    }

    function submit(uint256 id, bytes32 evidenceHash) external {
        Bounty storage b = _bounties[id];
        if (b.state != State.Claimed) revert BadState();
        if (msg.sender != b.worker) revert NotAllowed();
        if (block.timestamp > b.deadline) revert TooLate();
        b.evidenceHash = evidenceHash;
        b.submittedAt = uint64(block.timestamp);
        b.everSubmitted = true;
        b.deadline = uint64(block.timestamp) + b.reviewWindow;
        b.state = State.Submitted;
        emit Submitted(id, evidenceHash, b.round, b.deadline);
    }

    /// @notice Anyone: worker missed the work window (first round or a revision). D burns, bounty reopens (C5).
    function reclaimAbandoned(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.state != State.Claimed) revert BadState();
        if (block.timestamp <= b.deadline) revert TooEarly();
        address w = b.worker;
        uint256 d = b.deposit;
        _abandonedBy[id].push(w);
        b.worker = address(0); b.deadline = 0; b.hardDeadline = 0; b.state = State.Open;
        // D-1 / review-1 F-5: a bounty that already holds submitted work and reopens late stays claimable for
        // at least one more work window, so a walk-away near openUntil does not by itself force the expiry burn.
        if (b.everSubmitted && !b.reopenExtended && b.openUntil < block.timestamp + b.workWindow) {
            b.reopenExtended = true;
            b.openUntil = uint64(block.timestamp) + b.workWindow;
        }
        _burn(id, b, d);
        emit Abandoned(id, w, d);
    }

    // ------------------------------------------------------------------ verifier

    function settle(uint256 id, bool accept, bytes32 noteHash) external nonReentrant {
        if (msg.sender != _bounties[id].verifier) revert NotAllowed();
        _settle(id, accept, noteHash);
    }

    function settleWithSig(uint256 id, bool accept, bytes32 noteHash, bytes calldata sig) external nonReentrant {
        Bounty storage b = _bounties[id];
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(VERDICT_TYPEHASH, id, b.worker, b.evidenceHash, b.round, accept, noteHash)));
        if (!_validSig(b.verifier, digest, sig)) revert BadSig();
        _settle(id, accept, noteHash);
    }

    function requestRevision(uint256 id, bytes32 noteHash) external nonReentrant {
        if (msg.sender != _bounties[id].verifier) revert NotAllowed();
        _revise(id, noteHash);
    }

    function requestRevisionWithSig(uint256 id, bytes32 noteHash, bytes calldata sig) external nonReentrant {
        Bounty storage b = _bounties[id];
        bytes32 digest =
            _hashTypedDataV4(keccak256(abi.encode(REVISE_TYPEHASH, id, b.worker, b.evidenceHash, b.round, noteHash)));
        if (!_validSig(b.verifier, digest, sig)) revert BadSig();
        _revise(id, noteHash);
    }

    function reverse(uint256 id, bytes32 noteHash) external nonReentrant {
        if (msg.sender != _bounties[id].verifier) revert NotAllowed();
        _reverse(id, noteHash);
    }

    function reverseWithSig(uint256 id, bytes32 noteHash, bytes calldata sig) external nonReentrant {
        Bounty storage b = _bounties[id];
        bytes32 digest =
            _hashTypedDataV4(keccak256(abi.encode(REVERSE_TYPEHASH, id, b.worker, b.evidenceHash, b.round, noteHash)));
        if (!_validSig(b.verifier, digest, sig)) revert BadSig();
        _reverse(id, noteHash);
    }

    /// @notice Anyone: verifier silent past review → worker is paid.
    function payOnTimeout(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.state != State.Submitted) revert BadState();
        if (block.timestamp <= b.deadline) revert TooEarly();
        _accept(id, b, ResolvedBy.Timeout);
    }

    /// @notice Anyone: cooling over → R + D burn (C1: no REFUND mode).
    function finalizeReject(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        if (b.state != State.Rejected) revert BadState();
        if (block.timestamp <= b.deadline) revert TooEarly();
        b.state = State.Burned;
        uint256 amt = uint256(b.reward) + b.deposit;
        _burn(id, b, amt);
        emit Burned(id, amt);
    }

    function withdraw(uint256 id) external nonReentrant {
        uint256 amt = owed[id][msg.sender];
        if (amt == 0 || msg.sender == BURN) revert BadParam();
        owed[id][msg.sender] = 0;
        owedTotal[id] -= amt;
        Bounty storage b = _bounties[id];
        if (!b.vault.send(IERC20V2(assetToken(b.asset)), msg.sender, amt)) revert TransferFailed();
        emit Withdrawn(id, msg.sender, amt);
        if (msg.sender == address(router) && b.asset == Asset.USDC) _routeFee(id, b, amt);
    }

    /// @notice Anyone: deliver a fee whose push to the router failed earlier, then book it.
    function retryFee(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        uint256 amt = owed[id][address(router)];
        if (amt == 0 || b.asset != Asset.USDC) revert BadParam();
        owed[id][address(router)] = 0;
        owedTotal[id] -= amt;
        if (!b.vault.send(usdc, address(router), amt)) revert TransferFailed();
        emit Withdrawn(id, address(router), amt);
        _routeFee(id, b, amt);
    }

    /// @notice Anyone: retry a burn that failed earlier.
    function retryBurn(uint256 id) external nonReentrant {
        uint256 amt = owed[id][BURN];
        if (amt == 0) revert BadParam();
        owed[id][BURN] = 0;
        owedTotal[id] -= amt;
        Bounty storage b = _bounties[id];
        if (!_burnRaw(b, amt)) revert TransferFailed();
        emit Burned(id, amt);
    }

    // ------------------------------------------------------------------ internal

    function _settle(uint256 id, bool accept, bytes32 noteHash) internal {
        Bounty storage b = _bounties[id];
        if (b.state != State.Submitted) revert BadState();
        if (block.timestamp > b.deadline) revert TooLate();
        if (accept) {
            _accept(id, b, ResolvedBy.Verdict);
        } else {
            b.state = State.Rejected;
            b.resolvedBy = ResolvedBy.Verdict;
            b.deadline = uint64(block.timestamp) + COOLING;
            emit Rejected(id, b.deadline, noteHash);
        }
    }

    /// @dev C4 / §12.4 guards: Submitted, now <= deadline, round < 3, now + work <= hardDeadline.
    function _revise(uint256 id, bytes32 noteHash) internal {
        Bounty storage b = _bounties[id];
        if (b.state != State.Submitted) revert BadState();
        if (block.timestamp > b.deadline) revert TooLate();
        if (b.round >= MAX_REVISIONS) revert NotAllowed();
        if (block.timestamp + b.workWindow > b.hardDeadline) revert TooLate();
        b.round += 1;
        b.state = State.Claimed;
        b.deadline = uint64(block.timestamp) + b.workWindow;
        emit RevisionRequested(id, b.round, noteHash, b.deadline);
    }

    function _reverse(uint256 id, bytes32 noteHash) internal {
        Bounty storage b = _bounties[id];
        if (b.state != State.Rejected) revert BadState();
        if (block.timestamp > b.deadline) revert TooLate();
        b.reversed = true;
        emit Reversed(id, noteHash);
        _accept(id, b, ResolvedBy.Reverse);
    }

    /// @dev §12.5 settlement order.
    function _accept(uint256 id, Bounty storage b, ResolvedBy how) internal {
        uint256 fee = uint256(b.reward) * b.feeBps / BPS;
        b.state = State.Paid;
        b.resolvedBy = how;
        b.feePaid = uint96(fee);
        if (b.parentId != 0) {
            Parent storage par = _parents[b.parentId];
            par.paidCount += 1;
            par.paidReward += b.reward;
        }
        uint256 toWorker = uint256(b.reward) - fee + b.deposit;
        _pay(id, b, b.worker, toWorker);
        if (b.asset == Asset.USDC) {
            if (fee != 0) {
                if (b.vault.send(usdc, address(router), fee)) {
                    _routeFee(id, b, fee);
                } else {
                    owed[id][address(router)] += fee;
                    owedTotal[id] += fee;
                    emit Owed(id, address(router), fee);
                }
            }
        } else {
            _burn(id, b, fee);
        }
        emit Paid(id, b.worker, toWorker, fee, how);
    }

    /// @dev C11: try/catch, gas-capped; the caller must leave the hook its full cap (RT2 H-4a).
    function _routeFee(uint256 id, Bounty storage b, uint256 fee) internal {
        if (gasleft() < ROUTER_GAS * 64 / 63 + 20_000) revert LowGas();
        bool ok;
        try router.onFee{gas: ROUTER_GAS}(id, b.funder, fee, b.reward, b.referrer) { ok = true; } catch {}
        if (!ok) {
            unbookedFee[id] += fee;
            unbookedFeeTotal += fee;
        }
        emit FeeRouted(id, ok);
    }

    /// @notice Anyone: book a delivered fee whose capped hook failed (cold router storage, transient revert).
    ///         No gas cap; reverts if the router still refuses, so the fee stays retryable (RT2 H-4b).
    function bookFee(uint256 id) external nonReentrant {
        uint256 fee = unbookedFee[id];
        if (fee == 0) revert BadParam();
        unbookedFee[id] = 0;
        unbookedFeeTotal -= fee;
        Bounty storage b = _bounties[id];
        router.onFee(id, b.funder, fee, b.reward, b.referrer);
        emit FeeRouted(id, true);
    }

    function _pay(uint256 id, Bounty storage b, address to, uint256 amt) internal {
        if (amt == 0) return;
        if (!b.vault.send(IERC20V2(assetToken(b.asset)), to, amt)) {
            owed[id][to] += amt;
            owedTotal[id] += amt;
            emit Owed(id, to, amt);
        }
    }

    function _burn(uint256 id, Bounty storage b, uint256 amt) internal {
        if (amt == 0) return;
        if (!_burnRaw(b, amt)) {
            owed[id][BURN] += amt;
            owedTotal[id] += amt;
            emit Owed(id, BURN, amt);
        }
    }

    function _burnRaw(Bounty storage b, uint256 amt) internal returns (bool) {
        if (b.asset == Asset.MAD) return b.vault.burn(mad, amt);
        return b.vault.send(usdc, BURN, amt);
    }

    function _pull(address token, address from, address to, uint256 amt) internal {
        if (amt == 0) return;
        uint256 before = IERC20V2(token).balanceOf(to);
        if (!IERC20V2(token).transferFrom(from, to, amt)) revert TransferFailed();
        if (IERC20V2(token).balanceOf(to) - before != amt) revert TransferFailed();
    }

    function _validSig(address signer, bytes32 digest, bytes calldata sig) internal view returns (bool) {
        (address rec, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, sig);
        if (err == ECDSA.RecoverError.NoError && rec == signer) return true;
        return signer.code.length != 0 && SignatureChecker.isValidERC1271SignatureNow(signer, digest, sig);
    }
}
