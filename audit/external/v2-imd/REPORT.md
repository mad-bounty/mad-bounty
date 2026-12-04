# Audit report

> Scope: 7 v2 Solidity files (~1,730 lines)
> Points to audit/external/v2-SCOPE.md and docs/V2-SPEC.md in the repo
> Lists the 7 priority areas from the external brief (fund conservation, failed-push recovery, router hook isolation, EIP-712 signatures, AUD-2 fix verification, batches, sunset)
> Marks v1, TypeScript, and test contracts as out of scope
> Notes AUD-2 and AUD-9 as already known

| | |
|---|---|
| Repository | https://github.com/mad-bounty/mad-bounty.git |
| Commit | `7d43eae6c018e93d395fd1c3a5fe4213c1823231` |
| Job | `998c1b48-ca26-46fc-90f4-0b72a997b9d4` |
| Judged | 2026-12-04 14:04 UTC |
| Findings | 1 medium · 5 low |

Four agents audited the code as it is at `7d43eae`, each in one area (math, permissions, economics, control flow),
and a judge reproduced, merged and ranked what they found, then read the code once more itself. Nothing in the repository was changed or deployed.

## Findings

### 1. Medium: OnchainCheckVerifierV2.rejectUnmet: LowGas floor is taken before c.data is loaded from storage, so a caller-chosen gas limit starves a passing check and rejects it (R + D burn)

`periphery/src/v2/OnchainCheckVerifierV2.sol:97`

```
if (gasleft() < CHECK_GAS * 64 / 63 + 30_000) revert LowGas();
```

Merged from audit_flow, audit_permissions, audit_math, audit_economics (four reports of the same defect). The floor at line 97 is meant to guarantee the staticcall in check() (line 77, `c.target.staticcall{gas: CHECK_GAS}(c.data)`) receives the full CHECK_GAS = 1,000,000 (NatSpec 'r3 F-2, 63/64 starvation'). But check() copies c.data from storage AFTER the floor; data may be MAX_DATA = 4096 bytes = 129 cold slots (~271k gas) plus the cold target account, while the floor allows only 30,000 for that. With gas just above the floor, EIP-150 caps the forwarded gas at 63/64 of ~775-940k instead of 1M. A check needing more than the capped amount (but < CHECK_GAS, so check()/resolve() pass with ample gas) runs out of gas, check() returns false, CheckPasses is skipped, and the retained 1/64 (~15k) suffices for the event and core.settle(id,false,NOTE_UNMET) because the core and bounty slots were warmed by getBounty. The adapter has no reverse path, so after the 24h cooling finalizeReject burns R and D. Permissionless, zero capital. Preconditions: a check costing roughly >0.9M gas with data of ~1 KB or more, and no resolve() before submittedAt + checkWindow. Fix (keeps behaviour): load the config/data into memory first and test gasleft() immediately before the staticcall, or after a failed staticcall require gasleft() >= CHECK_GAS/63 else revert LowGas (ERC2771Forwarder pattern); sizing the margin for MAX_DATA (~330k) also works.

**Reproduction**

Bounty with verifier = OnchainCheckVerifierV2, verifierInit = abi.encode(target, data, keccak256(abi.encode(true)), 6 hours), data = abi.encodeCall(HeavyCheck.isDone,(4000 bytes)) (4068 B <= MAX_DATA), isDone() costs ~958k gas and returns true; worker claims+submits; warp submittedAt+6h; oc.check(id) == true. Attacker calls oc.rejectUnmet{gas: 1_244_000}(id) with cold storage (vm.cool on adapter, target, core). Expected: revert LowGas or CheckPasses. Actual: succeeds, core.stateOf(id) == Rejected. Reproduced: forge test --match-path test/scratch/Proof_48ac57e80d78.t.sol -> [FAIL: rejectUnmet succeeded on a passing check] (sweep 700k..1.4M in 1k steps; the other specialist's proof Proof_3bd276c2e84d.t.sol likewise fails: 'a passing check was rejected: 1244000 != 0').

**Proof**: a Foundry test that fails on this code and passes once it is fixed.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FeeRouter} from "src/v2/FeeRouter.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "src/v2/MADBountyCoreV2.sol";
import {OnchainCheckVerifierV2} from "periphery/src/v2/OnchainCheckVerifierV2.sol";

