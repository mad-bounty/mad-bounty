// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";

/// @title MADReceiptsV2 — spec: docs/V2-SPEC.md §12.6
/// @notice Permissionless on-chain record of v2 bounty outcomes, read straight from core STORAGE
///         (`getBounty`, `abandonCount`/`abandonedBy`) — never from events, never from caller input.
///
///         Per address, split by asset (USDC | MAD):
///           poster   (keyed on the FUNDER, §12.2): posted, paid, burned, expiredBurned, cancelled, reversed,
///                    timeouts, distinctWorkers, selfDeals, volumePaid, feePaid
///           worker:  paid, burned, abandoned, reversed, timeouts, distinctPosters, selfDeals, earned,
///                    depositBurned, feePaid
///           verifier: judged, accepted, rejected, reversed, silent
///         plus `usdcFeePaid(addr)` (fees on Paid USDC bounties this address funded) — the only figure the
///         reference scorer weights by. MAD-asset history is recorded but must never be weighted (§12.6).
///
///         Recording rules
///         - `record(id)` seals one TERMINAL bounty (Paid / Burned / Cancelled) exactly once. `Rejected` is not
///           terminal (the verifier may still `reverse`), so it reverts NotTerminal.
///         - Abandonments live in core storage as an append-only list per bounty. They happen while a bounty
///           is live (it reopens after each one), so they are recorded through a per-bounty CURSOR:
///           `recordAbandons(id)` (any state, anyone) books entries [cursor, abandonCount) and advances the
///           cursor; `record(id)` books whatever is still unbooked. Every entry is counted exactly once
///           whichever order the calls come in, and nothing is ever counted from an un-recorded bounty that
///           is later reversed or reopened, because abandonment is final the moment it is in storage
///           (D has burned; no core path removes an entry).
///         - There is no terminal "abandon" outcome in v2: an abandoned bounty reopens, and every live bounty
///           reaches a terminal state permissionlessly (payOnTimeout / finalizeReject / refundExpired after
///           openUntil ≤ 180d). So no separate abandon-terminal action is needed; `recordAbandons` only exists
///           so a worker's walk-aways show up without waiting for the bounty to end.
///         - `recordMany` never reverts on bad ids: terminal + unrecorded → record, otherwise flush abandons.
///
///         No owner, no admin, no upgrade. Holds no funds. Facts only; scores are computed off-chain.
contract MADReceiptsV2 {
    MADBountyCoreV2 public immutable core;

    uint8 internal constant N_ASSETS = 2;

    struct PosterStats {
        uint64 posted;          // terminal bounties this address funded
        uint64 paid;            // ... ended Paid (any resolvedBy)
        uint64 burned;          // ... ended Burned by a reject that stood (worker loses D, R burns)
        uint64 expiredBurned;   // ... ended Burned by refundExpired after work had been submitted (no verdict)
        uint64 cancelled;       // ... cancelled, or expired with no work ever submitted (R returned)
        uint64 reversed;        // ... Paid via reverse (a reject the verifier undid)
        uint64 timeouts;        // ... Paid because the verifier stayed silent
        uint64 distinctWorkers; // distinct non-self workers paid
        uint64 selfDeals;       // Paid where worker == funder or worker == poster (excluded from distinct)
        uint128 volumePaid;     // reward sum over Paid bounties (asset units)
        uint128 feePaid;        // feePaid sum over Paid bounties (asset units)
    }

    struct WorkerStats {
        uint64 paid;            // bounties completed and paid
        uint64 burned;          // reject stood: R + D burned
        uint64 abandoned;       // missed a work window (first round or a revision): D burned, bounty reopened
        uint64 reversed;        // paid after the verifier reversed its reject
        uint64 timeouts;        // paid by verifier silence
        uint64 distinctPosters; // distinct non-self funders that paid this worker
        uint64 selfDeals;
        uint128 earned;         // reward - fee received over Paid bounties (asset units, excludes own D back)
        uint128 depositBurned;  // D lost to rejects that stood + abandonments
        uint128 feePaid;        // fee taken from rewards this worker was paid
    }

    struct VerifierStats {
        uint64 judged;          // explicit verdicts that decided the outcome: accepted + rejected + reversed
        uint64 accepted;        // Paid by an accept verdict
        uint64 rejected;        // Burned by a reject that stood
        uint64 reversed;        // reject later reversed to Paid
        uint64 silent;          // Paid by timeout (no verdict before the review deadline)
    }

    mapping(address => mapping(MADBountyCoreV2.Asset => PosterStats)) internal _poster;
    mapping(address => mapping(MADBountyCoreV2.Asset => WorkerStats)) internal _worker;
    mapping(address => mapping(MADBountyCoreV2.Asset => VerifierStats)) internal _verifier;
    /// @notice terminal bounties where this address was the poster (msg.sender) but NOT the funder (display only)
    mapping(address => mapping(MADBountyCoreV2.Asset => uint64)) public postedForOthers;
    mapping(address => uint64) public firstAt;
    mapping(address => uint64) public lastAt;

    mapping(uint256 => bool) public recorded;
    mapping(uint256 => uint64) public recordedAt;
    /// @notice number of core abandonedBy entries already booked for this bounty
    mapping(uint256 => uint256) public abandonsRecorded;
    /// @notice max abandonments booked per bounty by record / recordAbandons(id) / recordMany.
    ///         IMD-6 (12-04): ~100 x ~97k gas (cold workers) stays well under the 16,777,216 per-tx cap (EIP-7825).
    uint256 public constant MAX_FLUSH = 100;
    mapping(MADBountyCoreV2.Asset => mapping(address => mapping(address => bool))) internal _paired; // funder->worker

    event Recorded(uint256 indexed id, MADBountyCoreV2.State state, MADBountyCoreV2.ResolvedBy resolvedBy,
        MADBountyCoreV2.Asset asset, address indexed funder, address indexed worker, address verifier);
    event AbandonRecorded(uint256 indexed id, uint256 index, address indexed worker, uint256 depositBurned);

    error BadCore();
    error NotTerminal();
    error AlreadyRecorded();

    constructor(MADBountyCoreV2 core_) {
        if (address(core_) == address(0)) revert BadCore();
        core = core_;
    }

    // ------------------------------------------------------------------ views

    function posterStats(address a, MADBountyCoreV2.Asset asset) external view returns (PosterStats memory) {
        return _poster[a][asset];
    }

    function workerStats(address a, MADBountyCoreV2.Asset asset) external view returns (WorkerStats memory) {
        return _worker[a][asset];
    }

    function verifierStats(address a, MADBountyCoreV2.Asset asset) external view returns (VerifierStats memory) {
        return _verifier[a][asset];
    }

    /// @notice USDC fees on Paid bounties this address funded — the scorer's only weight (§12.6).
    function usdcFeePaid(address a) external view returns (uint256) {
        return _poster[a][MADBountyCoreV2.Asset.USDC].feePaid;
    }

    /// @notice abandonments in core storage not yet booked here
    function pendingAbandons(uint256 id) external view returns (uint256) {
        return core.abandonCount(id) - abandonsRecorded[id];
    }

    function isTerminal(uint256 id) public view returns (bool) {
        return _terminal(core.stateOf(id));
    }

    // ------------------------------------------------------------------ writes (permissionless)

    /// @notice Seal one terminal bounty. Reverts on double record or non-terminal. Books at most MAX_FLUSH
    ///         pending abandonments; any remainder stays pending for recordAbandons (IMD-6 (12-04)).
    function record(uint256 id) external {
        _record(id);
    }

    /// @notice Book up to MAX_FLUSH not-yet-booked abandonments for `id`, in any state. Idempotent; no-op when
    ///         none. Call again (or use the bounded overload) while pendingAbandons(id) > 0.
    /// @dev IMD-6 (12-04): bounded so a griefed backlog can never push this past the per-tx gas cap.
    function recordAbandons(uint256 id) external {
        _flushAbandons(id, MAX_FLUSH);
    }

    /// @notice Book at most `max` not-yet-booked abandonments for `id`, in order, in any state. The cursor
    ///         abandonsRecorded[id] advances by exactly the number booked; once drained, stats equal one
    ///         unbounded flush.
    /// @dev IMD-6 (12-04).
    function recordAbandons(uint256 id, uint256 max) external {
        _flushAbandons(id, max);
    }

    /// @notice Bulk: terminal+unrecorded ids are recorded, every other id has up to MAX_FLUSH pending abandons
    ///         booked (recorded ids included, so a leftover backlog keeps draining).
    ///         Never reverts on bad / unknown / already-recorded ids.
    /// @dev IMD-6 (12-04): per-id work is bounded by MAX_FLUSH entries.
    function recordMany(uint256[] calldata ids) external {
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            if (!recorded[id] && _terminal(core.stateOf(id))) _record(id);
            else _flushAbandons(id, MAX_FLUSH);
        }
    }

    // ------------------------------------------------------------------ internal

    function _record(uint256 id) internal {
        if (recorded[id]) revert AlreadyRecorded();
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (!_terminal(b.state)) revert NotTerminal();
        recorded[id] = true;
        recordedAt[id] = uint64(block.timestamp);

        _flush(id, b.asset, b.deposit, MAX_FLUSH);   // IMD-6 (12-04): bounded; backlog need not be empty

        MADBountyCoreV2.Asset asset = b.asset;
        address funder = b.funder;
        PosterStats storage p = _poster[funder][asset];
        p.posted++;
        _touch(funder);
        if (b.agent != funder) {
            postedForOthers[b.agent][asset]++;
            _touch(b.agent);
        }

        if (b.state == MADBountyCoreV2.State.Paid) {
            _recordPaid(b, p);
        } else if (b.state == MADBountyCoreV2.State.Burned) {
            if (b.resolvedBy == MADBountyCoreV2.ResolvedBy.Verdict) {
                // finalizeReject: the reject stood. Worker field is the rejected worker.
                p.burned++;
                WorkerStats storage w = _worker[b.worker][asset];
                w.burned++;
                w.depositBurned += b.deposit;
                _touch(b.worker);
                VerifierStats storage v = _verifier[b.verifier][asset];
                v.judged++;
                v.rejected++;
                _touch(b.verifier);
            } else {
                // refundExpired after work was submitted: no verdict, no current worker (abandons booked via the cursor)
                p.expiredBurned++;
            }
        } else {
            // Cancelled: cancel() or refundExpired() with no work ever submitted. Funder only.
            p.cancelled++;
        }
        emit Recorded(id, b.state, b.resolvedBy, asset, funder, b.worker, b.verifier);
    }

    function _recordPaid(MADBountyCoreV2.Bounty memory b, PosterStats storage p) internal {
        MADBountyCoreV2.Asset asset = b.asset;
        address worker = b.worker;
        uint128 fee = b.feePaid;
        p.paid++;
        p.volumePaid += b.reward;
        p.feePaid += fee;

        WorkerStats storage w = _worker[worker][asset];
        w.paid++;
        w.earned += uint128(b.reward) - fee;
        w.feePaid += fee;
        _touch(worker);

        if (worker == b.funder || worker == b.agent) {
            p.selfDeals++;
            w.selfDeals++;
        } else if (!_paired[asset][b.funder][worker]) {
            _paired[asset][b.funder][worker] = true;
            p.distinctWorkers++;
            w.distinctPosters++;
        }

        VerifierStats storage v = _verifier[b.verifier][asset];
        if (b.resolvedBy == MADBountyCoreV2.ResolvedBy.Timeout) {
            p.timeouts++;
            w.timeouts++;
            v.silent++;
        } else if (b.resolvedBy == MADBountyCoreV2.ResolvedBy.Reverse) {
            p.reversed++;
            w.reversed++;
            v.judged++;
            v.reversed++;
        } else {
            v.judged++;
            v.accepted++;
        }
        _touch(b.verifier);
    }

    /// @dev IMD-6 (12-04): checks the cursor before loading the bounty, so drained ids stay cheap in recordMany.
    function _flushAbandons(uint256 id, uint256 max) internal {
        if (max == 0 || abandonsRecorded[id] >= core.abandonCount(id)) return;
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        _flush(id, b.asset, b.deposit, max);
    }

    /// @dev IMD-6 (12-04): books entries [abandonsRecorded[id], min(abandonCount, cursor + max)) and advances
    ///      the cursor by exactly that many. Never skips an entry.
    function _flush(uint256 id, MADBountyCoreV2.Asset asset, uint96 deposit, uint256 max) internal {
        uint256 i = abandonsRecorded[id];
        uint256 n = core.abandonCount(id);
        if (i >= n) return;
        if (n - i > max) n = i + max;
        abandonsRecorded[id] = n;
        for (; i < n; ++i) {
            address w = core.abandonedBy(id, i);
            WorkerStats storage s = _worker[w][asset];
            s.abandoned++;
            s.depositBurned += deposit;    // deposit is fixed per bounty, so each entry burned exactly b.deposit
            _touch(w);
            emit AbandonRecorded(id, i, w, deposit);
        }
    }

    function _touch(address a) internal {
        if (firstAt[a] == 0) firstAt[a] = uint64(block.timestamp);
        lastAt[a] = uint64(block.timestamp);
    }

    function _terminal(MADBountyCoreV2.State s) internal pure returns (bool) {
        return s == MADBountyCoreV2.State.Paid || s == MADBountyCoreV2.State.Burned
            || s == MADBountyCoreV2.State.Cancelled;
    }
}
