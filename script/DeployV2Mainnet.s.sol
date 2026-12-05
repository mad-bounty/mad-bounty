// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FeeRouter} from "../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../src/v2/MADBountyCoreV2.sol";
import {PanelVerifierV2} from "../periphery/src/v2/PanelVerifierV2.sol";
import {OnchainCheckVerifierV2} from "../periphery/src/v2/OnchainCheckVerifierV2.sol";
import {HashRevealVerifierV2} from "../periphery/src/v2/HashRevealVerifierV2.sol";
import {MADReceiptsV2} from "../periphery/src/v2/MADReceiptsV2.sol";

/// @notice The slice of Genesis this script reads. Declared locally so the script compiles without
///         src/v2/token/Genesis.sol (lane B1); the Genesis creation code is loaded from its artifact at run time.
interface IGenesisDeploy {
    function token() external view returns (address);
    function burner() external view returns (address);
}

interface IERC20Supply {
    function totalSupply() external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
}

/// @title DeployV2Mainnet — MAD Bounty v2 + MAD token on Base mainnet (8453).
/// @notice Every parameter is a pinned constant (no env). Chain guard: 8453 only.
///         Order (deployer = broadcaster, n0 = deployer nonce at start; docs/token/GENESIS-DESIGN.md):
///           0. predict router = CREATE(deployer, n0)  (no CREATE2 tx precedes it)
///              predict Genesis = CREATE2(factory, SALT_GENESIS, Genesis.creationCode ++
///                abi.encode(routerP, TREASURY, UNI_V3_FACTORY, UNI_V3_POSM, UNI_V3_ROUTER))
///           1. FeeRouter(USDC, ops=TREASURY, team=[TREASURY], sink=genesisP)            CREATE  (n0)
///           2. MADBountyCoreV2(USDC, router, feeAdmin=TREASURY, MANUAL_URI, MANUAL_HASH)  CREATE  (n0+1)
///           3. router.setCore(core)  — consumes the deployer's only router power          (n0+2)
///           4. Genesis via the deterministic factory; its constructor deploys MADToken (100M minted to
///              Genesis) and BuybackBurner                                                CREATE2 (n0+3)
///           5. core.setMad(genesis.token()) — consumes the deployer's only core power      (n0+4)
///           6. Panel / OnchainCheck / HashReveal adapters + MADReceiptsV2                 CREATE
///         Post-deploy asserts check every wiring, the token supply, and that the deployer holds no power.
/// Local dry run without any RPC: `forge test --match-path 'test/v2/DeployV2Mainnet*'` (etches USDC, the
///   CREATE2 factory and Uniswap stand-ins under chainid 8453 and runs this script with a Genesis stub).
/// Broadcast (NOT done by this file's author; needs Stephen's sign-off and Genesis built in out/):
///   forge build && forge script script/DeployV2Mainnet.s.sol --rpc-url <base-mainnet-rpc> \
///     --private-key "$(cat ~/.secrets/<one-time-deployer>.key)" --broadcast
contract DeployV2Mainnet is Script {
    uint256 public constant CHAIN_ID = 8453; // Base mainnet
    address public constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913; // Circle USDC, Base
    address public constant TREASURY = 0xF5eD3C441e0F9C17A5b0b39e910e939Be3c45409; // Safe (1-of-1 now, second signer can be added post-deploy): ops + feeAdmin + team (G-2)
    address public constant DETERMINISTIC_FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address public constant UNI_V3_FACTORY = 0x33128a8fC17869897dcE68Ed026d694621f6FDfD;
    address public constant UNI_V3_POSM = 0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1; // NonfungiblePositionManager
    address public constant UNI_V3_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481; // SwapRouter02

    /// Frozen manual: release/manual/v2.txt (rendered from docs/V2-SPEC.md by release/render_manual.py).
    string public constant MANUAL_URI = "https://madbounty.org/manual/v2.txt";
    /// sha256(release/manual/v2.txt)
    bytes32 public constant MANUAL_HASH = 0x8be631b4a3931ca19a2100eff20d01bb8c45ee40d5023b88fb4ffc5b32603464;

    bytes32 public constant SALT_GENESIS = keccak256("MADBounty.v2.mainnet.genesis.1");
    string public constant GENESIS_ARTIFACT = "Genesis.sol:Genesis";

    uint256 public constant MAD_SUPPLY = 100_000_000e18;
    uint256 public constant EIP170_LIMIT = 24_576;
    uint256 public constant EIP3860_LIMIT = 49_152;

    struct Deployed {
        address deployer;
        address router;
        address core;
        address vaultImpl;
        address genesis;
        address mad;
        address burner;
        address panel;
        address onchainCheck;
        address hashReveal;
        address receipts;
    }

    /// Genesis creation code (no constructor args). Read from the compiled artifact so this script does not
    /// import Genesis.sol; the dry-run test overrides it with a stub.
    function genesisCreationCode() public view virtual returns (bytes memory) {
        return vm.getCode(GENESIS_ARTIFACT);
    }

    function genesisInitcode(address router) public view returns (bytes memory) {
        return abi.encodePacked(genesisCreationCode(),
            abi.encode(router, TREASURY, UNI_V3_FACTORY, UNI_V3_POSM, UNI_V3_ROUTER));
    }

    function predictGenesis(address router) public view returns (address) {
        return _create2Addr(SALT_GENESIS, keccak256(genesisInitcode(router)));
    }

    function run() external returns (Deployed memory d) {
        require(block.chainid == CHAIN_ID, "not Base mainnet");
        require(USDC.code.length > 0, "DeployV2Mainnet: USDC has no code");
        require(DETERMINISTIC_FACTORY.code.length > 0, "DeployV2Mainnet: CREATE2 factory missing");
        require(UNI_V3_FACTORY.code.length > 0 && UNI_V3_POSM.code.length > 0 && UNI_V3_ROUTER.code.length > 0,
            "DeployV2Mainnet: Uniswap V3 missing");
        require(genesisCreationCode().length > 0, "DeployV2Mainnet: Genesis creation code empty");

        vm.startBroadcast();
        (, address sender,) = vm.readCallers();
        d.deployer = sender;
        uint64 n0 = vm.getNonce(sender);
        address routerP = vm.computeCreateAddress(sender, n0); // router is the first tx
        bytes memory gInit = genesisInitcode(routerP);
        require(gInit.length <= EIP3860_LIMIT, "DeployV2Mainnet: Genesis initcode > EIP-3860");
        address genesisP = _create2Addr(SALT_GENESIS, keccak256(gInit));
        require(genesisP.code.length == 0, "DeployV2Mainnet: Genesis already deployed");
        console2.log("deployer            ", sender);
        console2.log("predicted router    ", routerP);
        console2.log("predicted Genesis   ", genesisP);

        // 1-2. router (sink fixed forever to the predicted Genesis) then core
        address[] memory team = new address[](1);
        team[0] = TREASURY;
        FeeRouter router = new FeeRouter(IERC20(USDC), TREASURY, team, genesisP);
        require(address(router) == routerP, "DeployV2Mainnet: router address != prediction");
        MADBountyCoreV2 core = new MADBountyCoreV2(IERC20V2(USDC), IFeeRouterV2(address(router)), TREASURY,
            MANUAL_URI, MANUAL_HASH);

        // 3. one-shot router wiring
        router.setCore(address(core));

        // 4. Genesis (deploys MADToken + BuybackBurner in its constructor)
        d.genesis = _create2(SALT_GENESIS, gInit, genesisP);
        d.mad = IGenesisDeploy(d.genesis).token();
        d.burner = IGenesisDeploy(d.genesis).burner();

        // 5. one-shot core wiring (core checks IGenesisToken(router.sink()).token() == mad)
        core.setMad(d.mad);

        // 6. periphery
        d.panel = address(new PanelVerifierV2(core));
        d.onchainCheck = address(new OnchainCheckVerifierV2(core));
        d.hashReveal = address(new HashRevealVerifierV2(core));
        d.receipts = address(new MADReceiptsV2(core));
        vm.stopBroadcast();

        d.router = address(router);
        d.core = address(core);
        d.vaultImpl = core.vaultImpl();
        _assertDeployment(d);
        _log(d);
    }

    // ------------------------------------------------------------------ post-deploy asserts

    function _assertDeployment(Deployed memory d) internal view {
        FeeRouter router = FeeRouter(d.router);
        MADBountyCoreV2 core = MADBountyCoreV2(d.core);

        // Genesis + token
        require(d.genesis == predictGenesis(d.router) && d.genesis.code.length > 0, "genesis address");
        require(router.sink() == d.genesis, "router.sink != genesis (prediction mismatch)");
        require(IGenesisDeploy(router.sink()).token() == d.mad, "sink.token != mad");
        require(d.mad != address(0) && d.mad.code.length > 0, "mad code");
        require(d.burner != address(0) && d.burner.code.length > 0, "burner code");
        require(IERC20Supply(d.mad).totalSupply() == MAD_SUPPLY, "mad.totalSupply");
        require(IERC20Supply(d.mad).balanceOf(d.genesis) == MAD_SUPPLY, "mad not all in genesis");

        // router (G-1/G-2)
        require(address(router.usdc()) == USDC, "router.usdc");
        require(router.ops() == TREASURY, "router.ops");
        require(router.core() == d.core, "router.core");
        require(router.deployer() == d.deployer, "router.deployer");
        require(router.isTeam(TREASURY) && !router.isTeam(d.deployer), "router.team");
        require(!router.launched() && !router.sunsetted(), "router phase");
        require(router.SUNSET_AT() > block.timestamp + 729 days, "router.SUNSET_AT");
        require(router.REF_BPS() == 1_000 && router.OPS_BPS() == 3_000 && router.P0() == 2_000, "router constants");
        require(router.LP_TARGET() == 10_000e6 && router.ALLOC_CAP() == 10_000_000e18, "router caps");
        require(router.SUNSET_DELAY() == 730 days, "router sunset delay");
        require(router.reserve() == 0 && router.opsOwed() == 0 && router.payablesTotal() == 0, "router empty");

        // core (C2, C10, G-2, G-3, §12.8)
        require(address(core.usdc()) == USDC, "core.usdc");
        require(address(core.router()) == d.router, "core.router");
        require(core.feeAdmin() == TREASURY, "core.feeAdmin");
        require(core.deployer() == d.deployer, "core.deployer");
        require(core.mad() == d.mad, "core.mad");
        require(core.feeBps() == 500 && core.MAX_FEE_BPS() == 500, "core fee");
        require(core.MIN_DEPOSIT_BPS() == 1_000, "core deposit floor");
        require(core.MIN_REWARD() == 1e6 && core.MAX_REWARD() == 1_000e6, "core USDC caps");
        require(core.MAX_REWARD_MAD() == 500_000e18 && core.MIN_REWARD_MAD() == 500e18, "core MAD caps");
        require(core.MAX_REVISIONS() == 3 && core.MAX_BATCH() == 150 && core.ROUTER_GAS() == 200_000, "core limits");
        require(core.manualHash() == MANUAL_HASH, "core.manualHash");
        require(keccak256(bytes(core.manualURI())) == keccak256(bytes(MANUAL_URI)), "core.manualURI");
        require(keccak256(bytes(core.NAME())) == keccak256("MAD Bounty"), "core.NAME");
        require(keccak256(bytes(core.VERSION())) == keccak256("2.0.0"), "core.VERSION");
        require(core.nextId() == 1 && core.nextParentId() == 1 && core.unbookedFeeTotal() == 0, "core fresh");
        require(d.core.code.length <= EIP170_LIMIT, "core runtime > EIP-170");
        require(d.vaultImpl.code.length > 0, "vaultImpl");

        // deployer power fully consumed: setCore/setMad are one-shot and both are set; no other role
        require(router.core() != address(0) && core.mad() != address(0), "deployer power left");
        require(core.feeAdmin() != d.deployer && router.ops() != d.deployer, "deployer holds a role");
        require(core.feeAdmin() != d.router, "router holds fee role");

        // periphery bound to this core (C8)
        require(address(PanelVerifierV2(d.panel).core()) == d.core, "panel.core");
        require(address(OnchainCheckVerifierV2(d.onchainCheck).core()) == d.core, "onchainCheck.core");
        require(address(HashRevealVerifierV2(d.hashReveal).core()) == d.core, "hashReveal.core");
        require(address(MADReceiptsV2(d.receipts).core()) == d.core, "receipts.core");
    }

    function _log(Deployed memory d) internal pure {
        console2.log("FeeRouter           ", d.router);
        console2.log("MADBountyCoreV2     ", d.core);
        console2.log("BountyVaultV2 impl  ", d.vaultImpl);
        console2.log("Genesis (sink)      ", d.genesis);
        console2.log("MADToken            ", d.mad);
        console2.log("BuybackBurner       ", d.burner);
        console2.log("PanelVerifierV2     ", d.panel);
        console2.log("OnchainCheckV2      ", d.onchainCheck);
        console2.log("HashRevealV2        ", d.hashReveal);
        console2.log("MADReceiptsV2       ", d.receipts);
    }

    // ------------------------------------------------------------------ CREATE2 via the deterministic factory

    function _create2Addr(bytes32 salt, bytes32 initHash) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DETERMINISTIC_FACTORY, salt, initHash)))));
    }

    function _create2(bytes32 salt, bytes memory initcode, address expected) internal returns (address) {
        (bool ok, bytes memory ret) = DETERMINISTIC_FACTORY.call(abi.encodePacked(salt, initcode));
        require(ok && ret.length == 20, "DeployV2Mainnet: CREATE2 failed");
        address a = address(bytes20(ret));
        require(a == expected, "DeployV2Mainnet: CREATE2 address mismatch");
        return a;
    }
}
