// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "./v2/MADBountyCoreV2.sol";

/// @title MADFactChecker
/// @notice Read-only helper for OnchainCheckVerifierV2.
///         OnchainCheckV2 cannot target the core itself, so this contract
///         re-exposes the facts OnchainCheck bounties need to verify.
///         No owner, no admin, no setters, no upgrade path.
///         All functions are view and monotonically increasing in the
///         direction checks read them.
contract MADFactChecker {
    MADBountyCoreV2 public immutable core;

    constructor(MADBountyCoreV2 _core) {
        core = _core;
    }

    // ── per-bounty facts ──────────────────────────────────────────────────

    /// Current state of a bounty.
    function stateOf(uint256 id) external view returns (MADBountyCoreV2.State) {
        return core.stateOf(id);
    }

    /// True if the bounty is in Paid state.
    function isPaid(uint256 id) external view returns (bool) {
        return core.stateOf(id) == MADBountyCoreV2.State.Paid;
    }

    /// True if the bounty is in Open state.
    function isOpen(uint256 id) external view returns (bool) {
        return core.stateOf(id) == MADBountyCoreV2.State.Open;
    }

    /// True if `who` is the funder of bounty `id`.
    function isFunder(address who, uint256 id) external view returns (bool) {
        return core.getBounty(id).funder == who;
    }

    /// True if `who` is the worker on bounty `id` and it reached Paid.
    function wasWorkerPaid(address who, uint256 id) external view returns (bool) {
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        return b.worker == who && b.state == MADBountyCoreV2.State.Paid;
    }

    /// Worker address for bounty `id` (zero if unclaimed).
    function workerOf(uint256 id) external view returns (address) {
        return core.getBounty(id).worker;
    }

    /// Funder address for bounty `id`.
    function funderOf(uint256 id) external view returns (address) {
        return core.getBounty(id).funder;
    }

    /// Reward in USDC base units for bounty `id`.
    function rewardOf(uint256 id) external view returns (uint96) {
        return core.getBounty(id).reward;
    }

    // ── protocol facts ────────────────────────────────────────────────────

    /// Total bounties ever posted.
    function totalPosted() external view returns (uint256) {
        return core.nextId();
    }

    /// Simple liveness ping — returns nextId so the caller can verify
    /// this checker is live and pointing at a real core.
    function ping() external view returns (uint256) {
        return core.nextId();
    }
}
