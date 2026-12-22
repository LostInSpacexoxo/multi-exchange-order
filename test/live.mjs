// Public market data only. This entry point has no execution or cancellation path.
import { planMultiExchangeOrder, formatPlanTable } from '../dist/index.js';

const markets = [
  { exchanges: ['gate', 'kucoin', 'htx'], market: 'spot', symbol: 'BTC/USDT' },
  { exchanges: ['coinbase', 'kraken'], market: 'spot', symbol: 'BTC/USD' },
  { exchanges: ['hyperliquid'], market: 'perp', symbol: 'BTC/USDC' },
];
const plans = await Promise.all(markets.map(market => planMultiExchangeOrder({
  ...market, side: 'buy', type: 'limit', offsetBps: -50, qty: '0.2', split: 'per-exchange',
})));
const legs = plans.flatMap(p => p.legs);
console.log(formatPlanTable({ legs, dryRun: true }));
process.exitCode = Number(legs.some(leg => leg.status !== 'preview'));
