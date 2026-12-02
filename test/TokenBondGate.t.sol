// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MADBountyCore, IERC20, BountyVault} from "../src/MADBountyCore.sol";
import {MockUSDC, CoreHelpers} from "./MADBountyCore.t.sol";

/// Design proof for the token proposal (not for deployment, not audited).
/// Claim under test: a slashable STANDING BOND can gate claims on the LIVE, unmodified v1 core,
/// because `claimAuthorizer` accepts an ERC-1271 contract. The poster opts in per bounty.
/// The bond asset here is a mock ERC-20 standing in for the token (or USDC).
contract BondGate {
    bytes4 constant MAGIC = 0x1626ba7e;
    address constant SINK = 0x000000000000000000000000000000000000dEaD;

    MADBountyCore public immutable core;
    MockUSDC public immutable bond;

    mapping(address => uint256) public free;                        // unlocked bond per worker
    mapping(uint256 => uint256) public required;                    // bond a bounty demands (set by its poster)
    mapping(uint256 => mapping(address => uint256)) public locked;  // bond locked per bounty per worker

    constructor(MADBountyCore core_, MockUSDC bond_) { core = core_; bond = bond_; }

    function deposit(uint256 amt) external { bond.transferFrom(msg.sender, address(this), amt); free[msg.sender] += amt; }

    function withdraw(uint256 amt) external { free[msg.sender] -= amt; bond.transfer(msg.sender, amt); }

    /// Poster sets the bond its bounty demands. Unset (0) means nobody can claim through this gate.
    function setRequirement(uint256 id, uint256 amt) external {
        (address agent,,,,,,,,,,,,, MADBountyCore.State st,) = core.bounties(id);
        require(msg.sender == agent && st == MADBountyCore.State.Open && required[id] == 0 && amt != 0, "bad");
        required[id] = amt;
    }

    /// Worker locks bond for one bounty BEFORE claiming.
    function lock(uint256 id) external {
        uint256 r = required[id];
        require(r != 0 && locked[id][msg.sender] == 0, "bad");
        free[msg.sender] -= r;
        locked[id][msg.sender] = r;
    }

    /// ERC-1271: the "signature" is abi.encode(id, worker, deadline). Valid iff it reproduces the core's
    /// Claim digest AND that worker has the bond locked for that bounty.
    function isValidSignature(bytes32 hash, bytes calldata sig) external view returns (bytes4) {
        (uint256 id, address worker, uint256 deadline) = abi.decode(sig, (uint256, address, uint256));
        bytes32 digest = keccak256(abi.encodePacked(
            "\x19\x01", core.domainSeparator(), keccak256(abi.encode(core.CLAIM_TYPEHASH(), id, worker, deadline))
        ));
        if (hash == digest && required[id] != 0 && locked[id][worker] >= required[id]) return MAGIC;
        return 0xffffffff;
    }

    /// Anyone: settle the lock from the core's final state. Paid -> release. Burned/Refunded -> slash.
    function resolve(uint256 id, address worker) external {
        (,,, address w,,,,,,,,,, MADBountyCore.State st,) = core.bounties(id);
        uint256 amt = locked[id][worker];
        require(amt != 0 && w == worker, "bad");
        if (st == MADBountyCore.State.Paid) { locked[id][worker] = 0; free[worker] += amt; }
        else if (st == MADBountyCore.State.Burned || st == MADBountyCore.State.Refunded) {
            locked[id][worker] = 0; bond.transfer(SINK, amt);
        } else revert("not final");
    }
}

