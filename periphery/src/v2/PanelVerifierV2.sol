// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "./AdapterBaseV2.sol";

/// @title PanelVerifierV2 (m-of-n panel with optional backup ladder)
/// @notice V2-SPEC §3 option 3 (v1 MultiVerifier + FallbackVerifier merged). Per bounty, fixed at post time:
///         - a panel of 1..7 signers (EOA, EIP-7702 or ERC-1271), strictly ascending, and a threshold m (1 <= m <= n);
///         - optionally 1..2 BACKUP signers and a `stepTimeout`. Backup i (0-based) may decide ALONE once
///           `now >= submittedAt + (i+1) * stepTimeout` (submittedAt = the core's stored value for the current round).
///           Earlier deciders stay valid; the first verdict that lands wins.
///         verifierInit = abi.encode(address[] signers, uint8 m, address[] backups, uint32 stepTimeout)
///         (backups empty and stepTimeout 0 for a plain panel).
///
///         Signed intents, EIP-712 over THIS adapter's domain ("MADBountyPanel", "2"), each bound to the bounty's
///         current worker, evidenceHash and the core's stored revision round, plus a note hash that is forwarded to
///         the core (so a signature from round r can never settle round r+1, and a note can't be swapped):
///           Verdict(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bool accept,bytes32 noteHash)
///           Revise(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)
///           Reverse(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)
///         Verdict: m panel signatures, or one active backup signature. Revise / Reverse: m PANEL signatures only
///         (backups exist for liveness, not to steer the work or undo a panel reject).
///         All relays are permissionless; the core enforces state, deadlines, round caps and cooling.
///         If 2m <= n, an accept quorum and a reject quorum can both exist; the first to land wins. Use m > n/2 for
///         a strict majority. A fully silent panel + ladder lets the core's timeout pay the worker.
contract PanelVerifierV2 is AdapterBaseV2, EIP712 {
    bytes32 public constant VERDICT_TYPEHASH = keccak256(
        "Verdict(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bool accept,bytes32 noteHash)");
    bytes32 public constant REVISE_TYPEHASH =
        keccak256("Revise(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)");
    bytes32 public constant REVERSE_TYPEHASH =
        keccak256("Reverse(uint256 id,address worker,bytes32 evidenceHash,uint8 round,bytes32 noteHash)");
    uint256 public constant MAX_SIGNERS = 7;
    uint256 public constant MAX_BACKUPS = 2;

    struct Config {
        uint8 threshold;
        uint8 backupCount;
        uint32 stepTimeout;
        address[2] backups;
    }

    mapping(uint256 => Config) internal _configs;
    mapping(uint256 => address[]) internal _signers;
    mapping(uint256 => mapping(address => bool)) public isSigner;

    event Configured(uint256 indexed id, address[] signers, uint8 threshold, address[] backups, uint32 stepTimeout);
    event Resolved(uint256 indexed id, bool accept, bytes32 noteHash, address[] signers);
    event BackupResolved(uint256 indexed id, uint256 indexed backupIndex, address signer, bool accept, bytes32 noteHash);
    event RevisionRequested(uint256 indexed id, uint8 round, bytes32 noteHash, address[] signers);
    event Reversed(uint256 indexed id, bytes32 noteHash, address[] signers);

    error NotSorted();
    error UnknownSigner();
    error BadSig();
    error BelowThreshold();
    error BadIndex();
    error NotRejected();

    constructor(MADBountyCoreV2 core_) AdapterBaseV2(core_) EIP712("MADBountyPanel", "2") {}

    // ------------------------------------------------------------------ config

    function isConfigured(uint256 id) public view override returns (bool) {
        return _configs[id].threshold != 0;
    }

    function _configure(uint256 id, MADBountyCoreV2.Bounty memory b, bytes calldata data) internal override {
        (address[] memory signers, uint8 m, address[] memory backups, uint32 stepTimeout) =
            abi.decode(data, (address[], uint8, address[], uint32));
        uint256 n = signers.length;
        if (n == 0 || n > MAX_SIGNERS || m == 0 || m > n) revert BadConfig();
        address prev;
        for (uint256 i; i < n; ++i) {
            if (signers[i] <= prev) revert NotSorted(); // strictly ascending: no duplicates, no address(0)
            prev = signers[i];
            isSigner[id][signers[i]] = true;
        }
        _signers[id] = signers;

        Config storage c = _configs[id];
        uint256 k = backups.length;
        if (k > MAX_BACKUPS) revert BadConfig();
        if (k == 0) {
            if (stepTimeout != 0) revert BadConfig();
        } else {
            // every backup step >= MIN_WINDOW, and the LAST backup still has INCLUSION_MARGIN before the
            // unextended review deadline (its verdict must be able to land under Base forced inclusion)
            if (stepTimeout < MIN_WINDOW || uint256(stepTimeout) * k + INCLUSION_MARGIN > b.reviewWindow) {
                revert BadConfig();
            }
            for (uint256 i; i < k; ++i) {
                if (backups[i] == address(0)) revert BadConfig();
                for (uint256 j; j < i; ++j) if (backups[j] == backups[i]) revert BadConfig();
                c.backups[i] = backups[i];
            }
        }
        c.threshold = m;
        c.backupCount = uint8(k);
        c.stepTimeout = stepTimeout;
        emit Configured(id, signers, m, backups, stepTimeout);
    }

    function config(uint256 id)
        external
        view
        returns (address[] memory signers, uint8 m, address[] memory backups, uint32 stepTimeout)
    {
        Config storage c = _configs[id];
        signers = _signers[id];
        m = c.threshold;
        backups = new address[](c.backupCount);
        for (uint256 i; i < c.backupCount; ++i) backups[i] = c.backups[i];
        stepTimeout = c.stepTimeout;
    }

    function signersOf(uint256 id) external view returns (address[] memory) {
        return _signers[id];
    }

    function threshold(uint256 id) external view returns (uint8) {
        return _configs[id].threshold;
    }

    /// @notice Timestamp from which backup `i` may decide the current submission (0 if not Submitted).
    function backupActiveFrom(uint256 id, uint256 i) external view returns (uint256) {
        Config storage c = _configs[id];
        if (i >= c.backupCount) revert BadIndex();
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        if (b.state != MADBountyCoreV2.State.Submitted) return 0;
        return uint256(b.submittedAt) + (i + 1) * uint256(c.stepTimeout);
    }

    // ------------------------------------------------------------------ digests (pass the core's current values)

    function verdictDigest(uint256 id, address worker, bytes32 evidenceHash, uint8 round, bool accept, bytes32 noteHash)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(VERDICT_TYPEHASH, id, worker, evidenceHash, round, accept, noteHash)));
    }

    function reviseDigest(uint256 id, address worker, bytes32 evidenceHash, uint8 round, bytes32 noteHash)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(REVISE_TYPEHASH, id, worker, evidenceHash, round, noteHash)));
    }

    function reverseDigest(uint256 id, address worker, bytes32 evidenceHash, uint8 round, bytes32 noteHash)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(REVERSE_TYPEHASH, id, worker, evidenceHash, round, noteHash)));
    }

    /// @notice Convenience: the verdict digest for the bounty's CURRENT worker / evidence / round.
    function currentVerdictDigest(uint256 id, bool accept, bytes32 noteHash) external view returns (bytes32) {
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        return verdictDigest(id, b.worker, b.evidenceHash, b.round, accept, noteHash);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ------------------------------------------------------------------ relays (permissionless)

    /// @notice m panel signatures → accept or reject.
    function resolve(uint256 id, bool accept, bytes32 noteHash, address[] calldata signers, bytes[] calldata sigs)
        external
    {
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        _requireSubmitted(b);
        _checkQuorum(id, verdictDigest(id, b.worker, b.evidenceHash, b.round, accept, noteHash), signers, sigs);
        emit Resolved(id, accept, noteHash, signers);
        core.settle(id, accept, noteHash);
    }

    /// @notice One active backup signature → accept or reject.
    function resolveBackup(uint256 id, bool accept, bytes32 noteHash, uint256 backupIndex, bytes calldata sig) external {
        Config storage c = _configs[id];
        if (c.threshold == 0) revert NotConfigured();
        if (backupIndex >= c.backupCount) revert BadIndex();
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        _requireSubmitted(b);
        if (block.timestamp < uint256(b.submittedAt) + (backupIndex + 1) * uint256(c.stepTimeout)) revert TooEarly();
        address signer = c.backups[backupIndex];
        if (!_validSig(signer, verdictDigest(id, b.worker, b.evidenceHash, b.round, accept, noteHash), sig)) {
            revert BadSig();
        }
        emit BackupResolved(id, backupIndex, signer, accept, noteHash);
        core.settle(id, accept, noteHash);
    }

    /// @notice m panel signatures → revision request (core: Submitted, before review deadline, round < 3,
    ///         now + workWindow <= hardDeadline).
    function requestRevision(uint256 id, bytes32 noteHash, address[] calldata signers, bytes[] calldata sigs)
        external
    {
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        _requireSubmitted(b);
        _checkQuorum(id, reviseDigest(id, b.worker, b.evidenceHash, b.round, noteHash), signers, sigs);
        emit RevisionRequested(id, b.round, noteHash, signers);
        core.requestRevision(id, noteHash);
    }

    /// @notice m panel signatures → reverse a reject during the core's 24h cooling (core enforces Rejected+cooling).
    function reverse(uint256 id, bytes32 noteHash, address[] calldata signers, bytes[] calldata sigs) external {
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        if (b.state != MADBountyCoreV2.State.Rejected) revert NotRejected();
        _checkQuorum(id, reverseDigest(id, b.worker, b.evidenceHash, b.round, noteHash), signers, sigs);
        emit Reversed(id, noteHash, signers);
        core.reverse(id, noteHash);
    }

    function _checkQuorum(uint256 id, bytes32 digest, address[] calldata signers, bytes[] calldata sigs)
        internal
        view
    {
        uint8 m = _configs[id].threshold;
        if (m == 0) revert NotConfigured();
        uint256 n = signers.length;
        if (n != sigs.length || n > MAX_SIGNERS) revert BadConfig();
        if (n < m) revert BelowThreshold();
        address prev;
        for (uint256 i; i < n; ++i) {
            address s = signers[i];
            if (s <= prev) revert NotSorted();
            prev = s;
            if (!isSigner[id][s]) revert UnknownSigner();
            if (!_validSig(s, digest, sigs[i])) revert BadSig();
        }
    }
}