contract ScratchUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract ScratchSink {
    function token() external pure returns (address) { return address(0); }
}

/// A legitimate check that needs most of (but less than) the adapter's documented CHECK_GAS = 1,000,000.
contract HeavyCheck {
    bool public done;
    uint256 public immutable rounds;
    constructor(uint256 r) { rounds = r; }
    function finish() external { done = true; }
    function isDone(bytes calldata) external view returns (bool) {
        bytes32 h;
        uint256 n = rounds;
        for (uint256 i; i < n; ++i) h = keccak256(abi.encode(h, i));
        return done;
    }
}

contract RejectUnmetStarveTest is Test {
    ScratchUSDC usdc;
    FeeRouter router;
    MADBountyCoreV2 core;
    OnchainCheckVerifierV2 oc;
    HeavyCheck tgt;
    address agent = makeAddr("agent");
    address worker = makeAddr("worker");
    address attacker = makeAddr("attacker");
    uint256 id;

    function setUp() public {
        usdc = new ScratchUSDC();
        router = new FeeRouter(IERC20(address(usdc)), makeAddr("ops"), new address[](0), address(new ScratchSink()));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), makeAddr("feeAdmin"),
            "ipfs://manual-v2", bytes32(0));
        router.setCore(address(core));
        oc = new OnchainCheckVerifierV2(core);
        tgt = new HeavyCheck(3500);              // ~958k gas: under the 1,000,000 cap
        usdc.mint(agent, 1_000e6); usdc.mint(worker, 1_000e6);
        vm.prank(agent); usdc.approve(address(core), type(uint256).max);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);

        // 4,068 bytes of calldata for the check: inside the adapter's MAX_DATA = 4096
        bytes memory pad = new bytes(4000);
        for (uint256 i; i < pad.length; ++i) pad[i] = 0x11;
        bytes memory data = abi.encodeCall(HeavyCheck.isDone, (pad));
        assertLe(data.length, oc.MAX_DATA());

        MADBountyCoreV2.Params memory p;
        p.verifier = address(oc);
        p.reward = 100e6;
        p.deposit = 10e6;
        p.workWindow = 1 days;
        p.reviewWindow = 1 days;
        p.openUntil = uint64(block.timestamp + 30 days);
        p.specHash = keccak256("spec");
        p.verifierInit = abi.encode(address(tgt), data, keccak256(abi.encode(true)), uint32(6 hours));
        vm.prank(agent); id = core.post(p);
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("evidence"));
        tgt.finish();                               // the worker's work makes the check true
        vm.warp(block.timestamp + 6 hours);         // rejectUnmet window opens; review deadline is 18h away
    }

    /// The check passes under the documented cap, so no caller-chosen gas limit may turn it into a reject.
    function test_passingCheckCannotBeRejectedByGasChoice() public {
        assertTrue(oc.check(id), "check passes within CHECK_GAS");
        for (uint256 g = 700_000; g <= 1_400_000; g += 1_000) {
            // a fresh transaction: nothing is warm
            vm.cool(address(oc)); vm.cool(address(tgt)); vm.cool(address(core));
            vm.prank(attacker);
            (bool ok,) = address(oc).call{gas: g}(abi.encodeCall(OnchainCheckVerifierV2.rejectUnmet, (id)));
            assertFalse(ok, "rejectUnmet succeeded on a passing check");
            assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Submitted), "passing check was rejected");
        }
        // the honest path still works
        oc.resolve(id);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Paid));
    }
}
```

### 2. Low: FeeRouter.sync() before setCore sweeps a delivered-but-unbooked fee into reserve; bookFee then reverts Unbacked and launch()/sunset() revert PendingFees

`src/v2/FeeRouter.sol:168`

```
if (core.code.length != 0) {
```

Merged from audit_permissions and audit_economics. script/DeployV2.s.sol deploys router, then core, then calls router.setCore(core) as a separate transaction. In that gap the core is usable; a USDC bounty paid then sends its fee to the router, onFee reverts NotCore, and the core records unbookedFee[id]/unbookedFeeTotal. sync() only excludes core.unbookedFeeTotal() when `core` has code; with core == address(0) it sweeps that USDC into reserve. After setCore, core.bookFee(id) -> onFee sees balance < opsOwed + payablesTotal + reserve + fee and reverts Unbacked, so unbookedFeeTotal never returns to 0 and _noPendingFees() makes launch() and sunset() (the G-1 refund exit) revert PendingFees. Recovery requires someone donating the stranded amount to the router and calling bookFee. Anyone can trigger with a self-dealt bounty in the deploy window. Fix: make sync() a no-op (or revert) while core == address(0), and/or wire router and core atomically.

**Reproduction**

Deploy router and core, do NOT call setCore. Funder posts R=1000e6 USDC (verifier=funder), worker claims+submits, funder settle(id,true,0): core.unbookedFee(id)==50e6. Anyone calls router.sync() (reserve==50e6). Deployer calls router.setCore(core). Expected: core.bookFee(id) books the fee (allocationOf(funder)==25_000e18) and sunset() at SUNSET_AT works. Actual: core.bookFee(id) reverts Unbacked(); unbookedFeeTotal stays 50e6 so sunset()/launch() revert PendingFees. forge test --match-path test/scratch/SyncBeforeSetCore.t.sol -> [FAIL: Unbacked()].

**Proof**: a Foundry test that fails on this code and passes once it is fixed.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "src/v2/FeeRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract PUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public paused;
    function setPaused(bool p) external { paused = p; }
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { require(!paused, "paused"); balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        require(!paused, "paused"); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract RouterPendingTest is Test {
    PUSDC usdc; FeeRouter router; MADBountyCoreV2 core;
    address funder = address(0xA11CE); address worker = address(0xB0B);
    function _deploy(bool wire) internal {
        usdc = new PUSDC();
        router = new FeeRouter(IERC20(address(usdc)), address(0x0A5), new address[](0), address(0x51C));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), address(0xFEE), "ipfs://m", bytes32(uint256(1)));
        if (wire) router.setCore(address(core));
        usdc.mint(funder, 1_000_000e6); usdc.mint(worker, 1_000_000e6);
        vm.prank(funder); usdc.approve(address(core), type(uint256).max);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);
    }
    function _paidBounty(bool pauseAtSettle) internal returns (uint256 id) {
        MADBountyCoreV2.Params memory p;
        p.verifier = funder; p.reward = 1000e6; p.deposit = 100e6; p.workWindow = 1 days; p.reviewWindow = 2 days;
        p.openUntil = uint64(block.timestamp + 7 days); p.specHash = keccak256("spec"); p.asset = MADBountyCoreV2.Asset.USDC;
        vm.prank(funder); id = core.post(p);
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("e"));
        if (pauseAtSettle) usdc.setPaused(true);
        vm.prank(funder); core.settle(id, true, 0);
        if (pauseAtSettle) usdc.setPaused(false);
    }

    // FeeRouter.sync() before setCore sweeps an unbooked fee into reserve.
    function test_syncBeforeSetCore_bricksBookFeeAndSunset() public {
        _deploy(false);
        uint256 id = _paidBounty(false);
        assertEq(core.unbookedFee(id), 50e6);
        router.sync();
        router.setCore(address(core));
        // expected: the delivered fee is still bookable
        core.bookFee(id);
        assertEq(core.unbookedFeeTotal(), 0);
        assertEq(router.allocationOf(funder), 50e6 * 1e18 / 2000);
        vm.warp(router.SUNSET_AT());
        router.sunset();
    }

}
```

### 3. Low: Fee owed to the router after a failed push (owed[id][router]) is invisible to _noPendingFees: sunset/launch proceed and the later retryFee books it with no allocation or refund

`src/v2/FeeRouter.sol:159`

```
try IUnbookedFees(core).unbookedFeeTotal() returns (uint256 pending) {
```

From audit_economics. Review-1 F-6 added _noPendingFees() so pre-launch fees are booked before the phase changes. It reads only core.unbookedFeeTotal(). When the vault->router push fails at settlement (MADBountyCoreV2._accept line 665, `_owe(id, address(router), fee)`, e.g. USDC paused/blacklist), the fee is kept as owed[id][router] and not counted. sunset() (or launch()) then succeeds; retryFee(id) later delivers the fee and onFee books it under the new phase: after sunset the whole fee goes to opsOwed and the funder has no allocation and claimRefund reverts NothingToRefund; after launch 30% goes to ops and no MAD allocation is given. Loss: up to 5% of R in allocation/refund value per affected bounty. Fix: track a core-side total of USDC owed to the router and include it in what _noPendingFees reads.

**Reproduction**

setCore done, pre-launch. Funder posts R=1000e6 USDC, worker claims+submits; USDC transfers revert (paused) when funder calls settle(id,true,0): core.owed(id,router)==50e6, unbookedFeeTotal==0. Unpause, warp SUNSET_AT. Expected: router.sunset() reverts PendingFees. Actual: succeeds; then core.retryFee(id) leaves opsOwed==50e6, allocationOf(funder)==0, funder claimRefund reverts NothingToRefund (verified in a companion test). forge test --match-path test/scratch/OwedRouterSunset.t.sol -> [FAIL: next call did not revert as expected].

**Proof**: a Foundry test that fails on this code and passes once it is fixed.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "src/v2/FeeRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract PUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public paused;
    function setPaused(bool p) external { paused = p; }
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { require(!paused, "paused"); balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        require(!paused, "paused"); allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

contract RouterPendingTest is Test {
    PUSDC usdc; FeeRouter router; MADBountyCoreV2 core;
    address funder = address(0xA11CE); address worker = address(0xB0B);
    function _deploy(bool wire) internal {
        usdc = new PUSDC();
        router = new FeeRouter(IERC20(address(usdc)), address(0x0A5), new address[](0), address(0x51C));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), address(0xFEE), "ipfs://m", bytes32(uint256(1)));
        if (wire) router.setCore(address(core));
        usdc.mint(funder, 1_000_000e6); usdc.mint(worker, 1_000_000e6);
        vm.prank(funder); usdc.approve(address(core), type(uint256).max);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);
    }
    function _paidBounty(bool pauseAtSettle) internal returns (uint256 id) {
        MADBountyCoreV2.Params memory p;
        p.verifier = funder; p.reward = 1000e6; p.deposit = 100e6; p.workWindow = 1 days; p.reviewWindow = 2 days;
        p.openUntil = uint64(block.timestamp + 7 days); p.specHash = keccak256("spec"); p.asset = MADBountyCoreV2.Asset.USDC;
        vm.prank(funder); id = core.post(p);
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("e"));
        if (pauseAtSettle) usdc.setPaused(true);
        vm.prank(funder); core.settle(id, true, 0);
        if (pauseAtSettle) usdc.setPaused(false);
    }

    // owed[id][router] is not seen by _noPendingFees: sunset proceeds and the late fee gets no allocation.
    function test_owedRouterFee_skippedBySunset() public {
        _deploy(true);
        uint256 id = _paidBounty(true);
        assertEq(core.owed(id, address(router)), 50e6);
        assertEq(core.unbookedFeeTotal(), 0);
        vm.warp(router.SUNSET_AT());
        // expected: sunset must wait for this pre-launch fee, like any unbooked fee
        vm.expectRevert(FeeRouter.PendingFees.selector);
        router.sunset();
    }
}
```

### 4. Low: AUD-2 probe refuses ERC-1271 wallets with wrapper signatures (Coinbase Smart Wallet): isValidSignature(0, "") reverts with empty data, so post() reverts WrongCore

`src/v2/MADBountyCoreV2.sol:428`

```
if iszero(gt(returndatasize(), mul(ok, 31))) { err := wrongCore }
```

Merged from audit_flow (medium) and audit_math (medium); rated low here because no funds are at risk (post reverts) and a workaround exists (name a 1-of-1 PanelVerifierV2 with the wallet as signer). _checkVerifierCore probes isValidSignature(bytes32(0), "") with an empty signature (line 427) and treats ok=0 with no returndata as 'not a wallet'. Wallets that abi.decode a signature wrapper first revert with empty data on empty bytes. Coinbase Smart Wallet does this; its core() call succeeds with 0 bytes (fallback), so it reaches the 1271 probe and is refused, although it can call settle itself and sign for settleWithSig. The fix's own test header names Coinbase Smart Wallet as supported. Since the core is immutable, this verifier class is excluded for its lifetime. Simply accepting empty reverts would reopen AUD-2; fixing needs a design decision (positive proof such as a verifier ERC-1271 signature over the post, or document the exclusion and the Panel route in the manual and SDK).

**Reproduction**

Local: wallet with `fallback() external payable {}` and isValidSignature that does abi.decode(sig,(SignatureWrapper)); core.post(Params{verifier: wallet, ...}). Expected: posted (and settleWithSig later pays). Actual: revert WrongCore(). forge test --match-path test/scratch/Proof_9d2013feac42.t.sol -> [FAIL: WrongCore()]. On-chain (Base, chain 8453, public RPC https://mainnet.base.org): Coinbase Smart Wallet proxy 0xC7668c8ef91FEd346c6A5aE4870f7B19AD417A5a: eth_call 0xf2f4eb26 (core()) with 50k gas -> success, returndata 0x; eth_call isValidSignature(bytes32(0), "") -> 'execution reverted' with no data. Both re-checked during this review.

**Proof**: a Foundry test that fails on this code and passes once it is fixed.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "forge-std/Test.sol";
import {MADBountyCoreV2, IERC20V2, IFeeRouterV2} from "src/v2/MADBountyCoreV2.sol";
import {FeeRouter} from "src/v2/FeeRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

contract TUSDCP1 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a; balanceOf[f] -= a; balanceOf[to] += a; return true;
    }
}

abstract contract ScratchBaseP1 is Test {
    TUSDCP1 usdc; FeeRouter router; MADBountyCoreV2 core;
    address poster = address(0xA11CE); address worker = address(0xB0B);
    function _deploy() internal {
        usdc = new TUSDCP1();
        router = new FeeRouter(IERC20(address(usdc)), address(0x0A5), new address[](0), address(0x51C));
        core = new MADBountyCoreV2(IERC20V2(address(usdc)), IFeeRouterV2(address(router)), address(0xFEE), "ipfs://m", bytes32(uint256(1)));
        router.setCore(address(core));
        usdc.mint(poster, 1_000_000e6); usdc.mint(worker, 1_000_000e6);
        vm.prank(poster); usdc.approve(address(core), type(uint256).max);
        vm.prank(worker); usdc.approve(address(core), type(uint256).max);
    }
    function _params(address verifier) internal view returns (MADBountyCoreV2.Params memory p) {
        p.verifier = verifier; p.reward = 100e6; p.deposit = 10e6; p.workWindow = 1 days; p.reviewWindow = 2 days;
        p.openUntil = uint64(block.timestamp + 7 days); p.specHash = keccak256("spec"); p.asset = MADBountyCoreV2.Asset.USDC;
    }
}

/// Same ERC-1271 shape as Coinbase Smart Wallet v1.1: the signature is an ABI-encoded wrapper, so an EMPTY
/// signature fails abi.decode and reverts with NO data; unknown selectors (core()) succeed with no data.
contract WrapperSigWallet {
    struct SignatureWrapper { uint256 ownerIndex; bytes signatureData; }
    address public immutable owner;
    constructor(address o) { owner = o; }
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        SignatureWrapper memory w = abi.decode(signature, (SignatureWrapper));
        (address rec,,) = ECDSA.tryRecover(hash, w.signatureData);
        return rec == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
    fallback() external payable {}
}
contract WrapperWalletRefusedTest is ScratchBaseP1 {
    function setUp() public { _deploy(); }

    function test_wrapperSig1271Wallet_isAcceptedAsVerifier_andSettlesBySig() public {
        (address owner, uint256 pk) = makeAddrAndKey("walletOwner");
        WrapperSigWallet w = new WrapperSigWallet(owner);
        MADBountyCoreV2.Params memory p = _params(address(w));
        vm.prank(poster);
        uint256 id = core.post(p);                       // today: reverts WrongCore()
        vm.prank(worker); core.claim(id, 0, "");
        vm.prank(worker); core.submit(id, keccak256("evidence"));
        bytes32 structHash = keccak256(abi.encode(core.VERDICT_TYPEHASH(), id, worker, keccak256("evidence"), uint8(0), true, bytes32(0)));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", core.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        bytes memory sig = abi.encode(WrapperSigWallet.SignatureWrapper(0, abi.encodePacked(r, s, v)));
        core.settleWithSig(id, true, bytes32(0), sig);
        assertEq(uint8(core.stateOf(id)), uint8(MADBountyCoreV2.State.Paid));
    }
}
```

