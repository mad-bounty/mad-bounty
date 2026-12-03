// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MADBountyCore} from "../../src/MADBountyCore.sol";
import {StakedPanel} from "../../src/v2/StakedPanel.sol";
import {AdapterBase} from "../../periphery/src/AdapterBase.sol";
import {PeripheryBase} from "../../periphery/test/PeripheryBase.sol";

contract MockMAD is ERC20, ERC20Burnable {
    constructor() ERC20("MAD", "MAD") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
}

/// Runs against the REAL v1 core (MADBountyCore) — the adapter is periphery, no core change.
contract StakedPanelTest is PeripheryBase {
    MockMAD mad;
    StakedPanel sp;
    uint256[] keys;
    address[] addrs; // sorted
    uint96 constant STAKE = 150_000e18;   // 1.5 x $100 reward at p0 $0.002 = $300 -> 150k MAD
    uint256 constant T0 = 1_000_000;

    function setUp() public {
        vm.warp(T0);
        _setUpCore();
        mad = new MockMAD();
        sp = new StakedPanel(core, IERC20(address(mad)));
        for (uint256 i = 1; i <= 3; ++i) keys.push(0x2000 + i);
        for (uint256 i; i < keys.length; ++i)
            for (uint256 j = i + 1; j < keys.length; ++j)
                if (vm.addr(keys[j]) < vm.addr(keys[i])) (keys[i], keys[j]) = (keys[j], keys[i]);
        for (uint256 i; i < keys.length; ++i) {
            address a = vm.addr(keys[i]);
            addrs.push(a);
            mad.mint(a, 1_000_000e18);
            vm.prank(a); mad.approve(address(sp), type(uint256).max);
        }
    }

    function _stakeAll(uint256 amt) internal {
        for (uint256 i; i < addrs.length; ++i) { vm.prank(addrs[i]); sp.deposit(amt); }
    }

    function _postPanel(uint8 m, uint96 stakeEach) internal returns (uint256 id) {
        MADBountyCore.Params memory p = _params(address(sp), 100e6, 10e6, MADBountyCore.RejectMode.Burn);
        p.verifierInit = abi.encode(addrs, m, stakeEach);
        vm.prank(agent); id = core.post(p);
        _claimSubmit(id, ev);
    }

    function _sigs(uint256 id, bool accept, uint256 a, uint256 b)
        internal view returns (address[] memory s, bytes[] memory g)
    {
        s = new address[](2); g = new bytes[](2);
        bytes32 d = sp.verdictDigest(id, worker, ev, accept);
        s[0] = addrs[a]; g[0] = _sign(keys[a], d);
        s[1] = addrs[b]; g[1] = _sign(keys[b], d);
    }

    function _conserved() internal view {
        uint256 sum;
        for (uint256 i; i < addrs.length; ++i) sum += sp.stake(addrs[i]);
        assertEq(mad.balanceOf(address(sp)), sum, "MAD held == sum of stakes");
    }

    // ------------------------------------------------------------------ happy path
    function test_stakedAccept_paysWorker_commitsAndReleases() public {
        _stakeAll(STAKE);
        uint256 id = _postPanel(2, STAKE);
        (address[] memory s, bytes[] memory g) = _sigs(id, true, 0, 2);
        sp.resolve(id, true, s, g);
        assertEq(uint8(_state(id)), uint8(MADBountyCore.State.Paid));
        _paidWorker();
        assertEq(sp.committed(addrs[0]), STAKE);
        assertEq(sp.committed(addrs[1]), 0, "non-signer not committed");
        vm.expectRevert(StakedPanel.NotReady.selector);
        sp.release(id, addrs[0]);
        vm.warp(T0 + 30 days);
        sp.release(id, addrs[0]);
        assertEq(sp.committed(addrs[0]), 0);
        _conserved();
    }

    function test_quorumSignerWithoutStake_reverts_soPanelMustBeStaked() public {
        vm.prank(addrs[0]); sp.deposit(STAKE);
        vm.prank(addrs[2]); sp.deposit(STAKE - 1);
        uint256 id = _postPanel(2, STAKE);
        (address[] memory s, bytes[] memory g) = _sigs(id, true, 0, 2);
        vm.expectRevert(StakedPanel.StakeTooLow.selector);
        sp.resolve(id, true, s, g);
    }

    /// One stake cannot back two open verdicts at once (no collateral reuse).
    function test_noCollateralReuseAcrossBounties() public {
        _stakeAll(STAKE);
        uint256 id1 = _postPanel(2, STAKE);
        uint256 id2 = _postPanel(2, STAKE);
        (address[] memory s, bytes[] memory g) = _sigs(id1, true, 0, 1);
        sp.resolve(id1, true, s, g);
        (s, g) = _sigs(id2, true, 0, 1);
        vm.expectRevert(StakedPanel.StakeTooLow.selector);
        sp.resolve(id2, true, s, g);
        (s, g) = _sigs(id2, true, 1, 2);
        vm.expectRevert(StakedPanel.StakeTooLow.selector);  // addrs[1] also committed on id1
        sp.resolve(id2, true, s, g);
    }

    function test_cannotWithdrawCommittedStake_andWithdrawDelay() public {
        _stakeAll(STAKE);
        uint256 id = _postPanel(2, STAKE);
        (address[] memory s, bytes[] memory g) = _sigs(id, true, 0, 1);
        sp.resolve(id, true, s, g);
        vm.prank(addrs[0]);
        vm.expectRevert(StakedPanel.StakeTooLow.selector);
        sp.requestWithdraw(1);
        vm.prank(addrs[2]); sp.requestWithdraw(STAKE);
        vm.prank(addrs[2]);
        vm.expectRevert(StakedPanel.NotReady.selector);
        sp.withdraw();
        vm.warp(T0 + 8 days);
        vm.prank(addrs[2]); sp.withdraw();
        assertEq(mad.balanceOf(addrs[2]), 1_000_000e18);
        _conserved();
    }

    // ------------------------------------------------------------------ slash
    function test_equivocation_isSlashed_andBurned() public {
        _stakeAll(STAKE);
        uint256 id = _postPanel(2, STAKE);
        bytes memory yes = _sign(keys[0], sp.verdictDigest(id, worker, ev, true));
        bytes memory no = _sign(keys[0], sp.verdictDigest(id, worker, ev, false));
        uint256 supply = mad.totalSupply();
        vm.prank(stranger); sp.slashEquivocation(id, addrs[0], yes, no);
        assertEq(sp.stake(addrs[0]), 0);
        assertEq(mad.totalSupply(), supply - STAKE, "burned, not paid to anyone");
        vm.expectRevert(StakedPanel.AlreadySlashed.selector);
        sp.slashEquivocation(id, addrs[0], yes, no);
        _conserved();
    }

    /// The slasher can't fake it: two accepts, or a sig from someone else, is not equivocation.
    function test_slash_needsRealConflictingSigs() public {
        _stakeAll(STAKE);
        uint256 id = _postPanel(2, STAKE);
        bytes memory yes = _sign(keys[0], sp.verdictDigest(id, worker, ev, true));
        bytes memory noOther = _sign(keys[1], sp.verdictDigest(id, worker, ev, false));
        vm.expectRevert(StakedPanel.NotEquivocation.selector);
        sp.slashEquivocation(id, addrs[0], yes, yes);
        vm.expectRevert(StakedPanel.NotEquivocation.selector);
        sp.slashEquivocation(id, addrs[0], yes, noOther);
    }

    /// Withdraw-and-run fails: a pending withdrawal is still slashable for 7 days.
    function test_pendingWithdrawal_stillSlashable() public {
        _stakeAll(STAKE);
        uint256 id = _postPanel(2, STAKE);
        vm.prank(addrs[0]); sp.requestWithdraw(STAKE);   // free: not yet committed
        bytes memory yes = _sign(keys[0], sp.verdictDigest(id, worker, ev, true));
        bytes memory no = _sign(keys[0], sp.verdictDigest(id, worker, ev, false));
        sp.slashEquivocation(id, addrs[0], yes, no);
        vm.warp(T0 + 8 days);
        vm.prank(addrs[0]); sp.withdraw();
        assertEq(mad.balanceOf(addrs[0]), 1_000_000e18 - STAKE, "nothing escaped");
        _conserved();
    }

    // ------------------------------------------------------------------ the limit (documented, not a bug)
    /// A panel bribed by the worker accepts junk with ONE consistent signature each. Nothing on-chain can tell
    /// junk from good work, so nothing is slashable. This test pins that limit so no doc ever claims otherwise.
    function test_LIMIT_consistentBribedAccept_isNotSlashable() public {
        _stakeAll(STAKE);
        uint256 id = _postPanel(2, STAKE);
        (address[] memory s, bytes[] memory g) = _sigs(id, true, 0, 1);
        sp.resolve(id, true, s, g);   // junk accepted
        assertEq(uint8(_state(id)), uint8(MADBountyCore.State.Paid));
        bytes memory yes = g[0];
        vm.expectRevert(StakedPanel.NotEquivocation.selector);
        sp.slashEquivocation(id, addrs[0], yes, yes);
        assertEq(sp.stake(addrs[0]), STAKE, "honest-looking bribe keeps the stake");
    }

    function test_unstakedPanel_worksLikeMulti() public {
        uint256 id = _postPanel(2, 0);
        (address[] memory s, bytes[] memory g) = _sigs(id, false, 0, 1);
        sp.resolve(id, false, s, g);
        assertEq(uint8(_state(id)), uint8(MADBountyCore.State.Rejected));
    }

    function testFuzz_conservation(uint96 a0, uint96 a1, uint96 a2, bool slash) public {
        uint96[3] memory a = [a0, a1, a2];
        for (uint256 i; i < 3; ++i) {
            uint256 amt = bound(uint256(a[i]), 0, 1_000_000e18);
            vm.prank(addrs[i]); sp.deposit(amt);
        }
        uint256 id = _postPanel(2, STAKE);
        if (slash) {
            bytes memory yes = _sign(keys[1], sp.verdictDigest(id, worker, ev, true));
            bytes memory no = _sign(keys[1], sp.verdictDigest(id, worker, ev, false));
            sp.slashEquivocation(id, addrs[1], yes, no);
        }
        _conserved();
    }
}
