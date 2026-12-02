// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {MADBountyCore, IERC20} from "../src/MADBountyCore.sol";
import {MockUSDC, CoreHelpers} from "./MADBountyCore.t.sol";

interface IApprove {
    function approve(address, uint256) external returns (bool);
}

/// Token-design attack proofs against the LIVE v1 core (unchanged, not for deployment).
/// These are not core bugs: they measure the price of manufacturing "work" and "volume" on MADBounty,
/// which is exactly the cost basis any token mint rule must beat.
///   T1: post->claim->submit->settle(accept) in ONE atomic tx, no work, cost = 5% of reward.
///   T2: post->cancel carries no fee at all: escrow cycling is gas-only.
///   T3: per-dollar mint cost falls as reward rises (fee is linear, so $1k bounties are 1000x cheaper per $).
contract WashFarm {
    MADBountyCore public immutable core;
    IERC20 public immutable usdc;
    uint256 public seq;

    constructor(MADBountyCore core_, IERC20 usdc_) {
        core = core_;
        usdc = usdc_;
        IApprove(address(usdc_)).approve(address(core_), type(uint256).max);
    }

    /// @dev The farm is poster, worker AND verifier. No external party, no work, one transaction.
    function farm(uint256 n, uint96 p, uint96 d) external returns (uint256 spent) {
        uint256 before = usdc.balanceOf(address(this));
        for (uint256 i; i < n; i++) {
            uint256 id = core.post(MADBountyCore.Params({
                verifier: address(this),
                claimAuthorizer: address(0),
                reward: p,
                deposit: d,
                workWindow: 1 hours,
                reviewWindow: 12 hours,
                openUntil: uint64(block.timestamp + 1 days),
                rejectMode: MADBountyCore.RejectMode.Burn,
                specHash: keccak256("spec"),
                encKey: "",
                verifierInit: ""
            }));
            core.claim(id, 0, "");
            core.submit(id, keccak256(abi.encodePacked("no-work", seq++)));
            core.settle(id, true); // this contract IS the verifier
        }
        spent = before - usdc.balanceOf(address(this));
    }
}

contract TokenFarmAttacksTest is CoreHelpers {
    MockUSDC usdc;
    address treasury = makeAddr("treasury");
    address agent = makeAddr("agent");
    address BURN = 0x000000000000000000000000000000000000dEaD;

    function setUp() public {
        usdc = new MockUSDC();
        core = new MADBountyCore(IERC20(address(usdc)), treasury, "ipfs://manual", bytes32(0));
        usdc.mint(agent, 1_000_000e6);
        vm.prank(agent);
        usdc.approve(address(core), type(uint256).max);
    }

    /// T1: one transaction manufactures 10 "settled bounties" with zero work.
    /// Mint rule "1 token per settled bounty" is therefore buyable at 5% of reward + gas per token.
    function test_T1_atomicWashLoop_manufacturesSettledBounties() public {
        WashFarm farm = new WashFarm(core, IERC20(address(usdc)));
        usdc.mint(address(farm), 100e6);

        uint256 g0 = gasleft();
        uint256 spent = farm.farm(10, 1e6, 1e6); // 10 x ($1 reward, $1 deposit)
        uint256 gasUsed = g0 - gasleft();

        assertEq(spent, 10 * 50_000, "cost is exactly the 5% fee, nothing else");
        assertEq(usdc.balanceOf(treasury), 10 * 50_000, "treasury collects the fee");
        assertEq(core.nextId(), 11, "10 settled bounties (ids start at 1)");
        console.log("T1 gas per manufactured bounty:", gasUsed / 10);
        console.log("T1 USDC cost per manufactured bounty (wei6):", spent / 10);
    }

    /// T2: post -> cancel is free. If mint keys on `$ escrowed` (or on `posted`), this loop mints without
    /// paying the fee and without any counterparty.
    function test_T2_postCancel_mintsEscrowVolumeForFree() public {
        uint256 before = usdc.balanceOf(agent);
        uint256 g0 = gasleft();
        for (uint256 i; i < 5; i++) {
            vm.prank(agent);
            uint256 id = core.post(_params(makeAddr("v"), 1000e6, 20e6, MADBountyCore.RejectMode.Burn));
            vm.prank(agent);
            core.cancel(id);
        }
        uint256 gasUsed = g0 - gasleft();
        assertEq(usdc.balanceOf(agent), before, "zero USDC cost, zero fee, zero counterparty");
        assertEq(usdc.balanceOf(treasury), 0, "treasury earned nothing on $5,000 of 'escrow volume'");
        console.log("T2 gas per $1,000-of-escrow cycle:", gasUsed / 5);
    }

    /// T3: fee is linear in reward, so per-dollar mint cost is identical across sizes, but per-BOUNTY cost
    /// is 1000x higher at P=$1 than at P=$1000. Flat-per-bounty mint rules are farmed at the $1 floor.
    function test_T3_flatPerBountyMintIsCheapestAtTheFloor() public {
        WashFarm farm = new WashFarm(core, IERC20(address(usdc)));
        usdc.mint(address(farm), 10_000e6);

        uint256 big = farm.farm(1, 1000e6, 1000e6); // 1 bounty, $1000
        uint256 small = farm.farm(1, 1e6, 1e6);      // 1 bounty, $1
        assertEq(big, 50e6, "$50 fee on one $1k bounty");
        assertEq(small, 50_000, "$0.05 fee on one $1 bounty");
        console.log("T3 fee per bounty at $1k:", big / 1e6);
        console.log("T3 fee per bounty at $1:", small / 1e6);
    }
}
