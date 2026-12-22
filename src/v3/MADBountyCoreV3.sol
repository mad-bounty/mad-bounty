// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title MADBountyCoreV3
/// @notice Immutable, operator-free, single-token escrow implementing docs/V3-ARCHITECTURE.md.
///         One escrow, two modes: MAD (poster review, timeout pays worker but is NOT verified) and
///         VERIFIED (named judge, or the built-in atomic inline-body digest rule). All financial
///         outcomes accrue pull credits and no closing path calls the token at all: destroying value
///         allocates a fixed-beneficiary pull credit to the dead address BURN, which anyone may
///         later withdraw to BURN but nobody can redirect. Allocation is not a transfer or a supply
///         burn. No owner, proxy, pause, upgrade or discretionary withdrawal.
contract MADBountyCoreV3 is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Mode { MAD, VerifiedJudge, VerifiedRule }
    enum State { None, Open, Claimed, Submitted, Rejected, Closed }
    enum Outcome {
        None,
        Cancelled,
        ExpiredOpen,
        Accepted,
        ReversedAccepted,
        RejectedBurned,
        TimeoutPaidWorker,
        ExpiredMissingFirst,
        ExpiredMissingRevision,
        AcceptedJudge,
        Unresolved,
        AcceptedRule
    }
    /// @dev SinkReward / SinkStake allocate a pull credit to BURN; they are not a token call and
    ///      do not by themselves reduce supply or move tokens.
    enum Leg {
        RewardRefund,
        StakeRefund,
        WorkerReward,
        WorkerStakeReturn,
        Fee,
        TipReturn,
        TipCaller,
        SinkReward,
        SinkStake
    }

    struct PostParams {
        Mode mode;
        address judge;
        uint96 reward;          // R; worker stake D == R
        uint96 tip;             // T; poster-funded finalizer tip, 0 < T <= floor(R/20)
        uint32 workWindow;
        uint32 reviewWindow;
        uint64 openUntil;
        bytes32 ruleCommitment; // VerifiedRule: keccak256(exact inline body)
        bytes spec;             // mandatory bounded inline spec
    }

    /// @dev Exactly one substantive form per delivery:
    ///      - inline body: non-empty body, artifactDigest == keccak256(body), ref/encRef empty;
    ///      - content reference: typed ref (scheme:locator, not a naked hash), body/encRef empty;
    ///      - encrypted reference: typed encRef, body/ref empty.
    struct Delivery {
        bytes body;             // inline substantive body
        bytes32 artifactDigest; // nonzero; must equal keccak256(body) for inline delivery
        bytes ref;              // typed content-addressed reference
        bytes encRef;           // typed encrypted reference for confidential jobs
    }

    struct Bounty {
        address poster;
        uint96 reward;
        address worker;
        uint96 tip;
        address judge;
        uint32 workWindow;
        uint32 reviewWindow;
        Mode mode;
        State state;
        uint8 round;
        Outcome outcome;
        uint64 openUntil;
        uint64 deadline;        // openUntil while Open; work deadline while Claimed; review deadline while Submitted
        uint64 coolingUntil;    // MAD rejection cooling
        bytes32 specHash;
        bytes32 ruleCommitment;
        bytes32 evidenceHash;
        bytes32 feedbackHash;
        bool judgeAccepted;
    }

    string public constant VERSION = "3.0.0";
    string public constant NAME = "MAD Bounty v3";

    IERC20 public immutable TOKEN;
    address public immutable FEE_RECIPIENT;

    uint256 public constant BPS = 10_000;
    uint256 public constant FEE_DIVISOR = 20; // fee = floor(R / 20) on successful payment only
    uint32 public constant MIN_WINDOW = 24 hours;
    uint32 public constant MAX_WINDOW = 30 days;
    uint32 public constant MAX_OPEN = 30 days;
    uint32 public constant COOLING = 24 hours;
    uint8 public constant MAX_REVISIONS = 3;

    uint256 public constant MAX_SPEC_BYTES = 2048;
    uint256 public constant MAX_BODY_BYTES = 2048;
    uint256 public constant MAX_REF_BYTES = 256;
    uint256 public constant MAX_ENC_REF_BYTES = 256;
    uint256 public constant MAX_FEEDBACK_BYTES = 512;

    address public constant BURN = 0x000000000000000000000000000000000000dEaD;

    /// @notice Built-in rule identifier. Commitment is keccak256(exact inline body bytes).
    bytes32 public constant RULE_EXACT_BYTES = keccak256("MADBountyV3.EXACT_BYTES.v1");

    uint256 public nextId;
    uint256 public totalOutstanding;

    mapping(uint256 => Bounty) internal _bounties;
    mapping(uint256 => mapping(address => uint256)) internal _credits;
    mapping(uint256 => uint256) public creditedOf;
    /// @notice Total pull credit allocated to BURN for a bounty (allocation, not a transfer or burn).
    mapping(uint256 => uint256) public sunkOf;
    mapping(uint256 => uint256) public withdrawnOf;

    event Posted(
        uint256 indexed id,
        address indexed poster,
        Mode mode,
        address judge,
        uint96 reward,
        uint96 tip,
        uint32 workWindow,
        uint32 reviewWindow,
        uint64 openUntil,
        bytes32 specHash,
        bytes32 ruleCommitment,
        bytes spec
    );
    event JudgeAccepted(uint256 indexed id, address indexed judge, bytes32 termsHash);
    event Claimed(
        uint256 indexed id,
        address indexed worker,
        uint8 round,
        uint64 deadline,
        uint96 stake,
        bytes32 termsHash
    );
    event Submitted(
        uint256 indexed id,
        address indexed worker,
        uint8 round,
        bytes32 evidenceHash,
        uint64 reviewDeadline,
        bytes body,
        bytes32 artifactDigest,
        bytes ref,
        bytes encRef
    );
    event Reviewed(
        uint256 indexed id,
        address indexed actor,
        uint8 round,
        bytes32 evidenceHash,
        bool accepted,
        bytes feedback
    );
    event RevisionRequested(
        uint256 indexed id,
        address indexed actor,
        uint8 round,
        bytes32 evidenceHash,
        uint64 newDeadline,
        bytes feedback
    );
    event Rejected(
        uint256 indexed id,
        address indexed poster,
        uint8 round,
        bytes32 evidenceHash,
        uint64 coolingUntil,
        bytes feedback
    );
    event Reversed(
        uint256 indexed id,
        address indexed poster,
        uint8 round,
        bytes32 evidenceHash,
        bytes feedback
    );
    event Credited(uint256 indexed id, address indexed beneficiary, uint256 amount, Leg leg);
    /// @notice Allocation of value to the dead address credit. Not a token call, not a supply burn.
    event Sunk(uint256 indexed id, uint256 amount, Leg leg);
    event Withdrawn(uint256 indexed id, address indexed beneficiary, address indexed caller, uint256 amount);
    event Closed(uint256 indexed id, address indexed actor, Outcome outcome);

    constructor(IERC20 token_, address feeRecipient_) {
        require(address(token_) != address(0) && address(token_) != address(this), "token");
        require(address(token_).code.length > 0, "token code");
        require(
            feeRecipient_ != address(0) && feeRecipient_ != BURN && feeRecipient_ != address(this),
            "fee recipient"
        );
        TOKEN = token_;
        FEE_RECIPIENT = feeRecipient_;
    }

    // --------------------------------------------------------------------- views

    function getBounty(uint256 id) external view returns (Bounty memory) {
        return _bounties[id];
    }

    function stateOf(uint256 id) external view returns (State) {
        return _bounties[id].state;
    }

    function outcomeOf(uint256 id) external view returns (Outcome) {
        return _bounties[id].outcome;
    }

    function modeOf(uint256 id) external view returns (Mode) {
        return _bounties[id].mode;
    }

    function roundOf(uint256 id) external view returns (uint8) {
        return _bounties[id].round;
    }

    function deadlineOf(uint256 id) external view returns (uint64) {
        return _bounties[id].deadline;
    }

    function evidenceHashOf(uint256 id) external view returns (bytes32) {
        return _bounties[id].evidenceHash;
    }

    function specHashOf(uint256 id) external view returns (bytes32) {
        return _bounties[id].specHash;
    }

    function judgeAcceptedOf(uint256 id) external view returns (bool) {
        return _bounties[id].judgeAccepted;
    }

    /// @notice Exact funded terms a worker binds on claim and a named judge accepts before any claim.
    function termsHashOf(uint256 id) public view returns (bytes32) {
        Bounty storage b = _bounties[id];
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                id,
                b.mode,
                b.poster,
                b.judge,
                b.reward,
                b.tip,
                b.workWindow,
                b.reviewWindow,
                b.openUntil,
                b.specHash,
                b.ruleCommitment
            )
        );
    }

    function creditOf(uint256 id, address who) external view returns (uint256) {
        return _credits[id][who];
    }

    function feeOn(uint256 reward) public pure returns (uint256) {
        return reward / FEE_DIVISOR;
    }

    // --------------------------------------------------------------------- posting

    function post(PostParams calldata p) external nonReentrant returns (uint256 id) {
        require(p.reward > 0, "reward");
        require(p.tip > 0 && uint256(p.tip) <= uint256(p.reward) / FEE_DIVISOR, "tip");
        require(p.workWindow >= MIN_WINDOW && p.workWindow <= MAX_WINDOW, "work window");
        require(p.reviewWindow >= MIN_WINDOW && p.reviewWindow <= MAX_WINDOW, "review window");
        require(p.openUntil > block.timestamp, "open deadline");
        require(uint256(p.openUntil) <= block.timestamp + MAX_OPEN, "open too far");
        require(p.spec.length > 0 && p.spec.length <= MAX_SPEC_BYTES, "spec");

        address poster = msg.sender;
        require(poster != FEE_RECIPIENT && poster != BURN, "poster");

        address judge = p.judge;
        if (p.mode == Mode.MAD || p.mode == Mode.VerifiedRule) {
            require(judge == address(0), "judge");
        } else if (p.mode == Mode.VerifiedJudge) {
            require(
                judge != address(0) && judge != poster && judge != FEE_RECIPIENT && judge != BURN
                    && judge != address(this),
                "judge"
            );
        } else {
            revert("mode");
        }

        if (p.mode == Mode.VerifiedRule) {
            require(p.ruleCommitment != bytes32(0), "commitment");
        } else {
            require(p.ruleCommitment == bytes32(0), "commitment");
        }

        id = ++nextId;
        bytes32 specHash = keccak256(p.spec);
        Bounty storage b = _bounties[id];
        b.poster = poster;
        b.reward = p.reward;
        b.tip = p.tip;
        b.judge = judge;
        b.workWindow = p.workWindow;
        b.reviewWindow = p.reviewWindow;
        b.mode = p.mode;
        b.state = State.Open;
        b.openUntil = p.openUntil;
        b.deadline = p.openUntil;
        b.specHash = specHash;
        b.ruleCommitment = p.ruleCommitment;

        _pullExact(poster, uint256(p.reward) + uint256(p.tip));

        emit Posted(
            id,
            poster,
            p.mode,
            judge,
            p.reward,
            p.tip,
            p.workWindow,
            p.reviewWindow,
            p.openUntil,
            specHash,
            p.ruleCommitment,
            p.spec
        );
    }

    /// @notice Before claim only: the poster cancels and recovers R + T.
    function cancel(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Open, "state");
        require(msg.sender == b.poster, "poster");
        require(block.timestamp <= b.openUntil, "expired");

        _credit(id, b.poster, b.reward, Leg.RewardRefund);
        _credit(id, b.poster, b.tip, Leg.TipReturn);
        b.state = State.Closed;
        b.outcome = Outcome.Cancelled;
        emit Closed(id, msg.sender, Outcome.Cancelled);
    }

    /// @notice Permissionless close of an unclaimed bounty after openUntil. Reward returns to the poster,
    ///         the finalizer tip goes to the caller. Strict expiry.
    function expireOpen(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Open, "state");
        require(block.timestamp > b.openUntil, "not expired");

        _credit(id, b.poster, b.reward, Leg.RewardRefund);
        _credit(id, msg.sender, b.tip, Leg.TipCaller);
        b.state = State.Closed;
        b.outcome = Outcome.ExpiredOpen;
        emit Closed(id, msg.sender, Outcome.ExpiredOpen);
    }

    // --------------------------------------------------------------------- work

    /// @notice Named judge explicitly accepts the exact funded terms before any claim.
    function acceptJudge(uint256 id, bytes32 termsHash) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.mode == Mode.VerifiedJudge, "mode");
        require(msg.sender == b.judge, "judge");
        require(b.state == State.Open && block.timestamp <= b.openUntil, "state");
        require(!b.judgeAccepted, "accepted");
        require(termsHash == termsHashOf(id), "terms");
        b.judgeAccepted = true;
        emit JudgeAccepted(id, msg.sender, termsHash);
    }

    /// @notice Claim at or before openUntil (inclusive), binding the exact funded terms.
    ///         Worker stakes D == R exactly.
    function claim(uint256 id, bytes32 termsHash) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Open, "state");
        require(block.timestamp <= b.openUntil, "expired");
        require(termsHash == termsHashOf(id), "terms");

        address worker = msg.sender;
        require(worker != b.poster && worker != FEE_RECIPIENT && worker != BURN, "worker");
        require(worker != address(this), "worker");
        require(b.judge == address(0) || worker != b.judge, "worker");
        if (b.mode == Mode.VerifiedJudge) require(b.judgeAccepted, "consent");

        _pullExact(worker, b.reward);
        b.worker = worker;
        b.round = 0;
        b.state = State.Claimed;
        b.deadline = uint64(block.timestamp) + b.workWindow;
        emit Claimed(id, worker, 0, b.deadline, b.reward, termsHash);
    }

    /// @notice Submit the current round's delivery at or before the work deadline (inclusive).
    ///         The caller binds the expected round. A VerifiedRule submission must be an inline body
    ///         whose digest equals the poster's ruleCommitment; it validates atomically and settles
    ///         in this call, while a failed attempt reverts so the worker may retry before the deadline.
    function submit(uint256 id, uint8 expectedRound, Delivery calldata d) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Claimed, "state");
        require(msg.sender == b.worker, "worker");
        require(block.timestamp <= b.deadline, "expired");
        require(expectedRound == b.round, "stale round");
        _validateDelivery(d, b.mode, b.ruleCommitment);

        bytes32 evidenceHash = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                id,
                b.worker,
                b.round,
                d.body,
                d.artifactDigest,
                d.ref,
                d.encRef
            )
        );
        b.evidenceHash = evidenceHash;

        if (b.mode == Mode.VerifiedRule) {
            // _validateDelivery proved: inline body, artifactDigest == keccak256(body),
            // keccak256(body) == ruleCommitment.
            emit Submitted(id, b.worker, b.round, evidenceHash, 0, d.body, d.artifactDigest, d.ref, d.encRef);
            _payAccepted(id, b);
            _credit(id, b.poster, b.tip, Leg.TipReturn);
            b.state = State.Closed;
            b.outcome = Outcome.AcceptedRule;
            emit Closed(id, msg.sender, Outcome.AcceptedRule);
        } else {
            b.state = State.Submitted;
            b.deadline = uint64(block.timestamp) + b.reviewWindow;
            emit Submitted(
                id,
                b.worker,
                b.round,
                evidenceHash,
                b.deadline,
                d.body,
                d.artifactDigest,
                d.ref,
                d.encRef
            );
        }
    }

    /// @notice Missing delivery close. Round 0: refund R to poster, sink D to the dead address credit.
    ///         After revisions: sink both. Expired phase: the caller receives T. Strict expiry.
    function expireWork(uint256 id, uint8 round) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Claimed, "state");
        require(block.timestamp > b.deadline, "not expired");
        require(round == b.round, "stale round");

        if (b.round == 0) {
            _credit(id, b.poster, b.reward, Leg.RewardRefund);
            _sink(id, b.reward, Leg.SinkStake);
            b.outcome = Outcome.ExpiredMissingFirst;
        } else {
            _sink(id, b.reward, Leg.SinkReward);
            _sink(id, b.reward, Leg.SinkStake);
            b.outcome = Outcome.ExpiredMissingRevision;
        }
        _credit(id, msg.sender, b.tip, Leg.TipCaller);
        b.state = State.Closed;
        emit Closed(id, msg.sender, b.outcome);
    }

    // --------------------------------------------------------------------- review (MAD / named judge)

    /// @notice Review the current submission. Decisions are bound to the current round and evidence hash.
    ///         MAD: accept pays R-fee+D to worker; reject starts 24h cooling (tip already returned).
    ///         VerifiedJudge: accept pays as usual; reject sinks both stakes immediately.
    function review(uint256 id, uint8 round, bytes32 evidenceHash, bool accepted, bytes calldata feedback)
        external
        nonReentrant
    {
        Bounty storage b = _bounties[id];
        require(b.state == State.Submitted, "state");
        require(block.timestamp <= b.deadline, "expired");
        require(round == b.round && evidenceHash == b.evidenceHash, "stale");

        address actor = msg.sender;
        if (b.mode == Mode.MAD) {
            require(actor == b.poster, "poster");
        } else if (b.mode == Mode.VerifiedJudge) {
            require(actor == b.judge, "judge");
        } else {
            revert("mode");
        }
        _validateFeedback(feedback);
        b.feedbackHash = keccak256(feedback);
        emit Reviewed(id, actor, round, evidenceHash, accepted, feedback);

        if (accepted) {
            _payAccepted(id, b);
            _credit(id, b.poster, b.tip, Leg.TipReturn);
            b.state = State.Closed;
            b.outcome = b.mode == Mode.MAD ? Outcome.Accepted : Outcome.AcceptedJudge;
            emit Closed(id, actor, b.outcome);
        } else if (b.mode == Mode.MAD) {
            b.state = State.Rejected;
            b.coolingUntil = uint64(block.timestamp) + COOLING;
            // T stays escrowed: poster gets it back on reversal (normal close), otherwise the
            // caller of finalizeReject (expired cooling phase) receives it.
            emit Rejected(id, actor, round, evidenceHash, b.coolingUntil, feedback);
        } else {
            _credit(id, b.poster, b.tip, Leg.TipReturn);
            _sink(id, b.reward, Leg.SinkReward);
            _sink(id, b.reward, Leg.SinkStake);
            b.state = State.Closed;
            b.outcome = Outcome.RejectedBurned;
            emit Closed(id, actor, Outcome.RejectedBurned);
        }
    }

    /// @notice Request a revision of the current submission. Max 3, fixed new work window.
    function revise(uint256 id, uint8 round, bytes32 evidenceHash, bytes calldata feedback) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Submitted, "state");
        require(block.timestamp <= b.deadline, "expired");
        require(round == b.round && evidenceHash == b.evidenceHash, "stale");

        address actor = msg.sender;
        if (b.mode == Mode.MAD) {
            require(actor == b.poster, "poster");
        } else if (b.mode == Mode.VerifiedJudge) {
            require(actor == b.judge, "judge");
        } else {
            revert("mode");
        }
        require(b.round < MAX_REVISIONS, "revisions");
        _validateFeedback(feedback);

        b.round = round + 1;
        b.state = State.Claimed;
        b.deadline = uint64(block.timestamp) + b.workWindow;
        b.evidenceHash = bytes32(0);
        b.feedbackHash = keccak256(feedback);
        emit RevisionRequested(id, actor, b.round, evidenceHash, b.deadline, feedback);
    }

    /// @notice MAD poster reverses a rejection during the 24h cooling window (inclusive).
    function reverse(uint256 id, uint8 round, bytes32 evidenceHash, bytes calldata feedback) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Rejected, "state");
        require(msg.sender == b.poster, "poster");
        require(block.timestamp <= b.coolingUntil, "cooled");
        require(round == b.round && evidenceHash == b.evidenceHash, "stale");
        _validateFeedback(feedback);

        b.feedbackHash = keccak256(feedback);
        emit Reversed(id, msg.sender, round, evidenceHash, feedback);
        _payAccepted(id, b);
        _credit(id, b.poster, b.tip, Leg.TipReturn);
        b.state = State.Closed;
        b.outcome = Outcome.ReversedAccepted;
        emit Closed(id, msg.sender, Outcome.ReversedAccepted);
    }

    /// @notice After cooling, finalize an unreversed rejection by sinking R + D. No refund to the poster.
    function finalizeReject(uint256 id) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Rejected, "state");
        require(block.timestamp > b.coolingUntil, "cooling");

        _sink(id, b.reward, Leg.SinkReward);
        _sink(id, b.reward, Leg.SinkStake);
        _credit(id, msg.sender, b.tip, Leg.TipCaller);
        b.state = State.Closed;
        b.outcome = Outcome.RejectedBurned;
        emit Closed(id, msg.sender, Outcome.RejectedBurned);
    }

    /// @notice Permissionless close after the review deadline. MAD silence pays worker (recorded as timeout,
    ///         NOT verified) and gives the caller T. Named-judge silence is unresolved: D returns to the
    ///         worker, R is sunk to the dead address credit without a fee, and the caller gets T.
    ///         Never pays the worker reward on judge silence and never refunds R there.
    function expireReview(uint256 id, uint8 round, bytes32 evidenceHash) external nonReentrant {
        Bounty storage b = _bounties[id];
        require(b.state == State.Submitted, "state");
        require(block.timestamp > b.deadline, "not expired");
        require(round == b.round && evidenceHash == b.evidenceHash, "stale");

        _credit(id, msg.sender, b.tip, Leg.TipCaller);
        if (b.mode == Mode.MAD) {
            _payAccepted(id, b);
            b.outcome = Outcome.TimeoutPaidWorker;
        } else if (b.mode == Mode.VerifiedJudge) {
            _sink(id, b.reward, Leg.SinkReward);
            _credit(id, b.worker, b.reward, Leg.StakeRefund);
            b.outcome = Outcome.Unresolved;
        } else {
            revert("mode");
        }
        b.state = State.Closed;
        emit Closed(id, msg.sender, b.outcome);
    }

    // --------------------------------------------------------------------- withdrawals

    /// @notice Withdraw the caller's credit for a bounty.
    function withdraw(uint256 id) external nonReentrant {
        _withdraw(id, msg.sender, msg.sender);
    }

    /// @notice Permissionless withdrawal to a fixed beneficiary. The caller can never redirect funds.
    function withdrawFor(uint256 id, address beneficiary) external nonReentrant {
        _withdraw(id, beneficiary, msg.sender);
    }

    function _withdraw(uint256 id, address beneficiary, address caller) internal {
        require(beneficiary != address(0) && beneficiary != address(this), "beneficiary");
        uint256 amount = _credits[id][beneficiary];
        require(amount > 0, "no credit");

        _credits[id][beneficiary] = 0;
        withdrawnOf[id] += amount;
        totalOutstanding -= amount;
        uint256 before = TOKEN.balanceOf(beneficiary);
        TOKEN.safeTransfer(beneficiary, amount);
        require(TOKEN.balanceOf(beneficiary) - before == amount, "receipt");
        emit Withdrawn(id, beneficiary, caller, amount);
    }

    // --------------------------------------------------------------------- internal accounting

    function _payAccepted(uint256 id, Bounty storage b) internal {
        uint256 r = b.reward;
        uint256 fee = r / FEE_DIVISOR;
        _credit(id, b.worker, r - fee, Leg.WorkerReward);
        _credit(id, b.worker, r, Leg.WorkerStakeReturn);
        if (fee > 0) _credit(id, FEE_RECIPIENT, fee, Leg.Fee);
    }

    function _credit(uint256 id, address to, uint256 amount, Leg leg) internal {
        if (amount == 0) return;
        _credits[id][to] += amount;
        creditedOf[id] += amount;
        totalOutstanding += amount;
        emit Credited(id, to, amount, leg);
    }

    /// @dev Allocate a fixed-beneficiary pull credit to BURN. No token call is made while closing.
    function _sink(uint256 id, uint256 amount, Leg leg) internal {
        if (amount == 0) return;
        _credit(id, BURN, amount, leg);
        sunkOf[id] += amount;
        emit Sunk(id, amount, leg);
    }

    function _pullExact(address from, uint256 amount) internal {
        if (amount == 0) return;
        uint256 before = TOKEN.balanceOf(address(this));
        TOKEN.safeTransferFrom(from, address(this), amount);
        require(TOKEN.balanceOf(address(this)) - before == amount, "receipt");
    }

    function _validateDelivery(Delivery calldata d, Mode mode, bytes32 ruleCommitment) internal pure {
        require(d.body.length <= MAX_BODY_BYTES, "body");
        require(d.ref.length <= MAX_REF_BYTES, "ref");
        require(d.encRef.length <= MAX_ENC_REF_BYTES, "encRef");
        require(d.artifactDigest != bytes32(0), "digest");

        bool hasBody = d.body.length > 0;
        bool hasRef = d.ref.length > 0;
        bool hasEnc = d.encRef.length > 0;
        uint256 forms = (hasBody ? 1 : 0) + (hasRef ? 1 : 0) + (hasEnc ? 1 : 0);
        if (forms == 0) revert("form");
        if (forms > 1) revert("ambiguous");

        if (hasBody) {
            // Inline delivery: the digest binds the actual inline body.
            require(keccak256(d.body) == d.artifactDigest, "body digest");
        } else if (hasRef) {
            require(_isTypedRef(d.ref), "ref typed");
        } else {
            require(_isTypedRef(d.encRef), "encRef typed");
        }

        if (mode == Mode.VerifiedRule) {
            // Deterministic rule: only an inline body whose bytes hash to the commitment passes.
            require(hasBody && keccak256(d.body) == ruleCommitment, "rule");
        }
    }

    /// @dev Structural shape check only, not a semantic guarantee: `scheme:locator` where scheme is
    ///      RFC 3986 style, the locator is printable ASCII without whitespace, and the locator is not
    ///      a bare hex digest (optionally 0x-prefixed, at least 32 hex digits). Rejects naked hash
    ///      placeholders. It does not prove retrievability, content integrity, non-secrecy or that a
    ///      reference resolves; clients must still validate schemas and never auto-execute evidence.
    function _isTypedRef(bytes calldata r) internal pure returns (bool) {
        uint256 n = r.length;
        if (n < 3) return false;
        if (!_isAlpha(r[0])) return false;
        uint256 i = 1;
        while (i < n && r[i] != bytes1(0x3a)) {
            if (!_isSchemeChar(r[i])) return false;
            i++;
            if (i > 16) return false;
        }
        if (i >= n) return false; // no colon
        uint256 start = i + 1;
        if (start >= n) return false;

        uint256 s = start;
        if (n - s >= 2 && r[s] == bytes1(0x30) && (r[s + 1] == bytes1(0x78) || r[s + 1] == bytes1(0x58))) {
            s += 2;
        }
        if (s >= n) return false; // "0x" alone is not a locator
        bool allHex = true;
        uint256 hexDigits;
        for (uint256 j = start; j < n; j++) {
            bytes1 ch = r[j];
            if (ch < bytes1(0x21) || ch > bytes1(0x7e)) return false;
        }
        for (uint256 j = s; j < n; j++) {
            if (_isHexChar(r[j])) {
                hexDigits++;
            } else {
                allHex = false;
            }
        }
        if (allHex && hexDigits >= 32) return false; // naked hex digest locator
        return true;
    }

    function _isAlpha(bytes1 ch) internal pure returns (bool) {
        return (ch >= bytes1(0x41) && ch <= bytes1(0x5a)) || (ch >= bytes1(0x61) && ch <= bytes1(0x7a));
    }

    function _isSchemeChar(bytes1 ch) internal pure returns (bool) {
        return _isAlpha(ch) || (ch >= bytes1(0x30) && ch <= bytes1(0x39)) || ch == bytes1(0x2b)
            || ch == bytes1(0x2d) || ch == bytes1(0x2e);
    }

    function _isHexChar(bytes1 ch) internal pure returns (bool) {
        return (ch >= bytes1(0x30) && ch <= bytes1(0x39)) || (ch >= bytes1(0x41) && ch <= bytes1(0x46))
            || (ch >= bytes1(0x61) && ch <= bytes1(0x66));
    }

    function _validateFeedback(bytes calldata feedback) internal pure {
        require(feedback.length > 0 && feedback.length <= MAX_FEEDBACK_BYTES, "feedback");
    }
}
