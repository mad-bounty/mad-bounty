// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MADBountyCore} from "../MADBountyCore.sol";
import {AdapterBase} from "../../periphery/src/AdapterBase.sol";

interface IBurnable { function burn(uint256 amount) external; }

/// @title StakedPanel — m-of-n reviewer panel whose signers back their verdicts with MAD. PROTOTYPE, NOT DEPLOYED.
/// @notice TOKENOMICS-v3 §7.4 / §20. Periphery adapter: works against the v1 core unchanged.
///
/// What the stake can and cannot enforce (the honest scope, tested in test/v2/StakedPanel.t.sol):
///  - SLASHABLE (provable on-chain): EQUIVOCATION — one signer signs both ACCEPT and REJECT for the same
///    (bounty, worker, evidence). That is a vote sold to both sides. Anyone holding both signatures burns the stake.
///  - NOT SLASHABLE: a panel bribed by ONE side (e.g. accepts junk for the worker). No contract can tell junk
///    from good work; that needs an appeal path (v2 core §6 #13 escalate) or stays a reputation question.
///
/// Stake rules:
///  - Poster sets `stakeEach` (MAD units, 0 = unstaked panel) in verifierInit. Every signer counted toward a
///    quorum must have FREE stake >= stakeEach; it is committed per bounty (no collateral reuse across bounties).
///  - Commitment releases after the bounty deadline + 1 day (covers reverse + the 24h reject cooling).
///  - Withdrawals wait WITHDRAW_DELAY and stay slashable while pending.
///  - Slash = burn (never paid to anyone, so there is no incentive to frame a signer).
contract StakedPanel is AdapterBase, EIP712 {
    using SafeERC20 for IERC20;

    bytes32 public constant VERDICT_TYPEHASH =
        keccak256("Verdict(uint256 id,address worker,bytes32 evidenceHash,bool accept)");
    bytes32 public constant REVERSE_TYPEHASH = keccak256("Reverse(uint256 id,address worker,bytes32 evidenceHash)");
    uint256 public constant MAX_SIGNERS = 7;
    uint256 public constant WITHDRAW_DELAY = 7 days;
    uint256 public constant RELEASE_AFTER_DEADLINE = 1 days;

    IERC20 public immutable mad;

    struct Panel { uint8 m; uint96 stakeEach; }
    mapping(uint256 => Panel) public panel;
    mapping(uint256 => address[]) internal _signers;
    mapping(uint256 => mapping(address => bool)) public isSigner;

    mapping(address => uint256) public stake;           // MAD held for the signer (incl. committed + pending)
    mapping(address => uint256) public committed;       // backing open verdicts
    mapping(address => uint256) public pending;         // requested withdrawal
    mapping(address => uint256) public readyAt;
    mapping(uint256 => mapping(address => uint256)) public commitOf;   // per bounty
    mapping(uint256 => uint64) public releaseAt;
    mapping(uint256 => mapping(address => bool)) public slashed;

    event Configured(uint256 indexed id, address[] signers, uint8 m, uint96 stakeEach);
    event Resolved(uint256 indexed id, bool accept, address[] signers);
    event Reversed(uint256 indexed id, address[] signers);
    event Staked(address indexed who, uint256 amount);
    event WithdrawRequested(address indexed who, uint256 amount, uint256 readyAt);
    event Withdrawn(address indexed who, uint256 amount);
    event Released(uint256 indexed id, address indexed signer, uint256 amount);
    event Slashed(uint256 indexed id, address indexed signer, uint256 burned);

    error NotSorted();
    error UnknownSigner();
    error BadSig();
    error BelowThreshold();
    error StakeTooLow();
    error NotReady();
    error NotEquivocation();
    error AlreadySlashed();

    constructor(MADBountyCore core_, IERC20 mad_) AdapterBase(core_) EIP712("MADBountyStakedPanel", "1") {
        if (address(mad_) == address(0)) revert BadConfig();
        mad = mad_;
    }

    // ------------------------------------------------------------------ config (verifierInit = (signers, m, stakeEach))
    function _configure(uint256 id, BountyView memory, bytes calldata data) internal override {
        (address[] memory signers, uint8 m, uint96 stakeEach) = abi.decode(data, (address[], uint8, uint96));
        if (panel[id].m != 0) revert AlreadyConfigured();
        uint256 n = signers.length;
        if (n == 0 || n > MAX_SIGNERS || m == 0 || m > n) revert BadConfig();
        address prev;
        for (uint256 i; i < n; ++i) {
            if (signers[i] <= prev) revert NotSorted();
            prev = signers[i];
            isSigner[id][signers[i]] = true;
        }
        _signers[id] = signers;
        panel[id] = Panel(m, stakeEach);
        emit Configured(id, signers, m, stakeEach);
    }

    function signersOf(uint256 id) external view returns (address[] memory) { return _signers[id]; }

    // ------------------------------------------------------------------ stake
    function deposit(uint256 amount) external {
        mad.safeTransferFrom(msg.sender, address(this), amount);
        stake[msg.sender] += amount;
        emit Staked(msg.sender, amount);
    }

    function freeStake(address s) public view returns (uint256) {
        uint256 used = committed[s] + pending[s];
        return stake[s] > used ? stake[s] - used : 0;
    }

    function requestWithdraw(uint256 amount) external {
        if (amount > freeStake(msg.sender)) revert StakeTooLow();
        pending[msg.sender] += amount;
        readyAt[msg.sender] = block.timestamp + WITHDRAW_DELAY;
        emit WithdrawRequested(msg.sender, amount, readyAt[msg.sender]);
    }

    function withdraw() external {
        if (block.timestamp < readyAt[msg.sender]) revert NotReady();
        uint256 a = pending[msg.sender];
        if (a > stake[msg.sender]) a = stake[msg.sender]; // a slash may have eaten into pending
        pending[msg.sender] = 0;
        stake[msg.sender] -= a;
        mad.safeTransfer(msg.sender, a);
        emit Withdrawn(msg.sender, a);
    }

    /// @notice Permissionless: free a signer's commitment once the bounty can no longer change.
    function release(uint256 id, address s) external {
        if (block.timestamp < releaseAt[id]) revert NotReady();
        uint256 a = commitOf[id][s];
        commitOf[id][s] = 0;
        committed[s] -= a;
        emit Released(id, s, a);
    }

    // ------------------------------------------------------------------ verdicts
    function verdictDigest(uint256 id, address worker, bytes32 evidenceHash, bool accept) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(VERDICT_TYPEHASH, id, worker, evidenceHash, accept)));
    }

    function reverseDigest(uint256 id, address worker, bytes32 evidenceHash) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(REVERSE_TYPEHASH, id, worker, evidenceHash)));
    }

    function resolve(uint256 id, bool accept, address[] calldata signers, bytes[] calldata sigs) external {
        BountyView memory b = _bounty(id);
        _requireSubmitted(b);
        _checkQuorum(id, verdictDigest(id, b.worker, b.evidenceHash, accept), signers, sigs);
        _commit(id, b, signers);
        emit Resolved(id, accept, signers);
        core.settle(id, accept);
    }

    function reverse(uint256 id, address[] calldata signers, bytes[] calldata sigs) external {
        BountyView memory b = _bounty(id);
        _checkQuorum(id, reverseDigest(id, b.worker, b.evidenceHash), signers, sigs);
        emit Reversed(id, signers);
        core.reverse(id);
    }

    function _commit(uint256 id, BountyView memory b, address[] calldata signers) internal {
        uint256 need = panel[id].stakeEach;
        uint64 rel = uint64(uint256(b.deadline) + RELEASE_AFTER_DEADLINE);
        if (rel > releaseAt[id]) releaseAt[id] = rel;
        if (need == 0) return;
        for (uint256 i; i < signers.length; ++i) {
            address s = signers[i];
            if (commitOf[id][s] != 0) continue;
            if (freeStake(s) < need) revert StakeTooLow();
            commitOf[id][s] = need;
            committed[s] += need;
        }
    }

    function _checkQuorum(uint256 id, bytes32 digest, address[] calldata signers, bytes[] calldata sigs) internal view {
        uint8 m = panel[id].m;
        if (m == 0) revert NotConfigured();
        uint256 n = signers.length;
        if (n != sigs.length) revert BadConfig();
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

    // ------------------------------------------------------------------ slash
    /// @notice Anyone: prove `s` signed BOTH an accept and a reject for this bounty's (worker, evidence). Burns
    ///         up to stakeEach of their stake (committed, free or pending — all of it is still in this contract).
    function slashEquivocation(uint256 id, address s, bytes calldata sigAccept, bytes calldata sigReject) external {
        if (!isSigner[id][s]) revert UnknownSigner();
        if (slashed[id][s]) revert AlreadySlashed();
        BountyView memory b = _bounty(id);
        if (!_validSig(s, verdictDigest(id, b.worker, b.evidenceHash, true), sigAccept)
            || !_validSig(s, verdictDigest(id, b.worker, b.evidenceHash, false), sigReject)) revert NotEquivocation();
        slashed[id][s] = true;
        uint256 amt = panel[id].stakeEach;
        if (amt == 0 || amt > stake[s]) amt = stake[s];
        stake[s] -= amt;
        uint256 c = commitOf[id][s];
        if (c != 0) { commitOf[id][s] = 0; committed[s] -= c; }
        if (committed[s] > stake[s]) committed[s] = stake[s];
        IBurnable(address(mad)).burn(amt);
        emit Slashed(id, s, amt);
    }
}