### 5. Low: AUD-2 probe accepts any contract that reverts with data: a verifier that can neither settle nor sign passes (e.g. a diamond's 'Function does not exist' fallback)

`src/v2/MADBountyCoreV2.sol:428`

```
if iszero(gt(returndatasize(), mul(ok, 31))) { err := wrongCore }
```

Merged from audit_flow and audit_math. When the isValidSignature probe fails, any non-empty returndata is accepted as 'a wallet refusing an unsigned digest'. A contract whose fallback reverts with a reason/custom error fails core() (default branch) and then passes the 1271 probe. Such a contract has no path to core.settle and no signing ability, so the resulting bounty is exactly the AUD-2 state (only payOnTimeout or cancel/expiry can end it), contradicting the scope's requirement that 'no shape of contract can pass without being able to call settle or sign'. Impact limited to the poster's own R (verifier is poster-chosen). Not covered by test/v2/audit/AUD2FixV2.t.sol (no refused shape reverts with data). Fix: returndata shape cannot prove a wallet; use positive proof (verifier-signed acknowledgement at post) or document the heuristic and rely on SDK classifyVerifierV2.

**Reproduction**

Deploy `contract RevertingFallback { fallback() external { revert("Diamond: Function does not exist"); } }`; core.post(Params{verifier: it, reward 100e6, deposit 10e6, ...}). Expected: revert WrongCore() (a `revert()` fallback with empty data is refused). Actual: post succeeds. forge test --match-path test/scratch/Proof_635f8b4b4f08.t.sol -> [FAIL: next call did not revert as expected].