contract TokenBondGateTest is CoreHelpers {
    MockUSDC usdc;
    MockUSDC mad; // stand-in for the token
    BondGate gate;
    address treasury = makeAddr("treasury");
    address agent = makeAddr("agent");
    address bonded = makeAddr("bonded");
    address sybil = makeAddr("sybil");
    address SINK = 0x000000000000000000000000000000000000dEaD;
    uint256 vk = 0xA11CE;
    bytes32 ev = keccak256("evidence");

    function setUp() public {
        usdc = new MockUSDC();
        mad = new MockUSDC();
        core = new MADBountyCore(IERC20(address(usdc)), treasury, "ipfs://manual", bytes32(0));
        gate = new BondGate(core, mad);
        address[3] memory who = [agent, bonded, sybil];
        for (uint256 i; i < 3; i++) {
            usdc.mint(who[i], 10_000e6);
            vm.prank(who[i]); usdc.approve(address(core), type(uint256).max);
        }
        mad.mint(bonded, 5_000e6);
        vm.startPrank(bonded); mad.approve(address(gate), type(uint256).max); gate.deposit(5_000e6); vm.stopPrank();
    }

    function _postGated(uint96 p, uint96 d, uint256 req) internal returns (uint256 id) {
        MADBountyCore.Params memory q = _params(vm.addr(vk), p, d, MADBountyCore.RejectMode.Burn);
        q.claimAuthorizer = address(gate);
        vm.startPrank(agent);
        id = core.post(q);
        gate.setRequirement(id, req);
        vm.stopPrank();
    }

    function _auth(uint256 id, address w, uint256 dl) internal pure returns (bytes memory) { return abi.encode(id, w, dl); }

    /// G1: a worker with no bond cannot claim a bond-gated bounty, even with USDC for the deposit.
    function test_G1_unbondedWorkerCannotClaim() public {
        uint256 id = _postGated(500e6, 10e6, 1_000e6);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _auth(id, sybil, dl);
        vm.prank(sybil);
        vm.expectRevert(MADBountyCore.BadSig.selector);
        core.claim(id, dl, sig);
    }

    /// G2: a bonded worker claims with a 2% USDC deposit; the bond stays locked until the bounty is final.
    function test_G2_bondedWorkerClaims_andBondIsLocked() public {
        uint256 id = _postGated(500e6, 10e6, 1_000e6);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _auth(id, bonded, dl);
        vm.startPrank(bonded);
        gate.lock(id);
        core.claim(id, dl, sig);
        vm.expectRevert();              // only 4,000 is free now
        gate.withdraw(5_000e6);
        vm.stopPrank();
        assertEq(gate.free(bonded), 4_000e6);
        assertEq(gate.locked(id, bonded), 1_000e6);
    }

    /// G3: someone else's lock cannot be reused (the authorization names the worker).
    function test_G3_lockIsNotTransferable() public {
        uint256 id = _postGated(500e6, 10e6, 1_000e6);
        uint256 dl = block.timestamp + 1 hours;
        vm.prank(bonded); gate.lock(id);
        bytes memory sig = _auth(id, bonded, dl);
        vm.prank(sybil);
        vm.expectRevert(MADBountyCore.BadSig.selector);
        core.claim(id, dl, sig);
    }

    /// G4: accepted work releases the bond; a finalized reject slashes it.
    function test_G4_paidReleases_rejectSlashes() public {
        uint256 dl = block.timestamp + 1 hours;
        uint256 a = _postGated(500e6, 10e6, 1_000e6);
        uint256 b = _postGated(500e6, 10e6, 1_000e6);
        bytes memory sa = _auth(a, bonded, dl);
        bytes memory sb = _auth(b, bonded, dl);
        vm.startPrank(bonded);
        gate.lock(a); core.claim(a, dl, sa); core.submit(a, ev);
        gate.lock(b); core.claim(b, dl, sb); core.submit(b, ev);
        vm.stopPrank();

        bytes memory okSig = _verdictSig(vk, a, bonded, ev, true);
        core.settleWithSig(a, true, okSig);
        gate.resolve(a, bonded);
        assertEq(gate.free(bonded), 4_000e6);             // a released, b still locked

        bytes memory noSig = _verdictSig(vk, b, bonded, ev, false);
        core.settleWithSig(b, false, noSig);
        vm.expectRevert(bytes("not final"));              // still in the 24h cooling window
        gate.resolve(b, bonded);
        vm.warp(block.timestamp + 24 hours + 1);
        core.finalizeReject(b);
        gate.resolve(b, bonded);
        assertEq(gate.free(bonded), 4_000e6);
        assertEq(gate.locked(b, bonded), 0);
        assertEq(mad.balanceOf(SINK), 1_000e6);           // bond slashed
    }
}
