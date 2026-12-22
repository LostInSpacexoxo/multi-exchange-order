import { OrderError } from './errors.js';
import {
  exchanges,
  type ExchangeId,
  type CanonicalSymbol,
  type MarketType,
  type SymbolInput,
} from './types.js';

export function checkExchange(exchange: string): asserts exchange is ExchangeId {
  if (!exchanges.some((id) => id === exchange)) throw new OrderError('Unknown exchange');
}
function canonical(base: string, quote: string, market: MarketType): CanonicalSymbol {
  if (market !== 'spot' && market !== 'perp') throw new OrderError('Invalid market');
  if (![base, quote].every((s) => typeof s === 'string' && /^[a-z0-9]+$/i.test(s)))
    throw new OrderError('Invalid asset');
  const alias = (s: string) => ({ XBT: 'BTC', XDG: 'DOGE' })[s.toUpperCase()] ?? s.toUpperCase();
  if (alias(base) === alias(quote)) throw new OrderError('Base and quote must differ');
  return { base: alias(base), quote: alias(quote), market };
}
export function parseCanonicalSymbol(
  input: SymbolInput,
  defaultMarket: MarketType = 'spot',
): CanonicalSymbol {
  if (typeof input !== 'string') return canonical(input.base, input.quote, input.market);
  const raw = input.trim().toUpperCase();
  const perp = /^([A-Z0-9]+)-PERP$/.exec(raw);
  if (perp) return canonical(perp[1]!, 'USD', 'perp');
  const pair = /^([A-Z0-9]+)\/([A-Z0-9]+)(?::([A-Z0-9]+))?$/.exec(raw);
  if (!pair || (pair[3] && pair[2] !== pair[3]))
    throw new OrderError('Invalid canonical symbol or settlement currency');
  return canonical(pair[1]!, pair[2]!, pair[3] ? 'perp' : defaultMarket);
}
export function toExchangeSymbol(exchange: ExchangeId, input: SymbolInput): string {
  checkExchange(exchange);
  const { base, quote, market } = parseCanonicalSymbol(input);
  const perp = market === 'perp';
  const xbt = base === 'BTC' ? 'XBT' : base;
  switch (exchange) {
    case 'gate':
      return base + '_' + quote;
    case 'kucoin':
      return perp ? xbt + quote + 'M' : base + '-' + quote;
    case 'coinbase':
      if (perp && quote !== 'USD' && quote !== 'USDC')
        throw new OrderError('Coinbase Global Derivatives requires USD or USDC');
      return perp ? coinbasePerpetual(base) : base + '-' + quote;
    case 'kraken':
      return perp ? 'PF_' + xbt + quote : base + '/' + quote;
    case 'htx':
      return perp ? base + '-' + quote : (base + quote).toLowerCase();
    case 'hyperliquid':
      if (perp && quote !== 'USD' && quote !== 'USDC')
        throw new OrderError('Hyperliquid perps require USD or USDC');
      return perp ? base : base + '/' + quote;
  }
}
export function coinbasePerpetual(base: string): string {
  return base + '_USDC-PERPETUAL';
}
