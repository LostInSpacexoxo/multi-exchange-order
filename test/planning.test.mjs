import test from 'node:test';
import assert from 'node:assert/strict';
import { splitQuantity } from '../dist/index.js';

const venues = ['gate', 'kucoin', 'htx'];
test('split in base units using decimal arithmetic', () => {
  assert.deepEqual(splitQuantity('0.009', venues), { gate: '0.003', kucoin: '0.003', htx: '0.003' });
  assert.deepEqual(splitQuantity('0.009', venues, 'per-exchange'), { gate: '0.009', kucoin: '0.009', htx: '0.009' });
  assert.deepEqual(splitQuantity('0.009', venues, 'weights', { gate: 5, kucoin: 3, htx: 2 }),
    { gate: '0.0045', kucoin: '0.0027', htx: '0.0018' });
});

test('reject ambiguous allocations', () => {
  for (const weights of [{ gate: 2 }, { gate: 2, kucoin: 0, htx: 1 }, { gate: 2, kucoin: 3, htx: 1, kraken: 4 }]) {
    assert.throws(() => splitQuantity(1, venues, 'weights', weights));
  }
  assert.throws(() => splitQuantity(1, ['gate', 'gate']));
});

import './market-fixture.mjs';
import { planMultiExchangeOrder, exchanges } from '../dist/index.js';
import { Gate } from '../dist/clients.js';
const order = { exchanges, symbol: 'BTC/USDC', market: 'spot', side: 'buy', type: 'limit', qty: 1, offsetBps: -50 };

test('all six spot adapters preview in selection order, including repeating splits', async () => {
  const { legs, dryRun } = await planMultiExchangeOrder(order);
  assert.equal(dryRun, true);
  assert.deepEqual(legs.map(l => l.exchange), exchanges);
  assert.deepEqual(legs.map(l => l.status), Array(6).fill('preview'));
  assert.ok(legs.every(l => l.qty === '0.166' && l.sdkMethod));
  assert.deepEqual(legs.map(l => l.venueSymbol), ['BTC_USDC', 'BTC-USDC', 'BTC-USDC', 'BTC/USDC', 'btcusdc', 'BTC/USDC']);
});

test('perpetual previews resolve supported quotes, convert contracts and reject unsupported settlement', async () => {
  for (const [exchange, quote, qty] of [['gate','USDT','0.111'], ['kucoin','USDT','0.111'], ['coinbase','USDC','0.113'],
    ['kraken','USD','0.113'], ['htx','USDT','0.111'], ['hyperliquid','USDC','0.113']]) {
    const { legs: [leg] } = await planMultiExchangeOrder({ ...order, market: 'perp', symbol: 'BTC/' + quote, qty: '0.1139', exchanges: [exchange] });
    assert.equal(leg.status, 'preview', exchange + ' ' + leg.error);
    assert.equal(leg.qty, qty);
  }
  const { legs } = await planMultiExchangeOrder({ ...order, exchanges: ['gate','hyperliquid'], market: 'perp', symbol: 'BTC/USDT' });
  assert.deepEqual(legs.map(l => l.status), ['preview','error']);
});

test('offset anchors, directional ticks and market estimates', async () => {
  for (const [side, offsetBps, expected] of [['buy',-50,'99.61'],['sell',-50,'100.85'],['buy',50,'100.62'],['sell',50,'99.84']]) {
    const { legs: [leg] } = await planMultiExchangeOrder({ ...order, exchanges: ['gate'], side, offsetBps });
    assert.equal(leg.price, expected);
  }
  const { legs: [leg] } = await planMultiExchangeOrder({ ...order, exchanges: ['gate'], type: 'market', offsetBps: undefined });
  assert.equal(leg.notionalUsd, '100.34');
});

test('minimum size and value are checked after rounding', async () => {
  for (const [qty, reason] of [['0.0009', 'quantity'], ['0.0019','notional']]) {
    const { legs: [leg] } = await planMultiExchangeOrder({ ...order, exchanges: ['gate'], qty });
    assert.match(leg.error, new RegExp('minimum ' + reason));
  }
});

test('isolates a timed-out venue', async t => {
  t.mock.method(Gate.prototype, 'getSpotOrderBook', () => new Promise(() => {}));
  const { legs } = await planMultiExchangeOrder({ ...order, exchanges: ['gate','kucoin'], timeoutMs: 20 });
  assert.match(legs[0].error, /timed out after 20 ms/);
  assert.equal(legs[1].status, 'preview');
});

test('venue restrictions are reported in pre-flight', async t => {
  t.mock.method(Gate.prototype, 'getSpotCurrencyPair', async () => ({ precision: 2, amount_precision: 3, trade_status: 'sellable' }));
  const { legs } = await planMultiExchangeOrder({ ...order, exchanges: ['gate', 'hyperliquid'], tif: 'FOK' });
  assert.match(legs[0].error, /does not accept this side/);
  assert.match(legs[1].error, /does not support FOK/);
});
