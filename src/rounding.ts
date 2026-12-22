import { OrderError } from './errors.js';
import { Decimal } from 'decimal.js';
import { parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import type { InstrumentRules, Numeric, UnifiedOrderRequest } from './types.js';

export const D = Decimal.clone({ precision: 512, rounding: Decimal.ROUND_DOWN });
export function positive(value: unknown, label: string): Decimal {
  if (
    (typeof value !== 'number' && typeof value !== 'string') ||
    !/^\d*\.?\d+(e[+-]?\d+)?$/i.test(String(value))
  )
    throw new OrderError(label + ' must be a positive decimal');
  const n = new D(value);
  if (!n.isFinite() || !n.gt(0) || n.sd() > 128 || Math.abs(n.e) > 100)
    throw new OrderError('Invalid ' + label);
  return n;
}
export function exactNumber(d: Decimal): number {
  const n = d.toNumber();
  if (!Number.isFinite(n) || !d.eq(n)) throw new OrderError('Value exceeds numeric precision');
  return n;
}
export function roundPrice(price: Numeric, rules: InstrumentRules, side: 'buy' | 'sell' = 'buy'): string {
  const p = positive(price, 'price');
  let tick = positive(rules.tickSize, 'tickSize');
  // Hyperliquid allows integer prices or five significant digits within its decimal limit.
  if (rules.exchange === 'hyperliquid') tick = D.max(tick, D.min(1, new D(10).pow(p.e - 4)));
  const units = p.div(tick);
  return positive((side === 'sell' ? units.ceil() : units.floor()).mul(tick).toString(), 'rounded price').toFixed();
}
export function roundQuantity(qty: Numeric, rules: InstrumentRules): string {
  const step = positive(rules.stepSize, 'stepSize');
  const result = positive(qty, 'quantity').div(step).floor().mul(step);
  const minimum = D.max(step, rules.minQuantity ?? 0);
  if (result.lt(minimum)) throw new OrderError(`Rounded quantity ${result.toFixed()} is below minimum quantity ${minimum.toFixed()}`);
  return result.toFixed();
}
export function roundOrderToInstrument(
  order: UnifiedOrderRequest,
  rules: InstrumentRules,
  referencePrice?: Numeric,
): UnifiedOrderRequest {
  const symbol = parseCanonicalSymbol(order.symbol, order.market);
  if (
    rules.exchange !== order.exchange ||
    rules.market !== order.market ||
    symbol.market !== order.market ||
    rules.exchangeSymbol !== toExchangeSymbol(order.exchange, symbol)
  )
    throw new OrderError('Instrument rules mismatch');
  const quantity = roundQuantity(order.quantity, rules);
  const price = order.price === undefined ? undefined : roundPrice(order.price, rules, order.side);
  if (rules.minNotional !== undefined) {
    const value = positive(price ?? referencePrice, 'reference price').mul(quantity);
    if (value.lt(rules.minNotional))
      throw new OrderError(`Rounded notional ${value.toFixed()} is below minimum notional ${rules.minNotional}`);
  }
  return { ...order, quantity, ...(price === undefined ? {} : { price }) };
}
