// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {MADBountyCore, BountyVault, IERC20} from "../../../src/MADBountyCore.sol";
import {MADReceipts} from "../../../periphery/src/MADReceipts.sol";
import {MADAttest} from "../../../periphery/src/MADAttest.sol";
import {FallbackVerifier} from "../../../periphery/src/FallbackVerifier.sol";
import {OnchainCheckVerifier} from "../../../periphery/src/OnchainCheckVerifier.sol";
import {HashRevealVerifier} from "../../../periphery/src/HashRevealVerifier.sol";
import {MultiVerifier} from "../../../periphery/src/MultiVerifier.sol";
import {CoreHelpers} from "../../MADBountyCore.t.sol";

/// RT3: total gas a capable agent spends to stand up a complete, competing "MAD-0" network:
/// core + vault impl (in core ctor) + all rule adapters + both reputation contracts.
/// Everything is the unmodified MIT source; nothing here is written for the fork.
contract Rt3KitCostTest is CoreHelpers {
    IERC20 constant USDC = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    MADBountyCore constant LIVE = MADBountyCore(0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850);

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC", string("https://base-rpc.publicnode.com")));
        core = LIVE;
    }

    function test_rt3_full_kit_deploy_gas() public {
        address forker = makeAddr("forker");
        uint256 total;

        uint256 g = gasleft();
        MADBountyCore f = new MADBountyCore(USDC, forker, "ipfs://mad0", bytes32("m"));
        uint256 c1 = g - gasleft();
        total += c1;
        console.log("core (incl vault impl)", c1);

        g = gasleft();
        MADReceipts r = new MADReceipts(f);
        uint256 c2 = g - gasleft();
        total += c2;
        console.log("MADReceipts copy", c2);

        g = gasleft();
        new MADAttest(f, r);
        uint256 c3 = g - gasleft();
        total += c3;
        console.log("MADAttest copy", c3);

        g = gasleft();
        new FallbackVerifier(f);
        uint256 c4 = g - gasleft();
        total += c4;
        console.log("FallbackVerifier", c4);

        g = gasleft();
        new OnchainCheckVerifier(f);
        uint256 c5 = g - gasleft();
        total += c5;
        console.log("OnchainCheckVerifier", c5);

        g = gasleft();
        new HashRevealVerifier(f);
        uint256 c6 = g - gasleft();
        total += c6;
        console.log("HashRevealVerifier", c6);

        g = gasleft();
        new MultiVerifier(f);
        uint256 c7 = g - gasleft();
        total += c7;
        console.log("MultiVerifier", c7);

        console.log("TOTAL kit gas", total);
        // 6 gwei is R2's measured worst-case L2 gas price; 0.006 gwei is the 2026-12-02 level.
        console.log("USD @ 0.006 gwei, ETH 1680 (micro)", total * 6e6 * 1680 / 1e12);
        console.log("USD @ 0.006 gwei, ETH 1680 (cents)", total * 6e6 * 1680 / 1e12 / 1e4);
        console.log("USD @ 6 gwei, ETH 1680 (micro)", total * 6e9 * 1680 / 1e12);
    }
}
