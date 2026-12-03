# V2 spec traceability

A row is **done** only when its named regression tests pass in a full-suite run. Until then every row is todo.

| Item | Code location | Test(s) | Status |
|---|---|---|---|
| C1 — no REFUND | `MADBountyCoreV2.finalizeReject` | todo | todo |
| C2 — down-only locked fee | `lowerFee`, `_postOne` | todo | todo |
| C3 — 10% deposit | `minDeposit`, `_checkParams` | todo | todo |
| C4 — three revisions | `_revise`, `requestRevisionWithSig` | todo | todo |
| C5 — everSubmitted / abandon | `reclaimAbandoned`, `cancel`, `refundExpired` | todo | todo |
| C6 — stored facts | `Bounty`, `submit`, `_accept`, `_reverse` | todo | todo |
| C7 — funder authorisation | `postFor`, `_useFunderSig` | todo | todo |
| C8 — verifier core check | `_checkVerifierCore` | todo | todo |
| C9 — batch / parent | `_postBatch` | todo | todo |
| C10 — USDC or MAD | `setMad`, `BountyVaultV2` | todo | todo |
| C11 — router hook | `_routeFee` | todo | todo |
| C12 — referral | `_accept`, `FeeRouter.onFee` | todo | todo |
| G-1 — sunset | `FeeRouter.sunset` | `FeeRouter.t.sol` | todo (integration pending) |
| G-2 — admin and sink | `FeeRouter`, `setMad`, `lowerFee` | todo | todo |
| G-3 — MAD caps | `_checkParams` | todo | todo |
| §12.1 — Params | `MADBountyCoreV2.Params` | todo | todo |
| §12.2 — funder | `postFor`, `postBatchFor` | todo | todo |
| §12.3 — batch | `_postBatch` | todo | todo |
| §12.4 — revision types | `_revise`, v2 adapters | todo | todo |
| §12.5 — settlement order | `_accept` | todo | todo |
| §12.6 — receipts | pending | todo | todo |
| §12.7 — Genesis claims | token contracts explicitly out of scope (spec-only) | n/a | todo — not built |
| §12.8 — self-description | `TERMS`, `manualHash`, `manualURI` | todo | todo |
| §12.9 — coexistence | SDK/MCP/app/explorer | todo | todo |
