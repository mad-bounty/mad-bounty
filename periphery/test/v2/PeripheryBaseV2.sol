// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "../../../test/MADBountyCore.t.sol";
import {FeeRouter} from "../../../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../../../src/v2/MADBountyCoreV2.sol";

contract SinkStubV2 {
    function token() external pure returns (address) { return address(0); }
}

/// ERC-1271 wallet that approves digests signed by its owner key.
contract Mock1271V2 {
    address public immutable owner;
    constructor(address o) { owner = o; }
    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s) = abi.decode(sig[:64], (bytes32, bytes32));
        uint8 v = uint8(sig[64]);
        return ecrecover(h, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// Shared harness for v2 adapter tests: REAL v2 core + REAL FeeRouter.
abstract contract PeripheryBaseV2 is Test {
    MockUSDC usdc;
    FeeRouter router;
    MADBountyCoreV2 core;
    address ops = makeAddr("ops");
    address feeAdmin = makeAddr("feeAdmin");
    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address worker2 = makeAddr("worker2");
    address stranger = makeAddr("stranger");
    bytes32 ev = keccak256("evidence");
    address constant BURN = 0x000000000000000000000000000000000000dEaD;

    uint96 constant R = 100e6;
    uint96 constant D = 10e6;
    uint32 constant WORK = 1 days;
    uint32 constant REVIEW = 1 days;

    function _setUpCore() internal {
        usdc = new MockUSDC();
        router = new FeeRouter(IERC20(address(usdc)), ops, new address[](0), address(new SinkStubV2()));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), feeAdmin,
            "ipfs://manual-v2", bytes32(0));
        router.setCore(address(core));
        address[3] memory ppl = [agent, worker, worker2];
        for (uint256 i; i < 3; ++i) {
            usdc.mint(ppl[i], 100_000e6);
            vm.prank(ppl[i]);
            usdc.approve(address(core), type(uint256).max);
        }
    }

    function _params(address verifier, bytes memory init) internal view returns (MADBountyCoreV2.Params memory p) {
        p.verifier = verifier;
        p.reward = R;
        p.deposit = D;
        p.workWindow = WORK;
        p.reviewWindow = REVIEW;
        p.openUntil = uint64(block.timestamp + 30 days);
        p.specHash = keccak256("spec");
        p.verifierInit = init;
    }

    function _post(address verifier, bytes memory init) internal returns (uint256 id) {
        vm.prank(agent);
        id = core.post(_params(verifier, init));
    }

    function _claimSubmit(uint256 id, bytes32 e) internal {
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, e);
    }

    function _state(uint256 id) internal view returns (MADBountyCoreV2.State) {
        return core.stateOf(id);
    }

    function _b(uint256 id) internal view returns (MADBountyCoreV2.Bounty memory) {
        return core.getBounty(id);
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /// worker started with 100k, put D in, got R - 5% + D back
    function _assertPaidWorker() internal view {
        assertEq(usdc.balanceOf(worker), 100_000e6 + R - R * 500 / 10_000);
        assertEq(uint8(_state(_lastId())), uint8(MADBountyCoreV2.State.Paid));
    }

    function _lastId() internal view returns (uint256) { return core.nextId() - 1; }

    /// Conservation: everything that left the participants is in a vault, the router, or burned.
    function _assertConservation() internal view {
        uint256 outside = usdc.balanceOf(address(router)) + usdc.balanceOf(BURN);
        for (uint256 i = 1; i < core.nextId(); ++i) outside += usdc.balanceOf(address(_b(i).vault));
        uint256 inside = usdc.balanceOf(agent) + usdc.balanceOf(worker) + usdc.balanceOf(worker2);
        assertEq(inside + outside, 300_000e6, "conservation");
    }
}
