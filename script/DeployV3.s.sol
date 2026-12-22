// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MADBountyCoreV3} from "../src/v3/MADBountyCoreV3.sol";

/// @notice Minimal local-only ERC20 used when V3_TOKEN is unset, so the local simulation always
///         has a valid contract token. Never a production asset.
contract MockTokenV3Local {
    string public constant name = "MAD Bounty v3 Local Mock";
    string public constant symbol = "MOCKV3";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor() {
        _mint(msg.sender, 1_000_000 ether);
    }

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function _mint(address to, uint256 a) internal {
        balanceOf[to] += a;
        totalSupply += a;
    }

    function approve(address spender, uint256 a) external returns (bool) {
        allowance[msg.sender][spender] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        _transfer(msg.sender, to, a);
        return true;
    }

    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[from][msg.sender];
        require(al >= a, "allowance");
        if (al != type(uint256).max) allowance[from][msg.sender] = al - a;
        _transfer(from, to, a);
        return true;
    }

    function _transfer(address from, address to, uint256 a) internal {
        require(balanceOf[from] >= a, "balance");
        balanceOf[from] -= a;
        balanceOf[to] += a;
    }
}

/// @notice UNSIGNED local deployment simulation for MADBountyCoreV3.
/// @dev This script uses no private key and refuses to run outside a local development chain
///      (chain id 31337). It is NOT a production deployment. A real deployment requires an
///      independent audit, a confirmed verified release, and explicit operator review.
///      If V3_TOKEN is unset (or zero) a valid local MockTokenV3Local contract is deployed.
///      If V3_FEE_RECIPIENT is unset (or zero) the local sender is used.
///      Usage: forge script script/DeployV3.s.sol --offline
contract DeployV3 is Script {
    function run() external returns (MADBountyCoreV3 core) {
        address token = vm.envOr("V3_TOKEN", address(0));
        address feeRecipient = vm.envOr("V3_FEE_RECIPIENT", address(0));
        return runWith(token, feeRecipient);
    }

    /// @dev Explicit-argument entry point used by the local script test. Zero token means "deploy
    ///      the local mock"; zero fee recipient means "use the local sender".
    function runWith(address token, address feeRecipient) public returns (MADBountyCoreV3 core) {
        require(block.chainid == 31337, "local chain only");
        if (token != address(0)) require(token.code.length > 0, "V3_TOKEN has no code");
        if (feeRecipient == address(0)) feeRecipient = msg.sender;
        require(feeRecipient != address(0), "V3_FEE_RECIPIENT is zero");

        // No key is supplied: default sender only, local simulation. Never broadcast to a public chain.
        vm.startBroadcast();
        if (token == address(0)) {
            token = address(new MockTokenV3Local());
            console2.log("V3_TOKEN unset: deployed local mock token", token);
        }
        core = new MADBountyCoreV3(IERC20(token), feeRecipient);
        vm.stopBroadcast();

        require(address(core.TOKEN()).code.length > 0, "core token has no code");
        console2.log("MADBountyCoreV3 local simulation address", address(core));
        console2.log("VERSION", core.VERSION());
        console2.log("TOKEN", address(core.TOKEN()));
        console2.log("FEE_RECIPIENT", core.FEE_RECIPIENT());
    }
}
