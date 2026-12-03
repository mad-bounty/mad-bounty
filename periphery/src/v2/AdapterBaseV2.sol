// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {MADBountyCoreV2, IVerifierHookV2} from "../../../src/v2/MADBountyCoreV2.sol";

/// @title AdapterBaseV2
/// @notice Shared plumbing for MAD Bounty v2 verifier adapters (docs/V2-SPEC.md §3). An adapter is a singleton
///         contract named as a bounty's `verifier`; it calls the core when its rule (or its panel) decides.
///         Invariants shared by every v2 adapter:
///         - Bound to ONE core, exposed as `core()`. The v2 core refuses a post whose verifier reports a different
///           core (C8), so a v2 bounty can never name a v1 adapter or an adapter of another deployment.
///         - Holds no funds. No owner, no admin, no upgrade.
///         - Configuration is ATOMIC ONLY: written by the core's `onPost` hook inside `post`/`postFor`/`postBatch`
///           (`Params.verifierInit`). There is no two-step `configure` (v1 audit H-01: a claim could front-run it).
///           A bounty posted to an adapter with an EMPTY verifierInit is unconfigured forever: it can never be
///           rejected, so verifier silence pays any worker. Workers must check `isConfigured(id)` before claiming
///           (SDK safety gate); posters must always pass verifierInit.
///         - Timing reads the core's STORED `submittedAt` and `round` (C6), never a value derived from deadlines.
///         - Every permissionless reject cutoff leaves INCLUSION_MARGIN before the unextended review deadline so
///           the reject can land under Base's ~12h forced-inclusion delay (v1 audit C-01/C-02).
///         - Adapters deliberately do NOT implement ERC-1271: the core's `*WithSig` paths must never accept a
///           signature "from" an adapter.
abstract contract AdapterBaseV2 is IVerifierHookV2 {
    uint256 public constant INCLUSION_MARGIN = 12 hours;
    uint256 public constant MIN_WINDOW = 1 hours;

    MADBountyCoreV2 public immutable core;

    error BadConfig();
    error NotVerifier();
    error NotOpen();
    error NotSubmitted();
    error AlreadyConfigured();
    error NotConfigured();
    error NotCore();
    error TooEarly();

    constructor(MADBountyCoreV2 core_) {
        if (address(core_) == address(0)) revert BadConfig();
        core = core_;
    }

    /// @notice Called by the core inside `post` (verifierInit non-empty). The only way to configure a bounty.
    function onPost(uint256 id, address, bytes calldata data) external {
        if (msg.sender != address(core)) revert NotCore();
        MADBountyCoreV2.Bounty memory b = core.getBounty(id);
        if (b.state != MADBountyCoreV2.State.Open) revert NotOpen();
        if (b.verifier != address(this)) revert NotVerifier();
        if (isConfigured(id)) revert AlreadyConfigured();
        _configure(id, b, data);
    }

    /// @notice True once the bounty's per-bounty config exists. Workers: never claim a bounty where this is false.
    function isConfigured(uint256 id) public view virtual returns (bool);

    /// @dev Decode `data` and store the per-bounty config.
    function _configure(uint256 id, MADBountyCoreV2.Bounty memory b, bytes calldata data) internal virtual;

    function _bounty(uint256 id) internal view returns (MADBountyCoreV2.Bounty memory) {
        return core.getBounty(id);
    }

    function _requireSubmitted(MADBountyCoreV2.Bounty memory b) internal pure {
        if (b.state != MADBountyCoreV2.State.Submitted) revert NotSubmitted();
    }

    /// @dev A rule window must be >= MIN_WINDOW and leave INCLUSION_MARGIN before the unextended review deadline.
    function _checkWindow(MADBountyCoreV2.Bounty memory b, uint256 window) internal pure {
        if (window < MIN_WINDOW || window + INCLUSION_MARGIN > b.reviewWindow) revert BadConfig();
    }

    /// @dev ECDSA by the address's own key first, then ERC-1271 if it has code (EIP-7702 safe; mirrors core).
    function _validSig(address signer, bytes32 digest, bytes calldata sig) internal view returns (bool) {
        (address rec, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, sig);
        if (err == ECDSA.RecoverError.NoError && rec == signer) return true;
        return signer.code.length != 0 && SignatureChecker.isValidERC1271SignatureNow(signer, digest, sig);
    }
}
