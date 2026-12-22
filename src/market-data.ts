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
import { D, positive } from './rounding.js';
import { coinbasePerpetual, parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import type { ExchangeId, InstrumentRules, MultiExchangeOrder, SymbolInput, TopOfBook } from './types.js';

function instrument(exchange: ExchangeId, input: SymbolInput) {
  const symbol = parseCanonicalSymbol(input);
  return { exchange, symbol, exchangeSymbol: toExchangeSymbol(exchange, symbol), market: symbol.market };
}
type Instrument = ReturnType<typeof instrument>;

export function gateSettlement(quote: string) {
  if (quote !== 'USDT') throw new OrderError('Only USDT-settled linear Gate contracts are supported');
  return 'usdt' as const;
}
function increment(decimals: number | undefined): string {
  if (decimals === undefined || !Number.isInteger(decimals) || Math.abs(decimals) > 30)
    throw new OrderError('Invalid instrument precision');
  return new D(10).pow(-decimals).toFixed();
}
function required<T>(row: T | undefined): T {
  if (!row) throw new OrderError('Instrument missing in public response');
  return row;
}
const decimal = (v: unknown) => positive(v, 'instrument value').toFixed();
function minima(quantity?: string | number, notional?: string | number) {
  return {
    ...(quantity == null || Number(quantity) === 0 ? {} : { minQuantity: decimal(quantity) }),
    ...(notional == null || Number(notional) === 0 ? {} : { minNotional: decimal(notional) }),
  };
}
type OrderKind = Pick<MultiExchangeOrder, 'side' | 'type' | 'tif'>;
async function lookup(i: Instrument, timeout: { timeout: number }, order: OrderKind) {
  const { exchange, exchangeSymbol: symbol, market } = i;
  const spot = market === 'spot';
  switch (exchange) {
    case 'gate': {
      const client = new Gate({}, timeout);
      if (spot) {
        const r = await client.getSpotCurrencyPair({ currency_pair: symbol });
        if (r.trade_status && r.trade_status !== 'tradable' && r.trade_status !== (order.side === 'buy' ? 'buyable' : 'sellable'))
          throw new OrderError('Instrument does not accept this side');
        return {
          tickSize: increment(r.precision),
          stepSize: increment(r.amount_precision),
          ...minima(r.min_base_amount, r.min_quote_amount),
        };
      }
      const r = await client.getFuturesContract({ settle: gateSettlement(i.symbol.quote), contract: symbol });
      if (r.in_delisting) throw new OrderError('Contract is delisting');
      if (r.type === 'inverse') throw new OrderError('Inverse contract');
      const contractSize = decimal(r.quanto_multiplier);
      const stepSize = new D(contractSize).mul(r.enable_decimal ? required(r.order_size_min) : 1).toFixed();
      return {
        tickSize: decimal(r.order_price_round),
        stepSize,
        contractSize,
        minQuantity: new D(contractSize).mul(required(r.order_size_min)).toFixed(),
      };
    }
    case 'kucoin': {
      if (spot) {
        const { data: r } = await new KuSpot({}, timeout).getSymbol({ symbol });
        if (r.enableTrading === false) throw new OrderError('Trading disabled');
        return {
          tickSize: decimal(r.priceIncrement),
          stepSize: decimal(r.baseIncrement),
          ...minima(r.baseMinSize, r.minFunds),
        };
      }
      const { data: r } = await new KuFutures({}, timeout).getSymbol({ symbol });
      if (r.isInverse) throw new OrderError('Inverse contract');
      return {
        tickSize: decimal(r.tickSize),
        stepSize: new D(decimal(r.multiplier)).mul(decimal(r.lotSize)).toFixed(),
        contractSize: decimal(r.multiplier),
      };
    }
    case 'coinbase': {
      if (!spot) {
        const r = await new CoinbaseGlobal({}, timeout).getInstrument({
          instrument_name: coinbasePerpetual(i.symbol.base),
        });
        if (r.is_active === false) throw new OrderError('Trading disabled');
        if (r.tick_size_steps && (!Array.isArray(r.tick_size_steps) || r.tick_size_steps.length))
          throw new OrderError('Tiered Coinbase ticks are unsupported');
        return {
          tickSize: decimal(r.tick_size),
          stepSize: decimal(r.contract_size),
          minQuantity: decimal(r.min_trade_amount),
        };
      }
      const r = await new Coinbase({}, timeout).getPublicProduct({ product_id: symbol });
      if (r.is_disabled || r.trading_disabled || r.cancel_only || r.auction_mode) throw new OrderError('Continuous trading unavailable');
      if (r.limit_only && order.type === 'market') throw new OrderError('Product requires a limit order');
      if (r.post_only && order.tif !== 'POST_ONLY') throw new OrderError('Product requires POST_ONLY');
      return {
        tickSize: decimal(r.price_increment || r.quote_increment),
        stepSize: decimal(r.base_increment),
        ...minima(r.base_min_size, r.quote_min_size),
      };
    }
    case 'kraken': {
      if (spot) {
        const { result } = await new KrakenSpot({}, timeout).getAssetPairs({ pair: symbol });
        const r = required(Object.values(result)[0]);
        return {
          tickSize: r.tick_size ? decimal(r.tick_size) : increment(r.pair_decimals),
          stepSize: increment(r.lot_decimals),
          ...minima(r.ordermin, r.costmin),
        };
      }
      const { instruments } = await new KrakenFutures({}, timeout).getInstruments();
      const r = required(instruments.find((x) => x.symbol.toUpperCase() === symbol));
      if (r.tradeable === false || r.type === 'futures_inverse') throw new OrderError('Tradable linear contract required');
      if (r.postOnly && order.tif !== 'POST_ONLY') throw new OrderError('Contract requires POST_ONLY');
      const contractSize = decimal(r.contractSize);
      return {
        tickSize: decimal(r.tickSize),
        stepSize: new D(contractSize).mul(increment(r.contractValueTradePrecision)).toFixed(),
        contractSize,
      };
    }
    case 'htx': {
      if (spot) {
        const { data } = await new HtxSpot({}, timeout).getMarketSymbolsSettings({ symbols: symbol });
        const r = required(data.find((x) => x.symbol === symbol));
        if (r.state && r.state !== 'online') throw new OrderError('Instrument is offline');
        const min = order.type === 'limit' ? r.lominoa : order.side === 'sell' ? r.smminoa : undefined;
        return { tickSize: increment(r.pp), stepSize: increment(r.ap), ...minima(min ?? r.minoa, r.minov) };
      }
      const { data } = await new HtxFutures({}, timeout).getLinearSwapContractInfo({ contract_code: symbol });
      const r = required(data.find((x) => x.contract_code === symbol));
      return {
        tickSize: decimal(r.price_tick),
        stepSize: decimal(r.contract_size),
        contractSize: decimal(r.contract_size),
      };
    }
    case 'hyperliquid': {
      const client = new Hyperliquid({}, timeout);
      let decimals: number;
      if (spot) {
        const { tokens, universe } = await client.getSpotMetadata();
        const matches = universe.filter((p) =>
          p.tokens.every(
            (id, idx) =>
              tokens.find((t) => t.index === id)?.name.toUpperCase() === [i.symbol.base, i.symbol.quote][idx],
          ),
        );
        if (matches.length !== 1) throw new OrderError('Unknown or ambiguous spot pair');
        decimals = required(tokens.find((t) => t.index === matches[0]!.tokens[0])).szDecimals;
      } else {
        const { universe } = await client.getPerpMetadata();
        decimals = required(universe.find((x) => x.name.toUpperCase() === symbol)).szDecimals;
      }
      return {
        tickSize: increment((spot ? 8 : 6) - decimals),
        stepSize: increment(decimals),
        minNotional: 10,
      };
    }
  }
}
export async function fetchInstrumentRules(
  exchange: ExchangeId,
  symbol: SymbolInput,
  timeoutMs: number,
  order: OrderKind,
): Promise<InstrumentRules> {
  const i = instrument(exchange, symbol);
  const rules = await lookup(i, { timeout: timeoutMs }, order);
  return {
    ...i,
    ...rules,
  };
}
type Levels = { bids: (readonly unknown[])[]; asks: (readonly unknown[])[] };
function levels(book: Levels) {
  return [book.bids[0]?.[0], book.asks[0]?.[0]] as const;
}
async function prices(i: Instrument, timeout: { timeout: number }): Promise<readonly [unknown, unknown]> {
  const { exchange, exchangeSymbol: symbol, market } = i;
  const spot = market === 'spot';
  switch (exchange) {
    case 'gate': {
      const client = new Gate({}, timeout);
      if (spot) return levels(await client.getSpotOrderBook({ currency_pair: symbol, limit: 1 }));
      const b = await client.getFuturesOrderBook({
        settle: gateSettlement(i.symbol.quote),
        contract: symbol,
        limit: 1,
      });
      return [b.bids[0]?.p, b.asks[0]?.p];
    }
    case 'kucoin':
      return levels(
        spot
          ? (await new KuSpot({}, timeout).getOrderBookLevel20({ symbol })).data
          : (await new KuFutures({}, timeout).getPartOrderBookLevel2Depth20({ symbol })).data,
      );
    case 'coinbase': {
      if (!spot) {
        const r = await new CoinbaseGlobal({}, timeout).getOrderBook({
          instrument_name: coinbasePerpetual(i.symbol.base),
          depth: 1,
        });
        return [r.best_bid_price, r.best_ask_price];
      }
      const { pricebook } = await new Coinbase({}, timeout).getPublicProductBook({
        product_id: symbol,
        limit: 1,
      });
      return [pricebook.bids[0]?.price, pricebook.asks[0]?.price];
    }
    case 'kraken':
      if (spot) {
        const { result } = await new KrakenSpot({}, timeout).getOrderBook({ pair: symbol, count: 1 });
        return levels(required(Object.values(result)[0]));
      }
      {
        const { orderBook } = await new KrakenFutures({}, timeout).getOrderbook({ symbol });
        return [
          Math.max(...orderBook.bids.map(([price]) => price)),
          Math.min(...orderBook.asks.map(([price]) => price)),
        ];
      }
    case 'htx':
      return levels(
        spot
          ? (await new HtxSpot({}, timeout).getMarketDepth({ symbol, type: 'step0' })).tick
          : (
              await new HtxFutures({}, timeout).getLinearSwapMarketDepth({
                contract_code: symbol,
                type: 'step0',
              })
            ).tick,
      );
    case 'hyperliquid': {
      const b = await new Hyperliquid({}, timeout).getOrderBook({ coin: symbol });
      return [b.levels[0][0]?.px, b.levels[1][0]?.px];
    }
  }
}
export async function fetchTopOfBook(exchange: ExchangeId, symbol: SymbolInput, timeoutMs: number): Promise<TopOfBook> {
  const i = instrument(exchange, symbol);
  const [bidValue, askValue] = await prices(i, { timeout: timeoutMs });
  const bid = positive(bidValue, 'bid'),
    ask = positive(askValue, 'ask');
  if (bid.gt(ask)) throw new OrderError('Crossed order book');
  return { bid: bid.toFixed(), ask: ask.toFixed() };
}
