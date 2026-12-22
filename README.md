# multi-exchange-order

Install from npm with Node.js 20 or newer:

```sh
npm install multi-exchange-order
npx multi-exchange-order --help
```

Or install globally:

```sh
npm install -g multi-exchange-order
multi-exchange-order --help
```

Or build from GitHub:

```sh
git clone https://github.com/LostInSpacexoxo/multi-exchange-order.git
cd multi-exchange-order
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node dist/cli.js --help
```

Preview one spot or linear perpetual order across Gate, KuCoin, Coinbase, Kraken, HTX and Hyperliquid. **Dry-run is the default.** It reads public instrument rules and top-of-book quotes. Only an explicit `--live` can submit or cancel.

## Preview an order

```sh
node dist/cli.js order --exchanges gate,kucoin,coinbase,kraken,htx,hyperliquid \
  --symbol BTC/USDT --market spot --side buy --type limit --qty 0.01 --offset-bps -50
```

Each venue gets its own 12-second market-data deadline, configurable with `--timeout-ms`. The output keeps the requested venue order. If a pair is unavailable or a venue times out, its row reports the error and the other rows still show their previews.

To reproduce the following captured preview offline, preload the test fixture from the clone. It supplies synthetic books and instrument rules and disables network connections.

```sh
node --import ./test/market-fixture.mjs dist/cli.js order \
  --exchanges gate,kucoin,coinbase,kraken,htx,hyperliquid \
  --symbol BTC/USDC --market spot --side buy --type limit --qty 0.9 --offset-bps -50
```

```text
Exchange     Venue symbol  Side  Type   Qty   Price   Est. USD  SDK method                         Status
gate         BTC_USDC      buy   limit  0.15  99.61   14.9415   RestClient.submitSpotOrder         preview
kucoin       BTC-USDC      buy   limit  0.15  99.6    14.94     SpotClient.submitHFOrder           preview
coinbase     BTC-USDC      buy   limit  0.15  99.61   14.9415   CBAdvancedTradeClient.submitOrder  preview
kraken       BTC/USDC      buy   limit  0.15  99.61   14.9415   SpotClient.submitOrder             preview
htx          btcusdc       buy   limit  0.15  99.61   14.9415   SpotClient.submitOrder             preview
hyperliquid  BTC/USDC      buy   limit  0.15  99.619  14.94285  RestClient.submitLimitOrder        preview
```

### Size and pricing

| Option | Behavior |
| --- | --- |
| `--qty` | Quantity in base-asset units, including for perpetuals. |
| `--split equal` | Divide the total equally. This is the default. |
| `--split per-exchange` | Send the specified quantity to each selected venue. |
| `--split weights --weights gate:5,kucoin:3,htx:2` | Allocate 50%, 30% and 20%. Supply one positive weight per selected venue. |
| `--price` | Use an explicit limit price across venues. |
| `--offset-bps` | For buys, multiply the best bid by `1 + bps/10000`. For sells, multiply the best ask by `1 - bps/10000`. Negative values are passive. |
| `--tif` | Limit orders default to `GTC`. Options are `GTC`, `IOC`, `FOK` and `POST_ONLY`. Market orders use IOC semantics. |
| `--format` | `table` by default, or `json` for machine-readable leg results. |

Use exactly one of `--price` and `--offset-bps` for a limit order. Market orders take neither. The market-order price column shows the best ask for a buy or the best bid for a sell. Gate and HTX spot market buys submit a quote-currency budget based on that ask.

The planner uses `decimal.js` to round quantities down to each venue’s lot or contract increment. It leaves the remainder unallocated. Buy limits round down to the tick and sell limits round up. Each leg must meet the venue’s minimum quantity and notional after rounding.

```sh
node dist/cli.js order --exchanges gate,kucoin,htx --symbol BTC/USDT \
  --market perp --side sell --type limit --price 80000 --qty 0.012 \
  --split weights --weights gate:50,kucoin:30,htx:20 --tif POST_ONLY --format json

node dist/cli.js order --exchanges coinbase,kraken --symbol BTC/USD \
  --market spot --side buy --type market --qty 0.0003 --split per-exchange
```

Product availability varies by venue. Gate perpetuals use USDT settlement. Coinbase Global Derivatives and Hyperliquid perpetuals accept USD or USDC input. For example, `BTC/USD` resolves to `BTC_USDC-PERPETUAL` on Coinbase Global and `PF_XBTUSD` on Kraken. HTX perpetuals use the linear isolated-swap route. Hyperliquid spot requires an exact listed token pair. KuCoin perpetuals and Hyperliquid reject FOK during planning.

## Live submission

Set the credentials for each selected venue in the process environment. The SDK clients use them for signed calls. HTTP tracing must be disabled for live use.

