// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "src/v2/FeeRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev PoC tokens + harness for IMD-2 / IMD-3 (audit findings, both Low).
contract PUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public paused;
    function setPaused(bool p) external { paused = p; }
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) {
        require(!paused, "paused"); balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        require(!paused, "paused"); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract IMDRouterFixTest is Test {
    PUSDC usdc; FeeRouter router; MADBountyCoreV2 core;
    address funder = address(0xA11CE); address worker = address(0xB0B);

    function _deploy(bool wire) internal {
        usdc = new PUSDC();
        router = new FeeRouter(IERC20(address(usdc)), address(0x0A5), new address[](0), address(0x51C));
        core = new MADBountyCoreV2(
            IERC20V2(address(usdc)), IFeeRouterV2(address(router)), address(0xFEE), "ipfs://m", bytes32(uint256(1))
        );
        if (wire) router.setCore(address(core));
        usdc.mint(funder, 1_000_000e6); usdc.mint(worker, 1_000_000e6);
        vm.prank(funder); usdc.approve(address(core), type(uint256).max);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);
    }

    function _paidBounty(bool pauseAtSettle) internal returns (uint256 id) {
        MADBountyCoreV2.Params memory p;
        p.verifier = funder; p.reward = 1000e6; p.deposit = 100e6; p.workWindow = 1 days; p.reviewWindow = 2 days;
        p.openUntil = uint64(block.timestamp + 7 days); p.specHash = keccak256("spec");
        p.asset = MADBountyCoreV2.Asset.USDC;
        vm.prank(funder); id = core.post(p);
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("e"));
        if (pauseAtSettle) usdc.setPaused(true);
        vm.prank(funder); core.settle(id, true, 0);
        if (pauseAtSettle) usdc.setPaused(false);
    }

    /// IMD-2 (12-04): sync() before setCore must not sweep an unbooked fee into reserve,
    /// or core.bookFee reverts Unbacked forever and launch()/sunset() revert PendingFees.
    function test_syncBeforeSetCore_bricksBookFeeAndSunset() public {
        _deploy(false);
        uint256 id = _paidBounty(false);
        assertEq(core.unbookedFee(id), 50e6);
        router.sync();
        router.setCore(address(core));
        core.bookFee(id);
        assertEq(core.unbookedFeeTotal(), 0);
        assertEq(router.allocationOf(funder), 50e6 * 1e18 / 2000);
        vm.warp(router.SUNSET_AT());
        router.sunset();
    }

    /// IMD-3 (12-04): a vault->router fee push that failed at settlement (USDC paused) sits in
    /// core.owed[id][router]; the phase gate must see it so sunset() waits until retryFee books it.
    function test_owedRouterFee_skippedBySunset() public {
        _deploy(true);
        uint256 id = _paidBounty(true);
        assertEq(core.owed(id, address(router)), 50e6);
        assertEq(core.unbookedFeeTotal(), 0);
        vm.warp(router.SUNSET_AT());
        vm.expectRevert(FeeRouter.PendingFees.selector);
        router.sunset();
        // Unwinding: retryFee re-pushes the fee and routes it via onFee, booking the pre-launch
        // allocation; the gate then clears and sunset succeeds.
        core.retryFee(id);
        assertEq(core.owed(id, address(router)), 0);
        assertEq(core.routerOwedTotal(), 0);
        assertEq(core.unbookedFeeTotal(), 0);
        assertEq(router.allocationOf(funder), 50e6 * 1e18 / 2000);
        router.sunset();
    }
}
