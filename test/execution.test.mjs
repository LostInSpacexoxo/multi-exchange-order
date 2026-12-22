import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './market-fixture.mjs';
import { cancelTrackedOrders, executeMultiExchangeOrder } from '../dist/index.js';
import { Gate, KuSpot } from '../dist/clients.js';

const request = { exchanges: ['gate','kucoin'], symbol: 'BTC/USDT', market: 'spot', side: 'buy', type: 'limit', qty: 1, price: '100' };
const marker = 'offline-placeholder';
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'multi-order-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const key of ['GATE_API_KEY','GATE_API_SECRET','KUCOIN_API_KEY','KUCOIN_API_SECRET','KUCOIN_API_PASSPHRASE']) {
    const saved = process.env[key];
    process.env[key] = marker;
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  }
  const counts = [
    t.mock.method(Gate.prototype, 'getSpotOpenOrders', async () => []),
    t.mock.method(KuSpot.prototype, 'getHFActiveSymbols', async () => ({ data: { symbols: [] } })),
  ];
  const submits = [
    t.mock.method(Gate.prototype, 'submitSpotOrder', async () => ({ id: 'gate-1' })),
    t.mock.method(KuSpot.prototype, 'submitHFOrder', async () => ({ data: { orderId: 'kucoin-1' } })),
  ];
  const ledger = join(dir, 'orders.json');
  return { ledger, dir, counts, submits, options: { live: true, ledger } };
}

test('explicit boolean live required, including with keys present', async t => {
  const { dir, submits, counts, ledger } = await setup(t);
  for (const live of [undefined, false, 'true', 1]) {
    const plan = await executeMultiExchangeOrder(request, { ledger, live });
    assert.equal(plan.dryRun, true);
    assert.ok(plan.legs.every(l => l.status === 'preview'));
  }
  assert.ok([...counts, ...submits].every(f => !f.mock.callCount()));
  assert.deepEqual(await readdir(dir), []);
});

test('missing credentials, failed rules, open-order cap and failed count block every leg', async t => {
  const { options, submits, counts, dir } = await setup(t);
  delete process.env.KUCOIN_API_PASSPHRASE;
  let plan = await executeMultiExchangeOrder(request, options);
  assert.match(plan.legs[1].error, /Missing environment variable KUCOIN_API_PASSPHRASE/);
  assert.equal(plan.legs[0].status, 'blocked');
  process.env.KUCOIN_API_PASSPHRASE = marker;
  counts[0].mock.mockImplementation(async () => [{ total: 3 }, { total: 2 }]);
  plan = await executeMultiExchangeOrder(request, options);
  assert.match(plan.legs[0].error, /5 already reach --max-open-orders 5/);
  counts[0].mock.mockImplementation(async () => [{ total: -1 }]);
  assert.equal((await executeMultiExchangeOrder(request, options)).legs[0].status, 'error');
  t.mock.method(Gate.prototype, 'getSpotCurrencyPair', async () => { throw new Error(marker); });
  plan = await executeMultiExchangeOrder(request, options);
  assert.equal(plan.legs[0].error, 'Instrument rules unavailable');
  assert.equal(plan.legs[1].status, 'blocked');
  assert.ok(submits.every(f => !f.mock.callCount()));
  assert.deepEqual(await readdir(dir), []);
});

test('both USD caps are enforced before dispatch', async t => {
  const { options, submits, counts } = await setup(t);
  let plan = await executeMultiExchangeOrder({ ...request, qty: '2.002' }, options);
  assert.match(plan.legs[0].error, /100.1 exceeds --max-notional-usd 100/);
  plan = await executeMultiExchangeOrder({ ...request, exchanges: ['gate','kucoin','kraken'], qty: 3 }, options);
  assert.ok(plan.legs.every(l => l.error.includes('300 exceeds --max-total-notional-usd 250')));
  assert.ok([...counts, ...submits].every(f => !f.mock.callCount()));
});