| Exchange | Required environment variables |
| --- | --- |
| Gate | `GATE_API_KEY`, `GATE_API_SECRET` |
| KuCoin | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| Coinbase | `COINBASE_API_KEY`, `COINBASE_API_SECRET` (CDP key name and private key for the selected API) |
| Kraken | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET` for the selected spot or derivatives account |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET`, plus `HTX_ACCOUNT_ID` for spot |
| Hyperliquid | `HYPERLIQUID_PRIVATE_KEY` |

**Hyperliquid fee disclosure.** When Hyperliquid is included in a live request, `@siebly/hyperliquid-api` may set a referral code and can approve a **0.1% builder fee**. The library and CLI emit this disclosure on stderr.

The following command requests real orders. Omit `--live` to preview it.

```sh
node dist/cli.js order --exchanges gate,kucoin --symbol BTC/USDT \
  --market spot --side buy --type limit --qty 0.001 --offset-bps -50 \
  --max-notional-usd 100 --max-total-notional-usd 250 --max-open-orders 5 \
  --ledger ./multi-exchange-orders.json --live
```

Before sending any order, execution prepares all legs, checks credentials and enforces three hard pre-flight limits.

| Limit | Default | Refusal condition |
| --- | ---: | --- |
| `--max-notional-usd` | 100 | Any leg’s estimated USD notional exceeds the cap. |
| `--max-total-notional-usd` | 250 | The sum of the legs’ estimated USD notionals exceeds the cap. |
| `--max-open-orders` | 5 | The selected venue account and trading market already have at least this many open orders, across symbols, or the count cannot be verified. |

Estimates value USD, USDC and USDT at one USD per unit and exclude fees. A limit sell uses the higher of its limit and the best bid for the cap check. Actual fills can differ from a preview because prices, liquidity and account state can change after pre-flight.

One pre-flight failure blocks the whole batch. After the checks pass, the SDK calls run concurrently and each exchange decides its own outcome. A timeout or lost placement acknowledgement leaves the leg `unconfirmed`. Use its client order ID to reconcile the outcome with the venue before another submission.

## Ledger and cancellation

The default ledger is `./multi-exchange-orders.json`. Use the same trusted ledger for commands against the same accounts. The library writes the exchange, market, venue symbol, client order ID and timestamp before dispatch, then saves each confirmed exchange order ID. It uses a sibling lock file and atomically replaces the JSON file. If an interrupted process leaves a lock, verify the writer has stopped and reconcile outstanding client IDs before removing the stale lock.

List the recorded orders for two venues, then request cancellation of only Gate’s recorded IDs.

```sh
node dist/cli.js cancel --ledger ./multi-exchange-orders.json --exchanges gate,kucoin
node dist/cli.js cancel --ledger ./multi-exchange-orders.json --exchanges gate --live
```

Cancellation uses individual order IDs from that ledger. A confirmed cancellation marks the record `canceled` so later runs skip it. An unconfirmed placement has no exchange ID to cancel. Already-filled orders and failed cancellations may require checking their status on the venue. The CLI exits with 0 for success, 1 for an operation error or partial result, and 2 for invalid arguments.

## TypeScript API

```ts
import {
  planMultiExchangeOrder, executeMultiExchangeOrder, cancelTrackedOrders,
  splitQuantity, formatPlanTable, type MultiExchangeOrder,
} from 'multi-exchange-order';

const order: MultiExchangeOrder = {
  exchanges: ['gate', 'kucoin'], symbol: 'BTC/USDT', market: 'spot',
  side: 'buy', type: 'limit', qty: '0.001', offsetBps: '-50',
};

const allocation = splitQuantity(order.qty, order.exchanges);
const preview = await planMultiExchangeOrder(order);
console.log(allocation, formatPlanTable(preview));

const result = await executeMultiExchangeOrder(order); // dry-run
const tracked = await cancelTrackedOrders({ ledger: './multi-exchange-orders.json' }); // existing ledger
```

For submission, pass `{ live: true, ledger, maxNotionalUsd, maxTotalNotionalUsd, maxOpenOrders }` as the second argument to `executeMultiExchangeOrder`. It builds a fresh plan from the request. For cancellation, pass `{ live: true, ledger, exchanges }` to `cancelTrackedOrders`. Quantities, prices and USD estimates in results are decimal strings.

## SDKs

This library uses the Siebly TypeScript SDKs because they provide typed REST/WebSocket clients, request signing and WebSocket reconnects. Order planning and execution use their REST clients directly.

| Exchange | npm | GitHub |
| --- | --- | --- |
| Gate | [gateio-api](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |

## Verification

`npm run typecheck` checks the TypeScript sources. `npm test` builds and runs the offline Node test suite. `npm run test:live` is a separate, keyless smoke test that reads public market data from all six venues and prints a dry-run plan. It requires network access to exchange APIs.

[MIT license](LICENSE)
