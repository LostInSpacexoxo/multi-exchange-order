import { OrderError } from './errors.js';
import {
  Gate,
  KuSpot,
  KuFutures,
  CoinbaseGlobal,
  Coinbase,
  KrakenSpot,
  KrakenFutures,
  HtxSpot,
  HtxFutures,
  Hyperliquid,
} from './clients.js';
import type { ExchangeId, MappedSdkOrder, MarketType, TrackedOrder } from './types.js';

/** Bound to one mapped order. submit returns the exchange-assigned order ID. */
export interface OrderTransport {
  countOpenOrders(cap: number): Promise<number>;
  submit(): Promise<string>;
}
const traceFlags = ['GATETRACE', 'KUCOINTRACE', 'CBTRACE', 'KRAKENTRACE', 'HTXTRACE'];
const tracing = () => traceFlags.some((name) => Boolean(process.env[name]));
const startedWithTracing = tracing();
function env(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new OrderError('Missing environment variable ' + name);
  return value;
}
interface Credentials {
  apiKey?: string;
  apiSecret?: string;
  apiPassphrase?: string;
  privateKey?: string;
  accountId?: string;
}
export function credentials(exchange: ExchangeId, market: MarketType): Credentials {
  if (startedWithTracing || tracing())
    throw new OrderError('Disable SDK HTTP tracing before live execution');
  if (exchange === 'hyperliquid') return { privateKey: env('HYPERLIQUID_PRIVATE_KEY') };
  const prefix = exchange.toUpperCase();
  return {
    apiKey: env(prefix + '_API_KEY'),
    apiSecret: env(prefix + '_API_SECRET'),
    ...(exchange === 'kucoin' && { apiPassphrase: env('KUCOIN_API_PASSPHRASE') }),
    ...(exchange === 'htx' && market === 'spot' && { accountId: env('HTX_ACCOUNT_ID') }),
  };
}
function accepted(condition: unknown): asserts condition {
  if (!condition) throw new OrderError('Exchange did not confirm the requested operation');
}
function id(value: unknown): string {
  accepted(
    (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) ||
      (typeof value === 'number' && Number.isSafeInteger(value) && value > 0),
  );
  return String(value);
}
function count(value: number): number {
  accepted(Number.isSafeInteger(value) && value >= 0);
  return value;
}
function listLength(rows: unknown): number {
  accepted(Array.isArray(rows));
  return rows.length;
}
export function sdkTransport(m: MappedSdkOrder, keys: Credentials, timeout: number): OrderTransport {
  const network = { timeout };
  const deadline = Date.now() + timeout;
  function checkDeadline() {
    if (Date.now() >= deadline) throw new OrderError('Open-order check timed out after ' + timeout + ' ms');
  }
  switch (m.exchange) {
    case 'gate': {
      const c = new Gate(keys, network);
      if (m.market === 'spot')
        return {
          async countOpenOrders() {
            const groups = await c.getSpotOpenOrders({ account: 'spot', limit: 100 });
            return groups.reduce((n, g) => n + count(g.total), 0);
          },
          async submit() {
            return id((await c.submitSpotOrder(m.payload)).id);
          },
        };
      const settle = m.payload.settle;
      return {
        async countOpenOrders(cap) {
          let total = 0;
          while (total < cap) {
            checkDeadline();
            const limit = Math.min(cap - total, 100);
            const orders = await c.getFuturesOrders({ settle, status: 'open', limit, offset: total });
            const n = listLength(orders);
            total += n;
            if (n < limit) break;
          }
          return total;
        },
        async submit() {
          return id((await c.submitFuturesOrder(m.payload)).id);
        },
      };
    }
    case 'kucoin': {
      if (m.market === 'spot') {
        const c = new KuSpot(keys, network);
        return {
          async countOpenOrders(cap) {
            const { data } = await c.getHFActiveSymbols();
            let total = 0;
            accepted(Array.isArray(data.symbols));
            for (const symbol of data.symbols) {
              checkDeadline();
              total += count((await c.getHFActiveOrdersPaginated({ symbol, pageSize: 1 })).data.totalNum);
              if (total >= cap) break;
            }
            return total;
          },
          async submit() {
            return id((await c.submitHFOrder(m.payload)).data.orderId);
          },
        };
      }
      const c = new KuFutures(keys, network);
      return {
        async countOpenOrders(cap) {
          let total = 0;
          for (const side of ['buy', 'sell'] as const) {
            for (const type of ['limit', 'market', 'limit_stop', 'market_stop'] as const) {
              checkDeadline();
              total += count(
                (await c.getOrders({ status: 'active', type, side, pageSize: 1 })).data.totalNum,
              );
              if (total >= cap) return total;
            }
          }
          return total;
        },
        async submit() {
          return id((await c.submitOrder(m.payload)).data.orderId);
        },
      };
    }
    case 'coinbase': {
      if (m.market === 'perp') {
        const c = new CoinbaseGlobal(keys, network);
        return {
          async countOpenOrders() {
            return listLength(await c.getOpenOrders({ include_isolated: true }));
          },
          async submit() {
            const { order } = await c[m.method](m.payload);
            accepted(['open', 'filled', 'cancelled'].includes(order.order_state));
            return id(order.order_id);
          },
        };
      }
      const c = new Coinbase(keys, network);
      return {
        async countOpenOrders(cap) {
          let total = 0;
          let cursor: string | undefined;
          const seen = new Set<string>();
          do {
            checkDeadline();
            const page = await c.getOrders({
              order_status: ['OPEN', 'PENDING', 'QUEUED', 'CANCEL_QUEUED'],
              limit: Math.min(cap - total, 100),
              ...(cursor && { cursor }),
            });
            accepted(typeof page.has_next === 'boolean');
            total += listLength(page.orders);
            if (!page.has_next || total >= cap) break;
            cursor = page.cursor;
            accepted(cursor && !seen.has(cursor));
            seen.add(cursor);
          } while (total < cap);
          return total;
        },
        async submit() {
          const r = await c.submitOrder(m.payload);
          accepted(r.success === true);
          return id(r.success_response?.order_id);
        },
      };
    }
    case 'kraken': {
      if (m.market === 'spot') {
        const c = new KrakenSpot(keys, network);
        return {
          async countOpenOrders() {
            const { open } = (await c.getOpenOrders()).result;
            accepted(open && typeof open === 'object' && !Array.isArray(open));
            return Object.keys(open).length;
          },
          async submit() {
            return id((await c.submitOrder(m.payload)).result.txid[0]);
          },
        };
      }
      const c = new KrakenFutures(keys, network);
      return {
        async countOpenOrders() {
          return listLength((await c.getOpenOrders()).openOrders);
        },
        async submit() {
          const { sendStatus } = await c.submitOrder(m.payload);
          accepted(['placed', 'partiallyFilled', 'filled'].includes(sendStatus.status));
          return id(sendStatus.order_id);
        },
      };
    }
    case 'htx': {
      if (m.market === 'spot') {
        const c = new HtxSpot(keys, network);
        return {
          async countOpenOrders(cap) {
            const size = Math.min(cap, 500);
            const seen = new Set<string>();
            let from: string | undefined;
            while (seen.size < cap) {
              checkDeadline();
              const { data } = await c.getOpenOrders({
                'account-id': String(m.payload['account-id']), size, direct: 'next', ...(from && { from }),
              });
              const length = listLength(data);
              if (!from && (length < size || length >= cap)) return length;
              for (const row of data) seen.add(id(row.id));
              if (length < size || seen.size >= cap) break;
              const next = id(data[length - 1]!.id);
              accepted(next !== from);
              from = next;
            }
            return seen.size;
          },
          async submit() {
            return id((await c.submitOrder(m.payload)).data);
          },
        };
      }
      const c = new HtxFutures(keys, network);
      return {
        async countOpenOrders() {
          return (await c.getLinearSwapIsolatedOpenOrders()).data.total_size;
        },
        async submit() {
          return id((await c.submitLinearSwapIsolatedOrder(m.payload)).data.order_id_str);
        },
      };
    }
    case 'hyperliquid': {
      const c = new Hyperliquid(keys, network);
      return {
        async countOpenOrders() {
          return listLength(await c.getOpenOrders());
        },
        async submit() {
          const r =
            m.method === 'submitLimitOrder'
              ? await c.submitLimitOrder(m.payload)
              : await c.submitMarketOrder(m.payload);
          accepted(r.status === 'ok');
          const status = r.response.data.statuses[0];
          accepted(status && !('error' in status));
          return id('resting' in status ? status.resting.oid : status.filled.oid);
        },
      };
    }
  }
}