test('partial failure persists confirmed IDs and unconfirmed client IDs without logging SDK errors', async t => {
  const { options, submits, ledger } = await setup(t);
  const logs = [];
  for (const method of ['log','warn','error']) t.mock.method(console, method, (...args) => logs.push(args));
  submits[1].mock.mockImplementation(async () => { throw new Error(marker); });
  const result = await executeMultiExchangeOrder(request, options);
  assert.deepEqual(result.legs.map(l => l.status), ['submitted','unconfirmed']);
  const contents = await readFile(ledger, 'utf8');
  assert.ok(!(JSON.stringify([logs,result]) + contents).includes(marker));
  const rows = JSON.parse(contents);
  assert.equal(rows[0].orderId, 'gate-1');
  assert.equal(rows[0].clientOrderId, submits[0].mock.calls[0].arguments[0].text);
  assert.equal(rows[0].venueSymbol, 'BTC_USDT');
  assert.ok(Number.isFinite(Date.parse(rows[0].timestamp)));
  assert.equal(rows[1].status, 'unconfirmed');
  assert.equal(rows[1].orderId, undefined);
  const preview = await cancelTrackedOrders({ ledger });
  assert.deepEqual(preview.map(l => l.status), ['would-cancel','error']);
});

test('cancel touches only confirmed, selected ledger IDs and tracks successful cancellation', async t => {
  const { options, ledger } = await setup(t);
  await executeMultiExchangeOrder(request, options);
  const gate = t.mock.method(Gate.prototype, 'cancelSpotOrder', async ({ order_id }) => ({ id: order_id }));
  const ku = t.mock.method(KuSpot.prototype, 'cancelHFOrder', async () => { throw new Error(marker); });
  assert.equal((await cancelTrackedOrders({ ledger })).length, 2);
  assert.equal(gate.mock.callCount() + ku.mock.callCount(), 0);
  assert.equal((await cancelTrackedOrders({ ...options, exchanges: ['gate'] }))[0].status, 'canceled');
  assert.deepEqual(gate.mock.calls[0].arguments, [{ order_id: 'gate-1', currency_pair: 'BTC_USDT' }]);
  assert.equal(ku.mock.callCount(), 0);
  assert.deepEqual(await cancelTrackedOrders({ ...options, exchanges: ['gate'] }), []);
  const [failed] = await cancelTrackedOrders(options);
  assert.equal(failed.status, 'error');
  assert.ok(!failed.error.includes(marker));
  assert.deepEqual(ku.mock.calls[0].arguments, [{ orderId: 'kucoin-1', symbol: 'BTC-USDT' }]);
  assert.deepEqual(JSON.parse(await readFile(ledger)).map(r => r.status), ['canceled','submitted']);
});

test('corrupt or locked ledger prevents submission', async t => {
  const { options, submits, ledger } = await setup(t);
  await writeFile(ledger, '{}');
  await assert.rejects(executeMultiExchangeOrder(request, options), /Invalid ledger/);
  assert.equal(await readFile(ledger, 'utf8'), '{}');
  await writeFile(ledger + '.lock', '');
  await assert.rejects(executeMultiExchangeOrder(request, options), /locked/);
  assert.ok(submits.every(f => !f.mock.callCount()));
});

test('perpetual payload uses signed contracts after rounding; market spot buy uses quote amount', async t => {
  const { options, submits } = await setup(t);
  t.mock.method(Gate.prototype, 'getFuturesOrders', async () => []);
  const place = t.mock.method(Gate.prototype, 'submitFuturesOrder', async () => ({ id: '123' }));
  const perp = await executeMultiExchangeOrder({ ...request, market: 'perp', side: 'sell', qty: '0.1139', exchanges: ['gate'] }, options);
  assert.equal(perp.legs[0].status, 'submitted');
  assert.equal(place.mock.calls[0].arguments[0].size, -37);
  await executeMultiExchangeOrder({ ...request, type: 'market', price: undefined, qty: '0.1', exchanges: ['gate'] }, options);
  assert.equal(submits[0].mock.calls[0].arguments[0].amount, '10.034');
});

test('Hyperliquid fee disclosure precedes a refused live request', async t => {
  const stderr = t.mock.method(console, 'error', () => {});
  const { options } = await setup(t);
  await executeMultiExchangeOrder({ ...request, symbol: 'BTC/USDC', exchanges: ['hyperliquid'], qty: 2 }, options);
  assert.match(stderr.mock.calls[0].arguments[0], /referral code.*0\.1% builder fee/);
});
