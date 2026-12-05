// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Local (no RPC) dry run of script/DeployV2Mainnet.s.sol: chainid set to Base mainnet, a USDC stand-in etched at
/// the pinned Circle address, the Arachnid CREATE2 factory and STOP-byte Uniswap V3 stand-ins etched at their
/// mainnet addresses, then the real script runs end to end (every post-deploy assert included) with a Genesis
/// STUB standing in for lane B1's Genesis (same 5-arg constructor; deploys a 100M token + a burner placeholder).
/// Does not import Genesis.sol: the stub replaces only the creation code via the script's virtual hook.

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {MockUSDC} from "../MADBountyCore.t.sol";
import {DeployV2Mainnet, IGenesisDeploy} from "../../script/DeployV2Mainnet.s.sol";
import {FeeRouter} from "../../src/v2/FeeRouter.sol";
import {MADBountyCoreV2} from "../../src/v2/MADBountyCoreV2.sol";
import {PanelVerifierV2} from "../../periphery/src/v2/PanelVerifierV2.sol";

/// TEST ONLY. 100M supply minted to the deploying Genesis stub.
contract MADTokenStub is ERC20, ERC20Burnable {
    constructor() ERC20("MAD (stub)", "MAD") {
        _mint(msg.sender, 100_000_000e18);
    }
}

/// TEST ONLY. Placeholder for BuybackBurner.
contract BuybackBurnerStub {
    address public immutable genesis;

    constructor(address genesis_) {
        genesis = genesis_;
    }
}

/// TEST ONLY. Genesis stand-in with the frozen constructor signature
/// Genesis(router, treasury, uniV3Factory, positionManager, swapRouter).
contract GenesisStub is IGenesisDeploy {
    address public immutable token;
    address public immutable burner;
    address public immutable router;
    address public immutable treasury;
    address public immutable uniV3Factory;
    address public immutable positionManager;
    address public immutable swapRouter;

    constructor(address router_, address treasury_, address uniV3Factory_, address positionManager_, address swapRouter_) {
        router = router_;
        treasury = treasury_;
        uniV3Factory = uniV3Factory_;
        positionManager = positionManager_;
        swapRouter = swapRouter_;
        token = address(new MADTokenStub());
        burner = address(new BuybackBurnerStub(address(this)));
    }
}

/// The real script with only the Genesis creation code swapped for the stub.
contract DeployV2MainnetHarness is DeployV2Mainnet {
    function genesisCreationCode() public pure override returns (bytes memory) {
        return type(GenesisStub).creationCode;
    }
}