### 6. Low: MADReceiptsV2._flushAbandons books the whole abandonment backlog in one unbounded loop; a backlog over the per-tx gas cap makes record(id), recordAbandons(id) and recordMany containing id permanently

`periphery/src/v2/MADReceiptsV2.sol:244`

```
for (; i < n; ++i) {
```

From audit_math. _flushAbandons processes every entry in [abandonsRecorded[id], core.abandonCount(id)) in one call with no max parameter, and _record calls it unconditionally. Measured ~96.7k gas per entry with fresh workers (cold storage). Anyone can grow the list at a cost of D per entry (claim, wait workWindow >= 1h, reclaimAbandoned). Once the backlog exceeds the per-transaction gas cap (EIP-7825: 16,777,216, i.e. ~174 entries; ~17.4 USDC on a 1 USDC bounty) the bounty's terminal outcome and abandonments can never be recorded, and recordMany reverts for any batch containing the id despite its NatSpec ('never reverts on bad ids'). A poster can use this to keep its own bounty's Burned/rejected outcome off its record. Precondition: nobody calls recordAbandons(id) while the list grows (anyone can flush in chunks of <~170). No funds involved. Fix: bound the loop (recordAbandons(id, max)) and let _record not require an empty backlog.

**Reproduction**

USDC bounty R=1e6, D=0.1e6, workWindow 1h, openUntil +180d. 200 distinct addresses each claim, warp past deadline, reclaimAbandoned (abandonCount==200). Fresh tx (vm.cool on receipts and core): receipts.recordAbandons(id). Expected: fits in a transaction. Actual: 19,340,425 gas > 16,777,216. Reproduced with a local forge test (test/scratch/ReceiptsBacklog.t.sol: FAIL 'backlog exceeds EIP-7825 per-tx gas cap: 19340425 >= 16777216').

---

Judge's submission `e104f422f1355a565ad4e9a27c61ec499a4ce0736185acdf99a30d8c7edcc639`, accepted on the IdentityMD network. Acceptance means the report met the job's checks;
it is not a guarantee that the code has no other defects.
