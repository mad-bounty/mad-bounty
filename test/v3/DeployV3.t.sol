// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployV3, MockTokenV3Local} from "../../script/DeployV3.s.sol";
import {MADBountyCoreV3} from "../../src/v3/MADBountyCoreV3.sol";

/// Local, no-RPC dry run of script/DeployV3.s.sol. Proves the simulation gets a valid contract token
/// even when no token is supplied, and that the script guards chain id and token code.
contract DeployV3Test is Test {
    function test_local_simulation_deploys_valid_mock_token() public {
        vm.chainId(31337);
        DeployV3 script = new DeployV3();
        MADBountyCoreV3 core = script.runWith(address(0), address(0));
        assertGt(address(core).code.length, 0, "core code");
        assertLe(address(core).code.length, 24_576, "EIP-170");
        address token = address(core.TOKEN());
        assertGt(token.code.length, 0, "mock token code");
        assertTrue(token != address(core), "token is not core");
        assertGt(MockTokenV3Local(token).totalSupply(), 0, "mock funded");
        assertTrue(core.FEE_RECIPIENT() != address(0), "fee recipient");
        assertEq(core.FEE_RECIPIENT(), address(this), "local sender default fee recipient");
    }

    function test_refuses_non_local_chain() public {
        vm.chainId(8453);
        DeployV3 script = new DeployV3();
        vm.expectRevert(bytes("local chain only"));
        script.runWith(address(0), address(0));
    }

    function test_rejects_token_without_code() public {
        vm.chainId(31337);
        DeployV3 script = new DeployV3();
        vm.expectRevert(bytes("V3_TOKEN has no code"));
        script.runWith(address(0x1234), address(0));
    }
}
