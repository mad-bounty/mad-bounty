// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Local (no RPC) dry run of script/DeployV2.s.sol: chainid set to Base Sepolia, a USDC stand-in etched at the
/// pinned Circle address, then the real script runs end to end including every post-deploy assert. Followed by
/// smoke paths on the deployed graph (USDC accept → router booking, MAD bounty → fee burned, Panel config).

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../MADBountyCore.t.sol";
import {DeployV2, MADTestToken, SepoliaGenesisStub} from "../../script/DeployV2.s.sol";
import {FeeRouter} from "../../src/v2/FeeRouter.sol";
import {MADBountyCoreV2} from "../../src/v2/MADBountyCoreV2.sol";
import {PanelVerifierV2} from "../../periphery/src/v2/PanelVerifierV2.sol";

contract DeployV2Test is Test {
    address constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address constant TREASURY = 0x4a1447FC0466cECFCa2966E1116204E7906B5aF7;
    address constant FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    // runtime of the Arachnid deterministic-deployment proxy (same bytes on Base Sepolia)
    bytes constant FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    DeployV2 script;
    DeployV2.Deployed d;

    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address referrer = makeAddr("referrer");
    uint256 vk = 0xA11CE;

    function setUp() public {
        vm.chainId(84532);
        vm.warp(1_800_000_000);
        vm.etch(USDC, address(new MockUSDC()).code);
        if (FACTORY.code.length == 0) vm.etch(FACTORY, FACTORY_CODE);
        script = new DeployV2();
        d = script.run();
    }

    function test_deploy_addressesAndWiring() public {
        assertEq(d.tmad, script.predictTMad(), "tMAD at CREATE2 prediction");
        assertEq(d.sink, script.predictSink(), "sink at CREATE2 prediction");
        FeeRouter r = FeeRouter(d.router);
        MADBountyCoreV2 c = MADBountyCoreV2(d.core);
        assertEq(r.sink(), d.sink);
        assertEq(r.core(), d.core);
        assertEq(c.mad(), d.tmad);
        assertEq(SepoliaGenesisStub(d.sink).token(), d.tmad);
        assertLe(d.core.code.length, 24_576, "EIP-170");
        emit log_named_uint("core runtime bytes", d.core.code.length);
    }

    function test_deploy_guards() public {
        DeployV2 s2 = new DeployV2();
        vm.chainId(8453);
        vm.expectRevert(bytes("DeployV2: not Base Sepolia (84532)"));
        s2.run();
    }

    function test_deploy_deployerHasNoPowerLeft() public {
        vm.startPrank(d.deployer);
        vm.expectRevert(FeeRouter.AlreadySet.selector);
        FeeRouter(d.router).setCore(address(1));
        vm.expectRevert(MADBountyCoreV2.BadState.selector);
        MADBountyCoreV2(d.core).setMad(address(1));
        vm.expectRevert(MADBountyCoreV2.NotAllowed.selector);
        MADBountyCoreV2(d.core).lowerFee(100);
        vm.stopPrank();
    }

    function _p(address verifier, uint96 r, MADBountyCoreV2.Asset a, address ref, bytes memory init)
        internal view returns (MADBountyCoreV2.Params memory)
    {
        return MADBountyCoreV2.Params({verifier: verifier, claimAuthorizer: address(0), reward: r, deposit: r / 10,
            workWindow: 3600, reviewWindow: 43200, openUntil: uint64(block.timestamp + 1 days), specHash: bytes32(uint256(1)),
            encKey: "", verifierInit: init, asset: a, funder: address(0), referrer: ref, parentId: 0});
    }

    function test_smoke_usdcAccept_routesFee_and_referral() public {
        MADBountyCoreV2 c = MADBountyCoreV2(d.core);
        FeeRouter r = FeeRouter(d.router);
        address v = vm.addr(vk);
        MockUSDC(USDC).mint(agent, 10e6);
        MockUSDC(USDC).mint(worker, 1e6);
        vm.prank(agent); MockUSDC(USDC).approve(d.core, type(uint256).max);
        vm.prank(worker); MockUSDC(USDC).approve(d.core, type(uint256).max);
        vm.prank(agent);
        uint256 id = c.post(_p(v, 10e6, MADBountyCoreV2.Asset.USDC, referrer, ""));
        vm.prank(worker); c.claim(id, 0, "");
        vm.prank(worker); c.submit(id, keccak256("ev"));
        vm.prank(v); c.settle(id, true, bytes32(0));
        assertEq(uint8(c.stateOf(id)), uint8(MADBountyCoreV2.State.Paid));
        assertEq(MockUSDC(USDC).balanceOf(worker), 10e6 - 0.5e6 + 1e6, "worker R-fee+D");
        assertEq(MockUSDC(USDC).balanceOf(d.router), 0.5e6, "fee at router");
        // booked (warm or via bookFee if the capped hook missed)
        if (c.unbookedFee(id) != 0) c.bookFee(id);
        assertEq(r.referralOwed(referrer), 0.05e6, "10% referral");
        assertEq(r.reserve(), 0.45e6, "reserve");
        vm.prank(referrer); r.claimReferral();
        assertEq(MockUSDC(USDC).balanceOf(referrer), 0.05e6);
    }

    function test_smoke_madBounty_feeBurns() public {
        MADBountyCoreV2 c = MADBountyCoreV2(d.core);
        MADTestToken t = MADTestToken(d.tmad);
        address v = vm.addr(vk);
        vm.prank(agent); t.faucet();
        vm.prank(worker); t.faucet();
        vm.prank(agent); t.approve(d.core, type(uint256).max);
        vm.prank(worker); t.approve(d.core, type(uint256).max);
        uint256 supply0 = t.totalSupply();
        vm.prank(agent);
        uint256 id = c.post(_p(v, 1_000e18, MADBountyCoreV2.Asset.MAD, address(0), ""));
        vm.prank(worker); c.claim(id, 0, "");
        vm.prank(worker); c.submit(id, keccak256("ev"));
        vm.prank(v); c.settle(id, true, bytes32(0));
        assertEq(supply0 - t.totalSupply(), 50e18, "5% MAD fee burned from supply");
        assertEq(t.balanceOf(worker), 10_000e18 - 100e18 + 1_000e18 - 50e18 + 100e18);
    }

    function test_smoke_panelAdapterAcceptsConfig() public {
        MADBountyCoreV2 c = MADBountyCoreV2(d.core);
        MockUSDC(USDC).mint(agent, 1e6);
        vm.prank(agent); MockUSDC(USDC).approve(d.core, type(uint256).max);
        address[] memory s = new address[](1);
        s[0] = vm.addr(vk);
        vm.prank(agent);
        uint256 id = c.post(_p(d.panel, 1e6, MADBountyCoreV2.Asset.USDC, address(0),
            abi.encode(s, uint8(1), new address[](0), uint32(0))));
        assertTrue(PanelVerifierV2(d.panel).isConfigured(id));
    }
}
