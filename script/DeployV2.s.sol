// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {FeeRouter} from "../src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "../src/v2/MADBountyCoreV2.sol";
import {PanelVerifierV2} from "../periphery/src/v2/PanelVerifierV2.sol";
import {OnchainCheckVerifierV2} from "../periphery/src/v2/OnchainCheckVerifierV2.sol";
import {HashRevealVerifierV2} from "../periphery/src/v2/HashRevealVerifierV2.sol";
import {MADReceiptsV2} from "../periphery/src/v2/MADReceiptsV2.sol";

/// @notice TESTNET ONLY. Stand-in MAD token for the Base Sepolia v2 sweep (MAD-asset bounties, MAD fee burn).
///         No owner; anyone may draw from the faucet. It has no value and is never the real token
///         (the real token is minted by Genesis, which stays spec-only in v2 — docs/V2-BUILD-PROMPT.md §1).
contract MADTestToken is ERC20, ERC20Burnable {
    uint256 public constant FAUCET_AMOUNT = 10_000e18;

    constructor() ERC20("MAD Test Token (Base Sepolia, no value)", "tMAD") {}

    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
    }
}

/// @notice TESTNET ONLY. Stand-in for the Genesis sink. FeeRouter takes the sink as an immutable constructor
///         argument (V2-SPEC G-2), and `core.setMad` only accepts `IGenesis(router.sink()).token()`. This stub is
///         deployed at its CREATE2-predicted address and only reports the test token; it never calls
///         `launch`/`pullBuyback`, so testnet reserve stays in the router until `sunset()` (router deploy + 730d).
contract SepoliaGenesisStub {
    address public immutable token;

    constructor(address token_) {
        token = token_;
    }
}

