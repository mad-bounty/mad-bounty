// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {MADBountyCore, BountyVault, IERC20} from "../../../src/MADBountyCore.sol";
import {MADReceipts} from "../../../periphery/src/MADReceipts.sol";
import {CoreHelpers} from "../../MADBountyCore.t.sol";

/// RT3: price what a fork can copy from the canonical deployment, on a Base mainnet fork.
/// All numbers are measured against the LIVE core (0xa2Be…f850) and the LIVE MADReceipts/MADAttest.
contract Rt3ForkCopyTest is CoreHelpers {
    IERC20 constant USDC = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    MADBountyCore constant LIVE = MADBountyCore(0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850);
    MADReceipts constant LIVE_RECEIPTS = MADReceipts(0x94bb7807484EeC7bCeF6e17a153621Fe439e6367);
    address constant TREASURY = 0x4a1447FC0466cECFCa2966E1116204E7906B5aF7;
    address constant CANON_AGENT = 0xc4F8E3f3c64dfFDd1Dd1467d85Df15138a87b429;
    address constant CANON_WORKER = 0xFc59E296478De6094D9b94C49272CDE0E0634920;

    address forker = makeAddr("forker");
    address fWorker = makeAddr("forkWorker");
    address fVerifier = makeAddr("forkVerifier");

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC", string("https://base-rpc.publicnode.com")));
        core = LIVE;
    }

    /// A fork's own receipts index pointed AT THE CANONICAL CORE. Deploy + populate = full import.
    function test_rt3_fork_imports_canonical_reputation() public {
        uint256 g0 = gasleft();
        MADReceipts f = new MADReceipts(LIVE);
        uint256 deployGas = g0 - gasleft();

        uint256[] memory ids = new uint256[](46);
        for (uint256 i; i < 46; ++i) ids[i] = i + 1;

        uint256 g1 = gasleft();
        f.recordMany(ids);
        uint256 recordGas = g1 - gasleft();

        // canonical tallies, read straight off the fork's copy
        (uint64 posted, uint64 paid,,,,,, uint128 volPaid,, ) = f.agentStats(CANON_AGENT);
        (uint64 wpaid, uint64 wburned, uint64 wrefunded, uint64 wdistinct,,,,) = f.workerStats(CANON_WORKER);
        (uint64 acc, uint64 rej) = f.verifierStats(0xb8Eb4afe199261de91C47e643E3f96f9F7e6e1FE);

        console.log("RT3 import: deploy gas", deployGas);
        console.log("RT3 import: recordMany(46) gas", recordGas);
        console.log("RT3 import: agent posted / paid / volume", posted, paid, volPaid);
        console.log("RT3 worker paid", wpaid);
        console.log("RT3 worker burned/refunded/distinct", wburned, wrefunded, wdistinct);
        console.log("RT3 import: verifier accepted / rejected", acc, rej);
        console.log("RT3 import: micro-USD at 0.006 gwei, ETH 1680", (deployGas + recordGas) * 6e6 * 1680 / 1e12);
        assertGt(paid, 0, "import produced no data");
    }

    /// A fork adapter that gates its OWN claims on CANONICAL reputation, using today's deployed
    /// claimAuthorizer hook. No canonical code change, no permission needed.
    function test_rt3_claimAuthorizer_reads_canonical_receipts() public view {
        // this is exactly the staticcall the v1 core makes inside claim(): executeCaller(caller, ...)
        (bool ok, bytes memory ret) = address(LIVE_RECEIPTS).staticcall(
            abi.encodeWithSignature("workerStats(address)", CANON_WORKER)
        );
        console.log("staticcall ok", ok, "retbytes", ret.length);
        uint64 wpaid = abi.decode(_tail(ret), (uint64));
        console.log("fork-visible canonical worker paid count", wpaid);
        assertTrue(ok);
    }

    function _tail(bytes memory b) internal pure returns (bytes memory t) {
        t = new bytes(b.length - 32);
        for (uint256 i; i < t.length; ++i) t[i] = b[i + 32];
    }

    /// A 0%-fee fork core, deployed from the same MIT source, running one $200 bounty end to end.
    function test_rt3_mad0_full_cycle_cost() public {
        uint256 g0 = gasleft();
        MADBountyCore f = new MADBountyCore(USDC, forker, "ipfs://fork", bytes32(0));
        uint256 coreGas = g0 - gasleft();

        // fee to zero: `treasury` is the deployer, so lowerFee is callable.
        vm.startPrank(forker);
        f.lowerFee(0);
        vm.stopPrank();
        assertEq(f.feeBps(), 0, "fee not zero");

        uint256 reward = 200e6;
        uint256 dep = f.minDeposit(reward);
        deal(address(USDC), forker, reward);
        deal(address(USDC), fWorker, dep);
        vm.prank(forker);
        (bool a1, ) = address(USDC).call(abi.encodeWithSignature("approve(address,uint256)", address(f), type(uint256).max));
        require(a1, "approve poster");
        vm.prank(fWorker);
        (bool a2, ) = address(USDC).call(abi.encodeWithSignature("approve(address,uint256)", address(f), type(uint256).max));
        require(a2, "approve worker");

        MADBountyCore.Params memory p = MADBountyCore.Params({
            verifier: fVerifier, claimAuthorizer: address(0), reward: uint96(reward), deposit: uint96(dep),
            workWindow: 1 days, reviewWindow: 12 hours, openUntil: uint64(block.timestamp + 7 days),
            rejectMode: MADBountyCore.RejectMode.Burn, specHash: bytes32("s"), encKey: "", verifierInit: ""
        });

        vm.prank(forker);
        uint256 id = f.post(p);
        vm.prank(fWorker);
        f.claim(id, 0, "");
        vm.prank(fWorker);
        f.submit(id, bytes32("e"));
        vm.prank(fVerifier);
        f.settle(id, true);

        (, , , , , , , , , , , , , MADBountyCore.State st, ) = f.bounties(id);
        console.log("MAD0 core deploy gas", coreGas);
        console.log("MAD0 state Paid?", uint8(st) == uint8(MADBountyCore.State.Paid));
        console.log("MAD0 treasury(forker) USDC after accept", USDC.balanceOf(forker));
        console.log("MAD0 worker received", USDC.balanceOf(fWorker));
        console.log("MAD0 core deploy micro-USD at 0.006 gwei", coreGas * 6e6 * 1680 / 1e12);
        assertEq(uint8(st), uint8(MADBountyCore.State.Paid));
        assertEq(USDC.balanceOf(fWorker), reward + dep, "worker got P+D, no fee taken");
    }
}