contract DeployV2MainnetTest is Test {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant TREASURY = 0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409;
    address constant FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address constant UNI_V3_FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address constant UNI_V3_POSM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address constant UNI_V3_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    // runtime of the Arachnid deterministic-deployment proxy (same bytes on Base mainnet)
    bytes constant FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    DeployV2MainnetHarness script;
    DeployV2Mainnet.Deployed d;

    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address referrer = makeAddr("referrer");
    uint256 vk = 0xA11CE;

    function setUp() public {
        vm.chainId(8453);
        vm.warp(1_800_000_000);
        vm.etch(USDC, address(new MockUSDC()).code);
        if (FACTORY.code.length == 0) vm.etch(FACTORY, FACTORY_CODE);
        vm.etch(UNI_V3_FACTORY, hex"00");
        vm.etch(UNI_V3_POSM, hex"00");
        vm.etch(UNI_V3_ROUTER, hex"00");
        script = new DeployV2MainnetHarness();
        d = script.run();
    }

    function test_mainnet_constantsPinned() public view {
        assertEq(script.CHAIN_ID(), 8453);
        assertEq(script.USDC(), USDC);
        assertEq(script.TREASURY(), TREASURY);
        assertEq(script.UNI_V3_FACTORY(), UNI_V3_FACTORY);
        assertEq(script.UNI_V3_POSM(), UNI_V3_POSM);
        assertEq(script.UNI_V3_ROUTER(), UNI_V3_ROUTER);
        assertEq(script.MANUAL_URI(), "https://madbounty.org/manual/v2.txt");
        assertEq(script.SALT_GENESIS(), keccak256("MADBounty.v2.mainnet.genesis.1"));
    }

    function test_mainnet_addressesAndWiring() public {
        FeeRouter r = FeeRouter(d.router);
        MADBountyCoreV2 c = MADBountyCoreV2(d.core);
        assertEq(d.genesis, script.predictGenesis(d.router), "genesis at CREATE2 prediction");
        assertEq(r.sink(), d.genesis, "sink prediction matched");
        assertEq(IGenesisDeploy(r.sink()).token(), d.mad, "sink.token == mad");
        assertEq(IGenesisDeploy(d.genesis).burner(), d.burner);
        assertEq(r.core(), d.core);
        assertEq(address(c.usdc()), USDC);
        assertEq(c.manualHash(), script.MANUAL_HASH());
        assertEq(c.mad(), d.mad);
        assertEq(ERC20(d.mad).totalSupply(), 100_000_000e18);
        assertEq(ERC20(d.mad).balanceOf(d.genesis), 100_000_000e18, "all MAD in genesis");
        GenesisStub g = GenesisStub(d.genesis);
        assertEq(g.router(), d.router, "genesis ctor arg router");
        assertEq(g.treasury(), TREASURY);
        assertEq(g.uniV3Factory(), UNI_V3_FACTORY);
        assertEq(g.positionManager(), UNI_V3_POSM);
        assertEq(g.swapRouter(), UNI_V3_ROUTER);
        assertLe(d.core.code.length, 24_576, "EIP-170");
        emit log_named_uint("core runtime bytes", d.core.code.length);
    }

    function test_mainnet_chainGuard() public {
        DeployV2MainnetHarness s2 = new DeployV2MainnetHarness();
        vm.chainId(84532);
        vm.expectRevert(bytes("not Base mainnet"));
        s2.run();
    }

    function test_mainnet_deployerHasNoPowerLeft() public {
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
        if (c.unbookedFee(id) != 0) c.bookFee(id);
        assertEq(r.referralOwed(referrer), 0.05e6, "10% referral");
        assertEq(r.reserve(), 0.45e6, "reserve");
    }

    function test_smoke_madBounty_feeBurns() public {
        MADBountyCoreV2 c = MADBountyCoreV2(d.core);
        ERC20 t = ERC20(d.mad);
        address v = vm.addr(vk);
        // fund from the genesis stub's supply (the real Genesis distributes via claim/run; out of scope here)
        vm.prank(d.genesis); t.transfer(agent, 10_000e18);
        vm.prank(d.genesis); t.transfer(worker, 10_000e18);
        vm.prank(agent); t.approve(d.core, type(uint256).max);
        vm.prank(worker); t.approve(d.core, type(uint256).max);
        uint256 supply0 = t.totalSupply();
        vm.prank(agent);
        uint256 id = c.post(_p(v, 1_000e18, MADBountyCoreV2.Asset.MAD, address(0), ""));
        vm.prank(worker); c.claim(id, 0, "");
        vm.prank(worker); c.submit(id, keccak256("ev"));
        vm.prank(v); c.settle(id, true, bytes32(0));
        assertEq(supply0 - t.totalSupply(), 50e18, "5% MAD fee burned from supply");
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

/// Verifies that the CREATE2 prediction using the REAL Genesis creation code matches the actual
/// deployed address. This is the critical check the stub-based dry-run cannot do.
import {Genesis} from "../../src/v2/token/Genesis.sol";

contract DeployV2MainnetRealGenesisTest is Test {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address constant UNI_V3_FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address constant UNI_V3_POSM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1;
    address constant UNI_V3_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    bytes constant FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    function test_realGenesis_predictMatchesDeployed() public {
        vm.chainId(8453);
        vm.warp(1_800_000_000);
        vm.etch(USDC, address(new MockUSDC()).code);
        if (FACTORY.code.length == 0) vm.etch(FACTORY, FACTORY_CODE);
        vm.etch(UNI_V3_FACTORY, hex"00");
        vm.etch(UNI_V3_POSM, hex"00");
        vm.etch(UNI_V3_ROUTER, hex"00");
        // Real script — vm.getCode loads the actual Genesis artifact (no stub override)
        DeployV2Mainnet realScript = new DeployV2Mainnet();
        DeployV2Mainnet.Deployed memory d = realScript.run();
        // CREATE2 prediction must match the deployed address
        assertEq(d.genesis, realScript.predictGenesis(d.router), "real Genesis: prediction matches");
        // 100M minted to Genesis by its constructor
        assertEq(ERC20(d.mad).totalSupply(), 100_000_000e18, "real: totalSupply");
        assertEq(ERC20(d.mad).balanceOf(d.genesis), 100_000_000e18, "real: all MAD in genesis");
        // setMad wiring
        assertEq(MADBountyCoreV2(d.core).mad(), d.mad, "real: core.mad wired");
        // initcode stays under EIP-3860
        assertLt(realScript.genesisInitcode(d.router).length, 49_152, "real: initcode < 49152");
    }
}
