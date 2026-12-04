// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {AdapterBaseV2} from "./AdapterBaseV2.sol";

/// @title OnchainCheckVerifierV2 (rule check)
/// @notice Accept when `keccak256(returndata of target.staticcall(data)) == expectedResultHash` while the bounty is
///         Submitted. If the check still fails `checkWindow` after the stored submission time, ANYONE may call
///         `rejectUnmet` (otherwise verifier silence would pay a zero-work worker). Rule checks never request
///         revisions: the rule passes or the permissionless reject fires (V2-SPEC §12.4).
///         verifierInit = abi.encode(address target, bytes data, bytes32 expectedResultHash, uint32 checkWindow).
///         Choose a check ONLY the requested work can make true and NOBODY else can make false afterwards (r3 F-3):
///         prefer monotonic checks (>=, "done"). v2 rejects always burn R + D, so a poster gains nothing by making
///         the check fail. The staticcall is capped at CHECK_GAS; a revert or out-of-gas counts as "not passed",
///         and `rejectUnmet` refuses to run without enough gas for the full cap (r3 F-2, 63/64 starvation).
///         IMD-1 (12-04): that gas floor is checked after the check data is loaded, right before the staticcall.
contract OnchainCheckVerifierV2 is AdapterBaseV2 {
    uint256 public constant CHECK_GAS = 1_000_000;
    uint256 public constant MAX_DATA = 4096;
    bytes32 public constant NOTE_PASSED = keccak256("MADB.OnchainCheck.passed");
    bytes32 public constant NOTE_UNMET = keccak256("MADB.OnchainCheck.unmet");

    struct Config {
        address target;
        uint32 checkWindow;
        bytes32 expectedResultHash;
        bytes data;
    }

    mapping(uint256 => Config) internal _configs;

    event Configured(uint256 indexed id, address indexed target, bytes data, bytes32 expectedResultHash, uint32 checkWindow);
    event Resolved(uint256 indexed id, address indexed caller);
    event RejectedUnmet(uint256 indexed id, address indexed caller);

    error CheckFailed();
    error CheckPasses();
    error LowGas();

    constructor(MADBountyCoreV2 core_) AdapterBaseV2(core_) {}

    function isConfigured(uint256 id) public view override returns (bool) {
        return _configs[id].target != address(0);
    }

    function _configure(uint256 id, MADBountyCoreV2.Bounty memory b, bytes calldata init) internal override {
        (address target, bytes memory data, bytes32 h, uint32 checkWindow) =
            abi.decode(init, (address, bytes, bytes32, uint32));
        if (target.code.length == 0 || data.length > MAX_DATA) revert BadConfig();
        // the check must read a third party, not the protocol itself
        if (target == address(core) || target == address(this)) revert BadConfig();
        _checkWindow(b, checkWindow);
        _configs[id] = Config(target, checkWindow, h, data);
        emit Configured(id, target, data, h, checkWindow);
    }

    function config(uint256 id)
        external
        view
        returns (address target, bytes memory data, bytes32 expectedResultHash, uint32 checkWindow)
    {
        Config storage c = _configs[id];
        return (c.target, c.data, c.expectedResultHash, c.checkWindow);
    }

    /// @notice Earliest time `rejectUnmet` may run for the current submission (0 if not Submitted).
    function rejectableFrom(uint256 id) external view returns (uint256) {
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        if (b.state != MADBountyCoreV2.State.Submitted) return 0;
        return uint256(b.submittedAt) + _configs[id].checkWindow;
    }

    /// @notice True when the configured check currently passes.
    function check(uint256 id) public view returns (bool) {
        Config storage c = _configs[id];
        if (c.target == address(0)) return false;
        return _check(c, false);
    }

    /// @dev IMD-1 (12-04): target and data (up to MAX_DATA, ~129 cold slots) are loaded into memory BEFORE the
    ///      gas floor is checked, so a `rejectUnmet` caller cannot pass the floor and then starve the staticcall
    ///      below CHECK_GAS while the data is read from storage. With `floor` the check runs right before the call.
    function _check(Config storage c, bool floor) internal view returns (bool) {
        address t = c.target;
        bytes memory data = c.data;
        if (floor && gasleft() < CHECK_GAS * 64 / 63 + 30_000) revert LowGas();
        (bool ok, bytes memory ret) = t.staticcall{gas: CHECK_GAS}(data);
        return ok && keccak256(ret) == c.expectedResultHash;
    }

    /// @notice Anyone, while Submitted: if the check passes, accept.
    function resolve(uint256 id) external {
        if (!isConfigured(id)) revert NotConfigured();
        _requireSubmitted(_bounty(id));
        if (!check(id)) revert CheckFailed();
        emit Resolved(id, msg.sender);
        core.settle(id, true, NOTE_PASSED);
    }

    /// @notice Anyone: check still failing `checkWindow` after the stored submission time → reject.
    function rejectUnmet(uint256 id) external {
        Config storage c = _configs[id];
        if (c.target == address(0)) revert NotConfigured();
        MADBountyCoreV2.Bounty memory b = _bounty(id);
        _requireSubmitted(b);
        if (block.timestamp < uint256(b.submittedAt) + c.checkWindow) revert TooEarly();
        if (_check(c, true)) revert CheckPasses();
        emit RejectedUnmet(id, msg.sender);
        core.settle(id, false, NOTE_UNMET);
    }
}
