// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {MADBountyCore, BountyVault, IERC20} from "../../src/MADBountyCore.sol";
import {CoreHelpers} from "../MADBountyCore.t.sol";
import {SelfDealBot, BondGate, EvUSDC} from "./R2ContractSurface.t.sol";

/// R2 against the LIVE v1 core on Base mainnet (0xa2Be…f850) with REAL USDC, at the fork block.
/// Nothing is deployed; the core and the fee/treasury constants are the ones running in production.
contract R2LiveForkTest is CoreHelpers {
    IERC20 constant USDC = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    MADBountyCore constant LIVE = MADBountyCore(0xa2Be52807034990a4aa88a591D0fdb9E5E3Ef850);
    address constant TREASURY = 0x4a1447FC0466cECFCa2966E1116204E7906B5aF7;
    address worker = makeAddr("worker");
    address verifier = makeAddr("verifier");
    address BURN = 0x000000000000000000000000000000000000dEaD;

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC", string("https://base-rpc.publicnode.com")));
        core = LIVE;
    }

    function _approve(address who, address spender) internal {
        vm.prank(who);
        (bool ok, ) = address(USDC).call(abi.encodeWithSignature("approve(address,uint256)", spender, type(uint256).max));
        require(ok, "approve");
    }

    function _p(uint96 p, uint96 d) internal view returns (MADBountyCore.Params memory) {
        return MADBountyCore.Params({
            verifier: verifier, claimAuthorizer: address(0), reward: p, deposit: d,
            workWindow: 1 hours, reviewWindow: 12 hours, openUntil: uint64(block.timestamp + 30 days),
            rejectMode: MADBountyCore.RejectMode.Burn, specHash: keccak256("spec"), encKey: "", verifierInit: ""
        });
    }

    /// The live contract's economic constants, read from the deployed bytecode.
    function test_live_constants() public view {
        assertEq(LIVE.MAX_FEE_BPS(), 500);
        assertEq(LIVE.feeBps(), 500);
        assertEq(LIVE.treasury(), TREASURY);
        assertEq(address(LIVE.usdc()), address(USDC));
        assertEq(LIVE.MIN_REWARD(), 1e6);
        assertEq(LIVE.MAX_REWARD(), 1000e6);
        assertEq(LIVE.minDeposit(1000e6), 20e6);
        assertEq(LIVE.minDeposit(1e6), 1e6);
        assertGt(LIVE.nextId(), 46);
    }

    /// One-tx self-deal against the LIVE core: post->claim->submit->settle(accept), real USDC, real fee.
    function test_live_oneTx_selfDeal() public {
        SelfDealBot bot = new SelfDealBot(LIVE, USDC);
        uint256 idBefore = LIVE.nextId();
        deal(address(USDC), address(bot), 200e6);
        uint256 treasuryBefore = USDC.balanceOf(TREASURY);

        uint256 g = gasleft();
        (uint256 id, int256 net) = bot.cycle(100e6, 2e6);
        uint256 gasUsed = g - gasleft();

        console.log("live fork self-deal gas:", gasUsed);
        assertEq(id, idBefore);
        assertEq(net, int256(-5e6), "net cost = exactly the 5% fee");
        (, , , , , , , , , , , , , MADBountyCore.State st, ) = LIVE.bounties(id);
        assertEq(uint8(st), uint8(MADBountyCore.State.Paid));
        assertEq(USDC.balanceOf(TREASURY), treasuryBefore + 5e6, "fee landed in the live treasury EOA");
        assertEq(LIVE.feeBpsOf(id), 500, "fee locked at post");
    }

    /// post->cancel on the live core: no fee, no burn — only gas.
    function test_live_postCancel_isFree() public {
        SelfDealBot bot = new SelfDealBot(LIVE, USDC);
        deal(address(USDC), address(bot), 200e6);
        uint256 treasuryBefore = USDC.balanceOf(TREASURY);
        uint256 g = gasleft();
        (uint256 id, int256 net) = bot.postCancel(1e6, 1e6);
        uint256 gasUsed = g - gasleft();
        console.log("live fork post+cancel gas:", gasUsed);
        assertEq(net, int256(0));
        assertEq(USDC.balanceOf(TREASURY), treasuryBefore);
        (, , , , , , , , , , , , , MADBountyCore.State st, ) = LIVE.bounties(id);
        assertEq(uint8(st), uint8(MADBountyCore.State.Cancelled));
    }

    /// The bond gate works against the LIVE core, unmodified (ERC-1271 claimAuthorizer).
    function test_live_bondGate_blocksUnbonded() public {
        BondGate gate = new BondGate(LIVE, USDC, 50e6);
        address agent = makeAddr("agent");
        deal(address(USDC), agent, 500e6);
        _approve(agent, address(LIVE));

        MADBountyCore.Params memory p = _p(100e6, 2e6);
        p.claimAuthorizer = address(gate);
        vm.prank(agent);
        uint256 id = LIVE.post(p);

        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = abi.encode(worker, id, dl);
        vm.expectRevert(MADBountyCore.BadSig.selector);
        vm.prank(worker);
        LIVE.claim(id, dl, sig);

        deal(address(USDC), worker, 100e6);
        _approve(worker, address(gate));
        _approve(worker, address(LIVE));
        vm.prank(worker); gate.bond(50e6);
        vm.prank(worker);
        LIVE.claim(id, dl, sig);
        assertEq(gate.bonded(worker), 50e6);
        (, , , address w, , , , , , , , , , , ) = LIVE.bounties(id);
        assertEq(w, worker);
    }
}