/// @title DeployV2 — MAD Bounty v2 on Base Sepolia (Phase 6).
/// @notice Every parameter is a pinned constant (no env). Chain guard: 84532 only.
///         Order (deployer = broadcaster):
///           1. tMAD test token    CREATE2 via the deterministic factory (address independent of the deployer)
///           2. Genesis stub       CREATE2 (constructor arg = tMAD), address PREDICTED before the router exists
///           3. FeeRouter(USDC, ops=TREASURY, team=[TREASURY], sink=predicted stub)      CREATE
///           4. MADBountyCoreV2(USDC, router, feeAdmin=TREASURY, MANUAL_URI, MANUAL_HASH) CREATE
///           5. router.setCore(core)  — consumes the deployer's only router power
///           6. core.setMad(tMAD)     — consumes the deployer's only core power (checked via stub.token())
///           7. Panel / OnchainCheck / HashReveal adapters + MADReceiptsV2            CREATE
///         Post-deploy asserts check every wiring and that the deployer holds no remaining power.
/// Local dry run without any RPC: `forge test --match-path test/v2/DeployV2.t.sol` (etches a USDC stand-in at the
///   pinned address under chainid 84532 and runs this script end to end, including every post-deploy assert).
///   A plain `forge script` with no --rpc-url fails the USDC-code guard by design.
/// Broadcast (Phase 6, NOT done by this file's author):
///   forge script script/DeployV2.s.sol --rpc-url https://sepolia.base.org \
///     --private-key "$(cat ~/.secrets/madb-testnet-deployer3.key)" --broadcast
///   then Sourcify-verify each address and write deployments/base-sepolia-v2.json
///   (`python3 deployments/e2e_v2.py from-broadcast` builds it from broadcast/DeployV2.s.sol/84532/run-latest.json).
contract DeployV2 is Script {
    uint256 public constant CHAIN_ID = 84532; // Base Sepolia
    address public constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e; // Circle test USDC, Base Sepolia
    address public constant TREASURY = 0x4a1447FC0466cECFCa2966E1116204E7906B5aF7; // ops + feeAdmin (G-2)
    address public constant DETERMINISTIC_FACTORY = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    /// Testnet manual pin: the canonical spec at the size-optimised build commit (site/manual/v2.txt is Phase 7).
    /// sha256 of docs/V2-SPEC.md at 43bd730. MAINNET MUST re-pin to the frozen site/manual/v2.txt.
    string public constant MANUAL_URI =
        "https://github.com/mad-bounty/mad-bounty/blob/43bd730fad8bc1c58abc1dfafdc0f70229d68c43/docs/V2-SPEC.md";
    bytes32 public constant MANUAL_HASH = 0x66fe71c2f70b3241ad612367550749f5b29615f669b75f686fcfd8b9c9976bba;

    bytes32 public constant SALT_TMAD = keccak256("MADBounty.v2.base-sepolia.tMAD.1");
    bytes32 public constant SALT_SINK = keccak256("MADBounty.v2.base-sepolia.genesis-stub.1");

    uint256 public constant EIP170_LIMIT = 24_576;

    struct Deployed {
        address deployer;
        address tmad;
        address sink;
        address router;
        address core;
        address vaultImpl;
        address panel;
        address onchainCheck;
        address hashReveal;
        address receipts;
    }

    function predictTMad() public pure returns (address) {
        return _create2Addr(SALT_TMAD, keccak256(type(MADTestToken).creationCode));
    }

    function predictSink() public pure returns (address) {
        return _create2Addr(SALT_SINK, keccak256(abi.encodePacked(type(SepoliaGenesisStub).creationCode,
            abi.encode(predictTMad()))));
    }

    function run() external returns (Deployed memory d) {
        require(block.chainid == CHAIN_ID, "DeployV2: not Base Sepolia (84532)");
        require(USDC.code.length > 0, "DeployV2: USDC has no code");
        require(DETERMINISTIC_FACTORY.code.length > 0, "DeployV2: CREATE2 factory missing");

        address tmadP = predictTMad();
        address sinkP = predictSink();

        vm.startBroadcast();
        (, address sender,) = vm.readCallers();
        d.deployer = sender;
        uint64 n0 = vm.getNonce(sender);
        console2.log("deployer            ", sender);
        console2.log("predicted tMAD      ", tmadP);
        console2.log("predicted sink      ", sinkP);
        address routerP = vm.computeCreateAddress(sender, n0 + _create2Txs(tmadP, sinkP));
        console2.log("predicted router    ", routerP);

        // 1-2. CREATE2 (idempotent: re-running skips an already-deployed deterministic contract)
        d.tmad = _create2(SALT_TMAD, type(MADTestToken).creationCode, tmadP);
        d.sink = _create2(SALT_SINK, abi.encodePacked(type(SepoliaGenesisStub).creationCode, abi.encode(d.tmad)), sinkP);

        // 3-4. router (sink fixed forever) then core
        address[] memory team = new address[](1);
        team[0] = TREASURY;
        FeeRouter router = new FeeRouter(IERC20(USDC), TREASURY, team, d.sink);
        require(address(router) == routerP, "DeployV2: router address != prediction");
        MADBountyCoreV2 core = new MADBountyCoreV2(IERC20V2(USDC), IFeeRouterV2(address(router)), TREASURY,
            MANUAL_URI, MANUAL_HASH);

        // 5-6. one-shot wiring
        router.setCore(address(core));
        core.setMad(d.tmad);

        // 7. periphery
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

        // deterministic addresses
        require(d.tmad == predictTMad() && d.tmad.code.length > 0, "tMAD address");
        require(d.sink == predictSink() && d.sink.code.length > 0, "sink address");
        require(SepoliaGenesisStub(d.sink).token() == d.tmad, "sink.token");

        // router (G-1/G-2)
        require(address(router.usdc()) == USDC, "router.usdc");
        require(router.ops() == TREASURY, "router.ops");
        require(router.sink() == d.sink, "router.sink");
        require(router.core() == d.core, "router.core");
        require(router.deployer() == d.deployer, "router.deployer");
        require(router.isTeam(TREASURY), "router.team");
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
        require(core.feeAdmin() != d.router, "router holds fee role");
        require(core.deployer() == d.deployer, "core.deployer");
        require(core.mad() == d.tmad, "core.mad");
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

        // periphery bound to this core (C8)
        require(address(PanelVerifierV2(d.panel).core()) == d.core, "panel.core");
        require(address(OnchainCheckVerifierV2(d.onchainCheck).core()) == d.core, "onchainCheck.core");
        require(address(HashRevealVerifierV2(d.hashReveal).core()) == d.core, "hashReveal.core");
        require(address(MADReceiptsV2(d.receipts).core()) == d.core, "receipts.core");
    }

    function _log(Deployed memory d) internal pure {
        console2.log("MADTestToken (tMAD) ", d.tmad);
        console2.log("GenesisStub (sink)  ", d.sink);
        console2.log("FeeRouter           ", d.router);
        console2.log("MADBountyCoreV2     ", d.core);
        console2.log("BountyVaultV2 impl  ", d.vaultImpl);
        console2.log("PanelVerifierV2     ", d.panel);
        console2.log("OnchainCheckV2      ", d.onchainCheck);
        console2.log("HashRevealV2        ", d.hashReveal);
        console2.log("MADReceiptsV2       ", d.receipts);
    }

    // ------------------------------------------------------------------ CREATE2 via the deterministic factory

    function _create2Addr(bytes32 salt, bytes32 initHash) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DETERMINISTIC_FACTORY, salt, initHash)))));
    }

    /// Calls the factory explicitly (same address in tests, local anvil and Base Sepolia).
    function _create2(bytes32 salt, bytes memory initcode, address expected) internal returns (address) {
        if (expected.code.length > 0) return expected;
        (bool ok, bytes memory ret) = DETERMINISTIC_FACTORY.call(abi.encodePacked(salt, initcode));
        require(ok && ret.length == 20, "DeployV2: CREATE2 failed");
        address a = address(bytes20(ret));
        require(a == expected, "DeployV2: CREATE2 address mismatch");
        return a;
    }

    /// Number of CREATE2 factory txs still needed (each one consumes a deployer nonce).
    function _create2Txs(address tmadP, address sinkP) internal view returns (uint64 n) {
        if (tmadP.code.length == 0) n++;
        if (sinkP.code.length == 0) n++;
    }
}
