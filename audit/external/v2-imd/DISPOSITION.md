# IMD audit (job 998c1b48) — dispositions

Report: `REPORT.md` in this folder (copy of https://api.imd.fun/jobs/998c1b48-ca26-46fc-90f4-0b72a997b9d4/report.md,
sha256 `ff5425ff5176fbed37ebd8202f2c0889089cf5617640eee627dcab256ca4007d`). Audited commit `7d43eae`. 1 Medium, 5 Low.

| # | Sev | Finding | Disposition |
|---|---|---|---|
| IMD-1 | Medium | OnchainCheck `rejectUnmet`: LowGas floor taken before `c.data` is loaded, so a caller-chosen gas limit starves a passing check and rejects it | **Fixed** (`adcae33`): `_check` loads target+data into memory, then applies the LowGas floor right before the staticcall. PoC `periphery/test/v2/OnchainCheckGasStarveV2.t.sol` (gas sweep 700k–1.4M) RED→GREEN |
| IMD-2 | Low | `FeeRouter.sync()` before `setCore` sweeps an unbooked fee into reserve; `bookFee` then reverts `Unbacked`, launch/sunset revert `PendingFees` | **Fixed** (`94996cc`): `sync()` returns while `core == 0`. PoC in `test/v2/audit/IMDRouterFixV2.t.sol` RED→GREEN |
| IMD-3 | Low | Fee owed to the router after a failed push is invisible to `_noPendingFees`, so sunset/launch can run before it is booked | **Fixed** (`94996cc`): core keeps `routerOwedTotal` (+ on failed push, − on retryFee); `_noPendingFees` reverts while `unbookedFeeTotal + routerOwedTotal != 0`. Core 24,495 B (81 B headroom). PoC RED→GREEN |
| IMD-4 | Low | AUD-2 probe refuses ERC-1271 wallets whose `isValidSignature` reverts empty on an empty signature (Coinbase Smart Wallet) | **Accepted, documented.** Accepting empty reverts would reopen AUD-2 (every contract with a plain `revert()` fallback would pass). Fail-closed is the safer error: the poster sees `WrongCore` at post and loses nothing. Workaround: use a 1-of-1 `PanelVerifierV2` with the smart wallet as the signer (the Panel verifies signatures through `SignatureChecker`, which supports 1271). |
| IMD-5 | Low | AUD-2 probe accepts any contract that reverts with data (e.g. a diamond's "Function does not exist" fallback) | **Accepted, documented; tooling flags it.** Returndata shape cannot prove a wallet, and a positive proof at post would not fit the 181 B of code headroom. Only the poster's own R is affected (the poster chooses the verifier). The SDK now marks a data-revert verifier `UNPROVEN_1271_VERIFIER` (WARN) so workers see it before claiming; a word-returning wallet or own adapter gets no warning. Live check: the Sepolia Safe reverts "Hash not approved" here and is a real wallet. |
| IMD-6 | Low | `MADReceiptsV2._flushAbandons` loop is unbounded; a backlog over the per-tx gas cap bricks `record(id)` | **Fixed** (`d8c8442`): flush capped at `MAX_FLUSH = 100` per call; new `recordAbandons(id, max)`; `record` no longer needs an empty backlog. 200-entry backlog: `record` 9.8M gas (< 16.78M cap). Test `periphery/test/v2/ReceiptsBacklogV2.t.sol` RED→GREEN |

IMD-4 and IMD-5 are two sides of the same heuristic. The core cannot tell a wallet that refuses an unsigned digest
from a contract that reverts on everything without a signed proof from the verifier. The chosen trade-off: refuse
empty reverts at the core (closes the common inert cases, such as tokens and `revert()` fallbacks), warn on data
reverts in the SDK, and document the Panel workaround for smart wallets that revert empty.
