// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";

/// @title MAD
/// @notice Fixed-supply token. The whole 100,000,000 MAD supply is minted once, to the deployer (Genesis, which
///         creates this contract in its own constructor). No owner, no further mint. Holders may burn their own MAD.
contract MADToken is ERC20, ERC20Permit, ERC20Burnable {
    constructor() ERC20("MAD", "MAD") ERC20Permit("MAD") {
        _mint(msg.sender, 100_000_000e18);
    }
}
