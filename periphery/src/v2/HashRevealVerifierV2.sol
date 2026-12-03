// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "./AdapterBaseV2.sol";

/// @title HashRevealVerifierV2 (rule check)
/// @notice The poster commits `keccak256(abi.encode(answer))` (answer: bytes) and a reveal window at post time
///         (verifierInit = abi.encode(bytes32 commitment, uint32 revealWindow)). The bounty's worker calls
///         `reveal(id, answer)` after submitting; a matching answer accepts. If no matching answer is revealed
///         within `revealWindow` of the STORED submission time, ANYONE may call `rejectUnrevealed`.
///         v2 has no REFUND mode (C1): every reject burns R + D, so a poster who commits to junk only destroys its
///         own reward — the v1 "opening required in REFUND" rule (r3 F-1c) is no longer needed.
///         WARNING: the answer becomes public on reveal. It must carry >= 64 bits of unguessable entropy; a
///         low-entropy answer can be brute-forced from the commitment (r3 I-2). Only `bounty.worker` may reveal,
///         so front-running a reveal is harmless. Rule checks never request revisions.
contract HashRevealVerifierV2 is AdapterBaseV2 {
    bytes32 public constant NOTE_REVEALED = keccak256("MADB.HashReveal.revealed");
    bytes32 public constant NOTE_UNREVEALED = keccak256("MADB.HashReveal.unrevealed");

    mapping(uint256 => bytes32) public commitment;
    mapping(uint256 => uint32) public revealWindow;

    event Configured(uint256 indexed id, bytes32 commitment, uint32 revealWindow);
    event Revealed(uint256 indexed id, address indexed worker, bytes answer);
    event RejectedUnrevealed(uint256 indexed id, address indexed caller);

    error NotWorker();
    error WrongAnswer();

    constructor(MADBountyCoreV2 core_) AdapterBaseV2(core_) {}

    function isConfigured(uint256 id) public view override returns (bool) {
        return commitment[id] != bytes32(0);
    }

    function _configure(uint256 id, MADBountyCoreV2.Bounty memory b, bytes calldata data) internal override {
        (bytes32 c, uint32 w) = abi.decode(data, (bytes32, uint32));
        if (c == bytes32(0)) revert BadConfig();
        _checkWindow(b, w);
        commitment[id] = c;
        revealWindow[id] = w;
        emit Configured(id, c, w);
    }

    function commit(bytes calldata answer) external pure returns (bytes32) {
        return keccak256(abi.encode(answer));
    }

    /// @notice Earliest time `rejectUnrevealed` may run for the current submission (0 if not Submitted).
    function rejectableFrom(uint256 id) external view returns (uint256) {
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        if (b.state != MADBountyCoreV2.State.Submitted) return 0;
        return uint256(b.submittedAt) + revealWindow[id];
    }

    function reveal(uint256 id, bytes calldata answer) external {
        bytes32 c = commitment[id];
        if (c == bytes32(0)) revert NotConfigured();
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        _requireSubmitted(b);
        if (msg.sender != b.worker) revert NotWorker();
        if (keccak256(abi.encode(answer)) != c) revert WrongAnswer();
        emit Revealed(id, msg.sender, answer);
        core.settle(id, true, NOTE_REVEALED);
    }

    /// @notice Anyone: no correct reveal within revealWindow of the stored submission time → reject.
    function rejectUnrevealed(uint256 id) external {
        bytes32 c = commitment[id];
        if (c == bytes32(0)) revert NotConfigured();
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        _requireSubmitted(b);
        if (block.timestamp < uint256(b.submittedAt) + revealWindow[id]) revert TooEarly();
        emit RejectedUnrevealed(id, msg.sender);
        core.settle(id, false, NOTE_UNREVEALED);
    }
}
