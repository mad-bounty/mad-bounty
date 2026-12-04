// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FeeRouter} from "../../../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../../../src/v2/MADBountyCoreV2.sol";
import {OnchainCheckVerifierV2} from "../../src/v2/OnchainCheckVerifierV2.sol";

contract StarveUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract StarveSink {
    function token() external pure returns (address) { return address(0); }
}

/// IMD-1 (12-04) regression: rejectUnmet must not reject a passing check because the caller picked a gas limit
/// that clears the LowGas floor but leaves the staticcall below CHECK_GAS after loading 4 KB of check data.
/// A legitimate check that needs most of (but less than) the adapter's documented CHECK_GAS = 1,000,000.
contract StarveHeavyCheck {
    bool public done;
    uint256 public immutable rounds;
    constructor(uint256 r) { rounds = r; }
    function finish() external { done = true; }
    function isDone(bytes calldata) external view returns (bool) {
        bytes32 h;
        uint256 n = rounds;
        for (uint256 i; i < n; ++i) h = keccak256(abi.encode(h, i));
        return done;
    }
}

contract RejectUnmetStarveTest is Test {
    StarveUSDC usdc;
    FeeRouter router;
    MADBountyCoreV2 core;
    OnchainCheckVerifierV2 oc;
    StarveHeavyCheck tgt;
    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address attacker = makeAddr("attacker");
    uint256 id;

    function setUp() public {
        usdc = new StarveUSDC();
        router = new FeeRouter(IERC20(address(usdc)), makeAddr("ops"), new address[](0), address(new StarveSink()));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), makeAddr("feeAdmin"),
            "ipfs://manual-v2", bytes32(0));
        router.setCore(address(core));
        oc = new OnchainCheckVerifierV2(core);
        tgt = new StarveHeavyCheck(3500);              // ~958k gas: under the 1,000,000 cap
        usdc.mint(agent, 1_000e6); usdc.mint(worker, 1_000e6);
        vm.prank(agent); usdc.approve(address(core), type(uint256).max);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);

        // 4,068 bytes of calldata for the check: inside the adapter's MAX_DATA = 4096
        bytes memory pad = new bytes(4000);
        for (uint256 i; i < pad.length; ++i) pad[i] = 0x11;
        bytes memory data = abi.encodeCall(StarveHeavyCheck.isDone, (pad));
        assertLe(data.length, oc.MAX_DATA());

        MADBountyCoreV2.Params memory p;
        p.verifier = address(oc);
        p.reward = 100e6;
        p.deposit = 10e6;
        p.workWindow = 1 days;
        p.reviewWindow = 1 days;
        p.openUntil = uint64(block.timestamp + 30 days);
        p.specHash = keccak256("spec");
        p.verifierInit = abi.encode(address(tgt), data, keccak256(abi.encode(true)), uint32(6 hours));
        vm.prank(agent); id = core.post(p);
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("evidence"));
        tgt.finish();                               // the worker's work makes the check true
        vm.warp(block.timestamp + 6 hours);         // rejectUnmet window opens; review deadline is 18h away
    }

    /// The check passes under the documented cap, so no caller-chosen gas limit may turn it into a reject.
    function test_passingCheckCannotBeRejectedByGasChoice() public {
        assertTrue(oc.check(id), "check passes within CHECK_GAS");
        for (uint256 g = 700_000; g <= 1_400_000; g += 1_000) {
            // a fresh transaction: nothing is warm
            vm.cool(address(oc)); vm.cool(address(tgt)); vm.cool(address(core));
            vm.prank(attacker);
            (bool ok,) = address(oc).call{gas: g}(abi.encodeCall(OnchainCheckVerifierV2.rejectUnmet, (id)));
            assertFalse(ok, "rejectUnmet succeeded on a passing check");
            assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Submitted), "passing check was rejected");
        }
        // the honest path still works
        oc.resolve(id);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Paid));
    }
}
