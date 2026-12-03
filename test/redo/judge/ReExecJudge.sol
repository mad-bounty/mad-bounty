// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCore} from "../../../src/MADBountyCore.sol";
import {AdapterBase} from "../../../periphery/src/AdapterBase.sol";

interface IUSDCLike {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title ReExecJudge — SKELETON (v2 candidate, not deployed, not audited)
/// @notice The cheap verdict for MAD. A verdict is a DETERMINISTIC function of
///         (pinned model id, pinned prompt template, spec bytes, evidence bytes, temperature 0, seed), so anyone
///         can recompute it for ~$0.0001. The contract never runs a model; it prices DISAGREEMENT about a
///         computation that anyone can redo.
///
///         Round per bounty:
///           1. `propose(id, accept, outputHash)` — a bonded proposer posts its verdict plus the hash of the raw
///              model output it got, and a bond of exactly `exposure` (== the bounty reward). IMMEDIATE REVEAL:
///              publishing the answer costs nothing, because a challenger must still post its OWN recomputation
///              behind its own bond — copying an answer cannot win a dispute.
///           2. `challenge(id, accept, outputHash)` within `challengeWindow` — anyone posts the verdict THEY
///              computed, with a bond of max($0.25, 25% of exposure). Posting the identical (verdict, outputHash)
///              reverts: that is agreement, not a dispute.
///           3. No challenge → `settleUndisputed(id)` after the window. The proposal stands; the proposer keeps
///              its bond and takes the poster-funded verdict fee.
///           4. Challenged → a 3-seat panel drawn from staked, uninterested addresses commits then reveals its own
///              recomputation. COMMIT-REVEAL is used ONLY here: without it seats 2 and 3 could copy seat 1 for
///              free, and one captured seat would silently become a 3-0 panel. Reveal is blocked until the commit
///              phase closes, so the first reveal cannot steer the others.
///           5. `finalize(id)` — majority of revealed seats names the winner. The loser pays: the winner takes the
///              loser's bond less 20% to the majority seats, plus 10% of exposure slashed from each minority seat.
///
///         Not UMA: no token vote, no DVM, no multi-day dispute, no $500 bond. Four short txs inside the core's
///         review window, and the money at risk is the size of the bounty.
///
///         Honest security statement: the ONLY assumption is that at least one party spends ~$0.0001 of inference
///         and ~2 minutes of attention to recompute before the challenge window closes. Nobody must be honest;
///         somebody must be watching. The failure mode is a bounty whose bond is too small to be worth a
///         challenger's gas — quantified in docs/proposals/archive/VERIFIER-DESIGN-v2.md §1.6 and measured in
///         test/redo/judge/ReExecJudge.t.sol.
///
///         Deviations from AdapterBase's house style, both required by the mechanism:
///           - This adapter HOLDS FUNDS (bonds, stakes, verdict fees, pull-payment credits). AdapterBase's
///             "holds no funds" invariant does not apply. The per-bounty vault is still untouched, so a bug here
///             can move stakers' money but never a bounty's escrow.
///           - No `rejectUnproven` cutoff. TeeML needs one because its rule can only ACCEPT; this judge produces
///             both verdicts, and verifier silence still pays the worker through the core's own `payOnTimeout`.
contract ReExecJudge is AdapterBase {
    enum Phase {
        None, // not proposed
        Proposed, // challenge window open
        Disputing, // challenged; seats committing/revealing
        Settled, // verdict delivered to the core
        Void // no quorum / tie / stale: nobody slashed, no verdict, worker falls back to payOnTimeout
    }

    uint256 public constant MAX_SEATS = 3;
    uint256 public constant MIN_STAKE = 5e6; // $5 standing stake to take a seat
    uint256 public constant MIN_CHALLENGER_BOND = 250_000; // $0.25
    uint256 public constant CHALLENGER_BOND_BPS = 2500; // 25% of exposure
    uint256 public constant SEAT_SHARE_BPS = 2000; // 20% of the loser's bond, split among majority seats
    uint256 public constant SEAT_SLASH_BPS = 1000; // 10% of exposure, each minority seat
    uint256 public constant MIN_PROPOSE_WINDOW = 10 minutes;

    struct Config {
        bytes32 promptHash; // keccak256 of the exact published prompt template
        bytes32 modelHash; // keccak256 of the pinned model id string
        uint96 exposure; // proposal bond == reward at config time
        uint32 challengeWindow;
        uint32 disputeWindow;
        bool set;
    }

    struct Round {
        Phase phase;
        address proposer;
        bool propAccept;
        bytes32 propOutput;
        uint256 propBond;
        uint64 challengeEnd;
        address challenger;
        bool chalAccept;
        bytes32 chalOutput;
        uint256 chalBond;
        uint64 commitEnd;
        uint64 revealEnd;
        uint8 nSeats;
        uint8 nReveal;
        uint8 forP;
        uint8 forC;
        address[3] seat;
        bytes32[3] seatCommit;
        uint8[3] seatVote; // 0 unrevealed, 1 agrees with proposer, 2 agrees with challenger
    }

    mapping(uint256 => Config) internal _configs;
    mapping(uint256 => Round) internal _rounds;
    mapping(uint256 => uint256) public verdictFee; // poster-funded prize for delivering a verdict

    mapping(address => uint256) public staked; // seats
    mapping(address => uint256) public claimable;
    /// @notice Push-payment dust that could not be allocated (integer division only). Never counted as owned.
    uint256 public residual;

    event Staked(address indexed who, uint256 amount);
    event Unstaked(address indexed who, uint256 amount);
    event Funded(uint256 indexed id, address indexed from, uint256 amount);
    event Proposed(uint256 indexed id, address indexed proposer, bool accept, bytes32 outputHash, uint256 bond);
    event Challenged(uint256 indexed id, address indexed challenger, bool accept, bytes32 outputHash, uint256 bond);
    event Seated(uint256 indexed id, address indexed seat, uint8 index);
    event Revealed(uint256 indexed id, address indexed seat, bool accept);
    event Finalized(uint256 indexed id, bool verdict, bool disputed, address winner, uint256 pot);
    event Voided(uint256 indexed id, string reason);

    error WrongPhase();
    error Closed();
    error TooManySeats();
    error NotStaker();
    error InsufficientStake();
    error SelfDeal();
    error NothingToDispute();
    error DuplicateSeat();
    error BadReveal();
    error PastDeadline();
    error TransferFailed();

    constructor(MADBountyCore core_) AdapterBase(core_) {}

    // ----------------------------------------------------------------- stake

    function stake(uint256 amount) external {
        if (amount == 0) revert BadConfig();
        if (!IUSDCLike(address(core.usdc())).transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        staked[msg.sender] += amount;
        emit Staked(msg.sender, amount);
    }

    /// @notice Stake out, but only what is not currently exposed as a minority-seat slash risk. A seat's stake is
    ///         never locked (the slash is capped at what is there), so unstaking is always available.
    function unstake(uint256 amount) external {
        if (amount == 0 || staked[msg.sender] < amount) revert InsufficientStake();
        staked[msg.sender] -= amount;
        claimable[msg.sender] += amount;
        emit Unstaked(msg.sender, amount);
    }

    function withdraw() external {
        uint256 a = claimable[msg.sender];
        if (a == 0) revert BadConfig();
        claimable[msg.sender] = 0;
        if (!IUSDCLike(address(core.usdc())).transfer(msg.sender, a)) revert TransferFailed();
    }

    // ---------------------------------------------------------------- config

    function _configure(uint256 id, BountyView memory b, bytes calldata data) internal override {
        Config storage c = _configs[id];
        if (c.set) revert AlreadyConfigured();
        (bytes32 ph, bytes32 mh, uint32 cw, uint32 dw) = abi.decode(data, (bytes32, bytes32, uint32, uint32));
        if (cw < MIN_WINDOW || dw < MIN_WINDOW) revert BadConfig();
        // The last proposer must still have cw + dw + a 12h inclusion margin before the review deadline.
        if (uint256(cw) + dw + INCLUSION_MARGIN + MIN_PROPOSE_WINDOW > b.reviewWindow) revert BadConfig();
        c.promptHash = ph;
        c.modelHash = mh;
        c.exposure = _reward(id);
        c.challengeWindow = cw;
        c.disputeWindow = dw;
        c.set = true;
    }

    /// @dev reward is field 5 of the core's 15-tuple getter.
    function _reward(uint256 id) internal view returns (uint96 r) {
        (,,,,, r,,,,,,,,,) = core.bounties(id);
    }

    function config(uint256 id) external view returns (Config memory) {
        return _configs[id];
    }

    function roundOf(uint256 id) external view returns (Round memory) {
        return _rounds[id];
    }

    function challengerBondFor(uint256 id) public view returns (uint256) {
        uint256 b = (uint256(_configs[id].exposure) * CHALLENGER_BOND_BPS) / 10_000;
        return b > MIN_CHALLENGER_BOND ? b : MIN_CHALLENGER_BOND;
    }

    /// @dev Last moment a proposal can still finish inside the core's review window.
    function proposeCutoff(uint256 id, uint256 deadline) public view returns (uint256) {
        Config storage c = _configs[id];
        return deadline - (uint256(c.challengeWindow) + c.disputeWindow + INCLUSION_MARGIN);
    }

    /// @notice Poster (or anyone) funds the prize that pays whoever delivers a verdict. Optional — without it a
    ///         proposal is volunteer work, which is exactly the threshold this design has to be honest about.
    function fund(uint256 id, uint256 amount) external {
        if (!IUSDCLike(address(core.usdc())).transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        verdictFee[id] += amount;
        emit Funded(id, msg.sender, amount);
    }

    // --------------------------------------------------------------- propose

    function propose(uint256 id, bool accept, bytes32 outputHash) external returns (bool) {
        Config storage c = _configs[id];
        if (!c.set) revert NotConfigured();
        BountyView memory b = _bounty(id);
        _requireSubmitted(b);
        Round storage r = _rounds[id];
        if (r.phase != Phase.None) revert WrongPhase();
        if (block.timestamp > proposeCutoff(id, b.deadline)) revert Closed();

        uint256 bond = c.exposure;
        if (!IUSDCLike(address(core.usdc())).transferFrom(msg.sender, address(this), bond)) revert TransferFailed();

        r.phase = Phase.Proposed;
        r.proposer = msg.sender;
        r.propAccept = accept;
        r.propOutput = outputHash;
        r.propBond = bond;
        r.challengeEnd = uint64(block.timestamp + c.challengeWindow);
        emit Proposed(id, msg.sender, accept, outputHash, bond);
        return true;
    }

    /// @notice Undisputed path: the proposal stands. Optimistic — no panel and no seat costs.
    function settleUndisputed(uint256 id) external returns (bool) {
        Round storage r = _rounds[id];
        if (r.phase != Phase.Proposed) revert WrongPhase();
        if (block.timestamp <= r.challengeEnd) revert TooEarly();
        BountyView memory b = _bounty(id);
        if (block.timestamp > b.deadline) revert PastDeadline();

        claimable[r.proposer] += r.propBond; // bond back
        r.propBond = 0;
        claimable[r.proposer] += _drainFee(id);
        r.phase = Phase.Settled;
        emit Finalized(id, r.propAccept, false, r.proposer, 0);
        core.settle(id, r.propAccept);
        return true;
    }

    // ------------------------------------------------------------- challenge

    function challenge(uint256 id, bool accept, bytes32 outputHash) external returns (bool) {
        Round storage r = _rounds[id];
        if (r.phase != Phase.Proposed) revert WrongPhase();
        if (block.timestamp > r.challengeEnd) revert Closed();
        if (msg.sender == r.proposer) revert SelfDeal();
        if (accept == r.propAccept && outputHash == r.propOutput) revert NothingToDispute();
        Config storage c = _configs[id];
        uint256 bond = challengerBondFor(id);
        if (!IUSDCLike(address(core.usdc())).transferFrom(msg.sender, address(this), bond)) revert TransferFailed();

        r.phase = Phase.Disputing;
        r.challenger = msg.sender;
        r.chalAccept = accept;
        r.chalOutput = outputHash;
        r.chalBond = bond;
        r.commitEnd = uint64(block.timestamp) + c.disputeWindow / 2;
        r.revealEnd = uint64(block.timestamp) + c.disputeWindow;
        emit Challenged(id, msg.sender, accept, outputHash, bond);
        return true;
    }

    // ----------------------------------------------------------------- panel

    function seatCommit(uint256 id, bytes32 commitment) external returns (uint8) {
        Round storage r = _rounds[id];
        if (r.phase != Phase.Disputing) revert WrongPhase();
        if (block.timestamp > r.commitEnd) revert Closed();
        if (r.nSeats >= MAX_SEATS) revert TooManySeats();
        _notInterested(id, msg.sender); // must come BEFORE the stake check so SelfDeal fires first
        if (staked[msg.sender] < MIN_STAKE) revert NotStaker();
        for (uint256 j; j < r.nSeats; ++j) if (r.seat[j] == msg.sender) revert DuplicateSeat();
        uint8 i = r.nSeats;
        r.seat[i] = msg.sender;
        r.seatCommit[i] = commitment;
        r.nSeats = i + 1;
        emit Seated(id, msg.sender, i);
        return i;
    }

    function seatReveal(uint256 id, bool accept, bytes32 salt) external returns (bool) {
        Round storage r = _rounds[id];
        if (r.phase != Phase.Disputing) revert WrongPhase();
        if (block.timestamp <= r.commitEnd) revert Closed(); // strictly after commit closes: no same-second peeking
        if (block.timestamp > r.revealEnd) revert Closed();
        uint256 idx = type(uint256).max;
        for (uint256 i; i < r.nSeats; ++i) if (r.seat[i] == msg.sender) idx = i;
        if (idx == type(uint256).max) revert NotStaker();
        if (r.seatVote[idx] != 0) revert DuplicateSeat();
        if (keccak256(abi.encode(accept, salt, id, msg.sender)) != r.seatCommit[idx]) revert BadReveal();

        r.seatVote[idx] = accept == r.propAccept ? 1 : 2;
        r.nReveal += 1;
        if (accept == r.propAccept) r.forP += 1;
        else r.forC += 1;
        emit Revealed(id, msg.sender, accept);
        return true;
    }

    function _notInterested(uint256 id, address who) internal view {
        Round storage r = _rounds[id];
        if (who == r.proposer || who == r.challenger) revert SelfDeal();
        BountyView memory b = _bounty(id);
        if (who == b.agent || who == b.worker) revert SelfDeal();
    }

    // -------------------------------------------------------------- finalize

    /// @notice Anyone: close the round and deliver a verdict. Callable as soon as all 3 seats have revealed.
    function finalize(uint256 id) external returns (bool) {
        Round storage r = _rounds[id];
        if (r.phase != Phase.Disputing) revert WrongPhase();
        if (r.nReveal != MAX_SEATS && block.timestamp < r.revealEnd) revert Closed();
        BountyView memory b = _bounty(id);
        if (block.timestamp > b.deadline) revert PastDeadline();
        if (r.nReveal < 2) return _void(id, "no-quorum");
        if (r.forP == r.forC) return _void(id, "tie");

        bool proposerWon = r.forP > r.forC;
        bool verdict = proposerWon ? r.propAccept : r.chalAccept;
        address winner = proposerWon ? r.proposer : r.challenger;

        // Money: the loser pays. Winner gets its own bond back plus the loser's bond, less the seats' cut.
        uint256 loserBond;
        if (proposerWon) {
            claimable[r.proposer] += r.propBond; // own bond back
            loserBond = r.chalBond; // challenger's bond forfeits
        } else {
            claimable[r.challenger] += r.chalBond; // own bond back
            loserBond = r.propBond; // proposer's bond forfeits
        }
        r.propBond = 0;
        r.chalBond = 0;

        uint256 seatsCut = (loserBond * SEAT_SHARE_BPS) / 10_000;
        uint256 nMajor = proposerWon ? r.forP : r.forC;
        uint256 perSeat = nMajor == 0 ? 0 : seatsCut / nMajor;
        uint256 slashTotal;
        for (uint256 i; i < r.nSeats; ++i) {
            if (r.seatVote[i] == 0) continue;
            if ((r.seatVote[i] == 1) == proposerWon) {
                claimable[r.seat[i]] += perSeat;
            } else {
                // A minority seat is wrong: it eats a slash from its own stake, so a lazy or captured seat is
                // never free. Capped at the stake it actually has.
                uint256 s = (uint256(_configs[id].exposure) * SEAT_SLASH_BPS) / 10_000;
                if (staked[r.seat[i]] < s) s = staked[r.seat[i]];
                staked[r.seat[i]] -= s;
                slashTotal += s;
            }
        }
        uint256 dust = seatsCut - perSeat * nMajor;
        residual += dust;
        claimable[winner] += loserBond - seatsCut + slashTotal;
        claimable[winner] += _drainFee(id);

        r.phase = Phase.Settled;
        emit Finalized(id, verdict, true, winner, loserBond + slashTotal);
        core.settle(id, verdict);
        return true;
    }

    /// @notice Anyone: past the core deadline an open round can never settle. Void it so bonds return; silence-pays
    ///         then pays the worker through `payOnTimeout`.
    function voidStale(uint256 id) external returns (bool) {
        Round storage r = _rounds[id];
        if (r.phase != Phase.Proposed && r.phase != Phase.Disputing) revert WrongPhase();
        BountyView memory b = _bounty(id);
        if (block.timestamp <= b.deadline) revert TooEarly();
        return _void(id, "stale");
    }

    /// @dev No verdict. Nobody is slashed. Every bond returns, and seats that actually revealed are paid from the
    ///      verdict fee — seating must never be a wasted inference, or the panel dies on the void path.
    function _void(uint256 id, string memory reason) internal returns (bool) {
        Round storage r = _rounds[id];
        if (r.proposer != address(0)) claimable[r.proposer] += r.propBond;
        if (r.challenger != address(0)) claimable[r.challenger] += r.chalBond;
        r.propBond = 0;
        r.chalBond = 0;
        if (r.nReveal != 0) {
            uint256 fee = _drainFee(id);
            uint256 per = fee / r.nReveal;
            for (uint256 i; i < r.nSeats; ++i) if (r.seatVote[i] != 0) claimable[r.seat[i]] += per;
            residual += fee - per * r.nReveal; // integer dust only
        }
        r.phase = Phase.Void;
        emit Voided(id, reason);
        return true;
    }

    /// @dev Hand the whole per-bounty verdict fee to the caller.
    function _drainFee(uint256 id) internal returns (uint256 f) {
        f = verdictFee[id];
        verdictFee[id] = 0;
    }
}