// Cancellation accepts only routing fields and an individual confirmed ID.
export async function cancelRecorded(record: TrackedOrder, orderId: string): Promise<void> {
  const { exchange, market, venueSymbol: symbol } = record;
  const keys = credentials(exchange, market);
  const network = { timeout: 12000 };
  const spot = market === 'spot';
  switch (exchange) {
    case 'gate': {
      const c = new Gate(keys, network);
      const result = spot
        ? await c.cancelSpotOrder({ order_id: orderId, currency_pair: symbol })
        : await c.cancelFuturesOrder({ settle: 'usdt', order_id: orderId });
      accepted(id(result.id) === orderId);
      break;
    }
    case 'kucoin':
      if (spot) accepted((await new KuSpot(keys, network).cancelHFOrder({ orderId, symbol })).data.orderId === orderId);
      else accepted((await new KuFutures(keys, network).cancelOrderById({ orderId })).data.cancelledOrderIds.includes(orderId));
      break;
    case 'coinbase':
      if (spot) {
        const { results } = await new Coinbase(keys, network).cancelOrders({ order_ids: [orderId] });
        accepted(results[0]?.success === true && results[0].order_id === orderId);
      } else accepted((await new CoinbaseGlobal(keys, network).cancelOrder({ order_id: orderId })).order_state === 'cancelled');
      break;
    case 'kraken':
      if (spot) accepted((await new KrakenSpot(keys, network).cancelOrder({ txid: orderId })).result.count === 1);
      else accepted((await new KrakenFutures(keys, network).cancelOrder({ order_id: orderId })).cancelStatus.status === 'cancelled');
      break;
    case 'htx':
      if (spot) accepted(id((await new HtxSpot(keys, network).cancelOrderById({ orderId })).data) === orderId);
      else {
        const r = await new HtxFutures(keys, network).cancelLinearSwapIsolatedOrder({ contract_code: symbol, order_id: orderId });
        accepted(r.data.successes === orderId);
      }
      break;
    case 'hyperliquid': {
      const oid = Number(orderId);
      accepted(Number.isSafeInteger(oid) && oid > 0 && String(oid) === orderId);
      const r = await new Hyperliquid(keys, network).cancelOrders({ cancels: [{ a: symbol, o: oid }] });
      accepted(r.status === 'ok' && r.response.data.statuses[0] === 'success');
    }
  }
}
