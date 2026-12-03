// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// EIP-170 / EIP-3860 gate for the v2 core: Base rejects a deploy whose runtime exceeds 24,576 bytes.
/// `type(MADBountyCoreV2).runtimeCode` is unavailable (the core has immutables), so the runtime is measured
/// from a real deployment (`address(core).code.length`, immutables filled in) — exactly what the chain stores.

import {Test} from "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../../src/v2/MADBountyCoreV2.sol";

contract SizeRouterStub {
    address public immutable usdc;
    constructor(address u) { usdc = u; }
}

contract CodeSizeV2Test is Test {
    uint256 constant EIP170_LIMIT = 24_576;     // max runtime bytes
    uint256 constant EIP3860_LIMIT = 49_152;    // max initcode bytes

    function _deploy() internal returns (MADBountyCoreV2 core) {
        address usdc = address(0xA11CE);
        SizeRouterStub r = new SizeRouterStub(usdc);
        core = new MADBountyCoreV2(IERC20V2(usdc), IFeeRouterV2(address(r)), address(0xFEE), "ipfs://m", bytes32(uint256(1)));
    }

    function test_runtimeUnderEIP170() public {
        MADBountyCoreV2 core = _deploy();
        uint256 size = address(core).code.length;
        emit log_named_uint("MADBountyCoreV2 runtime bytes", size);
        assertLe(size, EIP170_LIMIT, "core runtime exceeds EIP-170");
    }

    function test_initcodeUnderEIP3860() public pure {
        assertLe(type(MADBountyCoreV2).creationCode.length, EIP3860_LIMIT, "core initcode exceeds EIP-3860");
    }

    /// Size work must not drop the self-description surface (spec §12.8).
    function test_selfDescriptionKept() public {
        MADBountyCoreV2 core = _deploy();
        assertEq(core.NAME(), "MAD Bounty");
        assertEq(core.VERSION(), "2.0.0");
        bytes memory t = bytes(core.TERMS());
        assertGt(t.length, 200);
        string[10] memory must = ["USDC", "MAD", "10%", "revision", "funder", "referrer", "24h", "burn", "silence", "5%"];
        for (uint256 i; i < must.length; ++i) assertTrue(_has(t, bytes(must[i])), must[i]);
        assertFalse(_has(t, "REFUND"));
    }

    function _has(bytes memory h, bytes memory n) internal pure returns (bool) {
        if (n.length > h.length) return false;
        for (uint256 i; i + n.length <= h.length; ++i) {
            bool m = true;
            for (uint256 j; j < n.length; ++j) if (h[i + j] != n[j]) { m = false; break; }
            if (m) return true;
        }
        return false;
    }
}
