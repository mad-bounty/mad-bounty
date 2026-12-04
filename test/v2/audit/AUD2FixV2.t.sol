// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AuditV2Base} from "./AuditV2.t.sol";
import {MADBountyCoreV2} from "../../../src/v2/MADBountyCoreV2.sol";

/// AUD-2 fix (C8 fail-closed). A contract verifier must either report this core via core() (adapter),
/// or implement ERC-1271 isValidSignature (smart wallet: Safe, Coinbase Smart Wallet, a 7702 delegate).
/// Anything else that has code is refused with WrongCore, because it can never call settle /
/// requestRevision / reverse and the bounty would only exit through timeout or expiry.
///
/// "Implements 1271" = the probe call does not hit an empty/unknown selector. A real wallet REVERTS on a
/// digest its owners did not sign (Safe: "GS020" / "Hash not approved", checked live on Base Sepolia
/// against Safe 0x741f5ef3...7585), so the probe accepts any revert that carries data, and any 32-byte
/// return. It refuses: a call that returns < 32 bytes with success (USDC fallback-less tokens revert with
/// empty data, fallbacks that return nothing), and an empty revert.
contract AUD2FixV2Test is AuditV2Base {
    function _pp() internal view returns (MADBountyCoreV2.Params memory p) { p = _p(uint96(R), uint96(D)); }

    function _post_(MADBountyCoreV2.Params memory p) internal returns (uint256) {
        vm.prank(poster);
        return core.post(p);
    }

    /// The AUD-2 PoC case: USDC as verifier, empty init. Before: accepted. After: WrongCore.
    function test_AUD2_fix_inertContract_reverts() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(usdc);
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(p);
    }

    function test_AUD2_fix_emptyFallback_reverts() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new SilentFallback());   // fallback succeeds, returns nothing
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(p);
    }

    function test_AUD2_fix_adapterOfThisCore_stillNeedsInit_thenAccepted() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new AdapterStub(address(core)));
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.BadParam.selector);
        core.post(p);
        p.verifierInit = hex"01";
        uint256 id = _post_(p);
        assertEq(core.getBounty(id).verifier, p.verifier);
    }

    function test_AUD2_fix_foreignAdapter_reverts() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new AdapterStub(address(0xdead)));
        p.verifierInit = hex"01";
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(p);
    }

    function test_AUD2_fix_eoa_accepted() public {
        uint256 id = _post_(_pp());
        assertEq(core.getBounty(id).verifier, verifier);
    }

    /// A 1271 wallet that answers the magic value is accepted, and can then settle by signature.
    function test_AUD2_fix_wallet1271_magic_accepted() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new Wallet1271Stub(0));
        _post_(p);
    }

    /// Safe-style: reverts with a reason on an unsigned digest. Accepted (it is a wallet, its owners can sign).
    function test_AUD2_fix_wallet1271_revertsWithReason_accepted() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new Wallet1271Stub(1));
        _post_(p);
    }

    /// 1271 wallet that returns a non-magic bytes4 (e.g. 0xffffffff) on an unsigned digest: accepted.
    function test_AUD2_fix_wallet1271_nonMagic_accepted() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new Wallet1271Stub(2));
        _post_(p);
    }

    /// A plain contract with code but neither core() nor isValidSignature: refused.
    function test_AUD2_fix_noSigContract_reverts() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new NoSigCode());
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(p);
    }

    /// EIP-7702 account (code = 0xef0100 || delegate) is still an EOA with a key: it can always settle by
    /// msg.sender or by ECDSA signature (_validSig tries ECDSA first). Accepted whatever it delegates to.
    function test_AUD2_fix_7702_delegateWithoutSig_accepted() public {
        MADBountyCoreV2.Params memory p = _pp();
        address eoa = vm.addr(0x7702);
        vm.etch(eoa, abi.encodePacked(hex"ef0100", address(new NoSigCode())));
        assertEq(eoa.code.length, 23);
        p.verifier = eoa;
        _post_(p);
    }

    /// The 7702 shortcut matches only the exact 23-byte designator: other 23-byte code is probed normally.
    function test_AUD2_fix_23byteNonDesignator_reverts() public {
        MADBountyCoreV2.Params memory p = _pp();
        address a = makeAddr("23b");
        vm.etch(a, abi.encodePacked(hex"ef0200", address(0x1234)));
        p.verifier = a;
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post(p);
    }

    /// The probe is gas-capped: a gas bomb in isValidSignature cannot make post run out of gas.
    function test_AUD2_fix_gasBombWallet_refused_postStillCheap() public {
        MADBountyCoreV2.Params memory p = _pp();
        p.verifier = address(new GasBomb());
        vm.prank(poster);
        vm.expectRevert(MADBountyCoreV2.WrongCore.selector);
        core.post{gas: 2_000_000}(p);
    }
}

contract AdapterStub {
    address public immutable core;
    constructor(address c) { core = c; }
    function onPost(uint256, address, bytes calldata) external pure {}
}

/// mode 0: returns magic; 1: reverts with reason (Safe on an unsigned digest); 2: returns 0xffffffff
contract Wallet1271Stub {
    uint256 immutable mode;
    constructor(uint256 m) { mode = m; }
    function isValidSignature(bytes32, bytes calldata) external view returns (bytes4) {
        if (mode == 1) revert("GS020");
        return mode == 0 ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

contract SilentFallback { fallback() external {} }
contract NoSigCode { function foo() external pure returns (uint256) { return 1; } }
contract GasBomb {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        uint256 i; while (true) { unchecked { ++i; } }
        return 0;
    }
}
