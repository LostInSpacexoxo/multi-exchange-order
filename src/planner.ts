import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { Coinbase, HtxSpot } from './clients.js';
import { diagnostic, OrderError, within } from './errors.js';
import { fetchInstrumentRules, fetchTopOfBook } from './market-data.js';
import { mapOrderToSdkPayload } from './mappers.js';
import { D, positive, roundOrderToInstrument } from './rounding.js';
import { checkExchange, parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import type {
  ExchangeId, InstrumentRules, MultiExchangeOrder, Numeric, OrderLeg, OrderPlan,
  SplitMode, UnifiedOrderRequest, Weights,
} from './types.js';

export function checkVenues(venues: readonly ExchangeId[]): void {
  if (!Array.isArray(venues) || !venues.length || new Set(venues).size !== venues.length)
    throw new OrderError('Select at least one exchange and list each exchange once');
  venues.forEach(checkExchange);
}

export function splitQuantity(qty: Numeric, venues: readonly ExchangeId[], mode: SplitMode = 'equal', weights?: Weights): Partial<Record<ExchangeId, string>> {
  checkVenues(venues);
  const total = positive(qty, 'qty');
  if (!['equal', 'per-exchange', 'weights'].includes(mode)) throw new OrderError('Invalid split mode');
  if (mode === 'weights') {
    if (!weights || Object.keys(weights).length !== venues.length || !venues.every(v => Object.hasOwn(weights, v)))
      throw new OrderError('Provide exactly one positive weight per selected exchange');
  } else if (weights !== undefined) throw new OrderError('Weights require --split weights');
  const parts = venues.map(v => mode === 'weights' ? positive(weights![v], 'weight') : new D(1));
  const sum = parts.reduce((a, b) => a.plus(b));
  return Object.fromEntries(venues.map((v, i) => [
    v, (mode === 'per-exchange' ? total : total.mul(parts[i]!).div(sum).toSignificantDigits(128)).toFixed(),
  ]));
}

export function validateRequest(request: MultiExchangeOrder) {
  const { price, offsetBps, type, tif, timeoutMs = 12000 } = request;
  if (!['buy', 'sell'].includes(request.side) || !['limit', 'market'].includes(type)) throw new OrderError('Invalid side or type');
  if (type === 'limit' && (price === undefined) === (offsetBps === undefined))
    throw new OrderError('Limit orders require exactly one of --price and --offset-bps');
  if (type === 'market' && (price !== undefined || offsetBps !== undefined || (tif && tif !== 'IOC')))
    throw new OrderError('Market orders use IOC and take no limit price or offset');
  if (tif !== undefined && !['GTC', 'IOC', 'FOK', 'POST_ONLY'].includes(tif)) throw new OrderError('Invalid time in force');
  if (price !== undefined) positive(price, 'price');
  if (offsetBps !== undefined && !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(String(offsetBps))) throw new OrderError('Invalid offset in basis points');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) throw new OrderError('Invalid timeout in milliseconds');
  const symbol = parseCanonicalSymbol(request.symbol, request.market);
  if (symbol.market !== request.market) throw new OrderError('Market and symbol disagree');
  if (!['USD', 'USDT', 'USDC'].includes(symbol.quote)) throw new OrderError('USD estimates require a USD, USDT or USDC quote');
  return { timeoutMs, symbol };
}

export interface PreparedLeg {
  leg: OrderLeg;
  order?: UnifiedOrderRequest;
  rules?: InstrumentRules;
  reference?: string;
}

export function clientId(exchange: ExchangeId, market: MultiExchangeOrder['market']): string {
  // Some SDKs rewrite or log IDs without their own prefix. Persist the actual wire ID.
  if (exchange === 'coinbase') return new Coinbase().generateNewOrderId();
  if (exchange === 'htx' && market === 'spot') return new HtxSpot().generateNewOrderID();
  if (exchange === 'hyperliquid') return '0x' + randomBytes(16).toString('hex');
  if (exchange === 'htx' && market === 'perp') return String(randomInt(1, 2 ** 47));
  if (exchange === 'gate') return randomBytes(12).toString('hex');
  return randomUUID();
}

export async function prepare(request: MultiExchangeOrder): Promise<PreparedLeg[]> {
  const { timeoutMs, symbol } = validateRequest(request);
  const parts = splitQuantity(request.qty, request.exchanges, request.split, request.weights);
  return Promise.all(request.exchanges.map(async (exchange): Promise<PreparedLeg> => {
    const { market, side, type } = request;
    const leg: OrderLeg = { exchange, side, type, status: 'preview' };
    try {
      leg.venueSymbol = toExchangeSymbol(exchange, symbol);
      const [rules, book] = await within(Promise.all([
        fetchInstrumentRules(exchange, symbol, timeoutMs, request).catch(e => { throw new OrderError(diagnostic(e, 'Instrument rules unavailable')); }),
        fetchTopOfBook(exchange, symbol, timeoutMs).catch(e => { throw new OrderError(diagnostic(e, 'Top of book unavailable')); }),
      ]), timeoutMs, 'Market data');
      const reference = String(side === 'buy' ? book.ask : book.bid);
      let price = request.price;
      if (request.offsetBps !== undefined) {
        const anchor = new D(side === 'buy' ? book.bid : book.ask);
        const offset = new D(request.offsetBps).div(10000);
        price = anchor.mul(side === 'buy' ? offset.plus(1) : new D(1).minus(offset)).toFixed();
      }
      const order = roundOrderToInstrument({
        exchange, symbol, market, side, type, price, quantity: parts[exchange]!, timeInForce: request.tif,
        clientOrderId: clientId(exchange, market),
      }, rules, reference);
      const mapped = mapOrderToSdkPayload(order, { referencePrice: reference, contractSize: rules.contractSize });
      leg.qty = String(order.quantity);
      if (type === 'market') leg.referencePrice = reference;
      if (order.price !== undefined) leg.price = String(order.price);
      // A marketable sell can execute at a higher bid than its limit. Include that value in the cap.
      const estimate = side === 'sell' ? D.max(order.price ?? reference, reference) : order.price ?? reference;
      leg.notionalUsd = new D(order.quantity).mul(estimate).toFixed();
      leg.sdkMethod = mapped.clientClass + '.' + mapped.method;
      return { leg, order, rules, reference };
    } catch (e) {
      return { leg: { ...leg, status: 'error', error: diagnostic(e, 'Unable to prepare order') } };
    }
  }));
}

export async function planMultiExchangeOrder(request: MultiExchangeOrder): Promise<OrderPlan> {
  const rows = await prepare(structuredClone(request));
  return { dryRun: true, legs: rows.map(row => row.leg) };
}
