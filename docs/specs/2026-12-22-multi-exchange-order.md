# Multi-exchange order

## Goal

Preview a base-asset quantity split across Gate, KuCoin, Coinbase, Kraken, HTX and Hyperliquid. Submit or cancel through the same typed SDKs only with explicit live intent.

## Decisions

- Preserve venue order in output. Fetch public rules and executable quotes concurrently with a deadline per venue. Show unavailable products as leg errors and keep the requested settlement currency.
- Use decimal arithmetic for allocation, directional ticks, lot sizes, contract conversion and estimated notional. Support USD, USDC and USDT quotes at an estimated 1 USD per unit. Value a marketable limit sell at the higher of its limit and the current bid for pre-flight.
- Prepare every leg before submitting any. Check credentials, mapping, per-leg and aggregate estimates and current open-order counts. Report uncertain submissions by client ID without retrying.
- Serialize live operations on a ledger using an exclusive lock and atomic JSON replacement. Record the SDK-compatible client IDs before dispatch. Cancel confirmed ledger IDs individually and keep failed or uncertain records for reconciliation.
- Keep CLI table and JSON output free of SDK requests and credentials. Send the Hyperliquid live disclosure to stderr.

## Acceptance criteria

All three allocation modes, both sides and order types, supported time-in-force mappings and both market types work through the library and CLI. Dry-run uses only public market data. Any pre-flight failure prevents the entire batch from submitting. After dispatch, individual outcomes and confirmed order IDs survive other venue failures.

## Test plan

Use Node's test runner with deterministic market data and mock SDK calls for rounding, venue mappings, caps, timeouts, credential handling, ledger recovery, scoped cancellation, CLI parsing and exit codes. Verify a clean install, TypeScript build and typecheck. Provide a separate opt-in public-data smoke test. Keep development verification offline from exchange APIs.
