import { OrderError } from './errors.js';
import { randomBytes, randomUUID, randomInt } from 'node:crypto';
import type { SubmitFuturesOrderReq, SubmitSpotOrderReq } from 'gateio-api';
import type { Order, SubmitHFOrderRequest } from 'kucoin-api';
import type { AdvTradeGlobalPlaceOrderRequest, SubmitAdvTradeOrderRequest } from 'coinbase-api';
import type { FuturesSendOrderParams, SpotSubmitOrderParams } from '@siebly/kraken-api';
import type { FuturesSubmitOrderReq, SpotV1OrderPlaceReq } from '@siebly/htx-api';
import type { SubmitLimitOrderRequest, SubmitMarketOrderRequest } from '@siebly/hyperliquid-api';
import { D, exactNumber, positive } from './rounding.js';
import { coinbasePerpetual, checkExchange, parseCanonicalSymbol, toExchangeSymbol } from './symbols.js';
import { gateSettlement } from './market-data.js';
import type { ExchangeId, MarketType, MappedSdkOrder, Numeric, UnifiedOrderRequest } from './types.js';

export const hyperliquidNotice =
  '@siebly/hyperliquid-api may set a referral code and can approve a 0.1% builder fee.';
export function validateUnifiedOrder(order: UnifiedOrderRequest): void {
  checkExchange(order.exchange);
  if (
    !['spot', 'perp'].includes(order.market) ||
    parseCanonicalSymbol(order.symbol, order.market).market !== order.market
  )
    throw new OrderError('Order market mismatch');
  if (!['buy', 'sell'].includes(order.side) || !['limit', 'market'].includes(order.type))
    throw new OrderError('Invalid side or order type');
  positive(order.quantity, 'quantity');
  if (order.type === 'limit') positive(order.price, 'limit price');
  else if (order.price !== undefined) throw new OrderError('Use referencePrice for market orders');
  if (order.timeInForce !== undefined && !['GTC', 'IOC', 'FOK', 'POST_ONLY'].includes(order.timeInForce))
    throw new OrderError('Invalid time in force');
  if (order.type === 'market' && order.timeInForce && order.timeInForce !== 'IOC')
    throw new OrderError('Market orders require IOC');
  if (order.reduceOnly !== undefined && typeof order.reduceOnly !== 'boolean')
    throw new OrderError('Invalid reduceOnly');
  if (order.reduceOnly && order.market !== 'perp')
    throw new OrderError('reduceOnly requires a perpetual contract');
  if (
    order.clientOrderId !== undefined &&
    (typeof order.clientOrderId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(order.clientOrderId))
  )
    throw new OrderError('Invalid client order ID');
}
export interface MappingContext {
  referencePrice?: Numeric;
  contractSize?: Numeric;
  accountId?: string;
}
function mapped<
  const E extends ExchangeId,
  const M extends MarketType,
  const P extends string,
  const C extends string,
  const K extends string,
  T extends object,
>(exchange: E, market: M, sdkPackage: P, clientClass: C, method: K, payload: T, warnings: string[] = []) {
  // Some SDK form encoders serialize an absent option as the literal string "undefined".
  for (const key in payload) {
    if (payload[key] === undefined) delete payload[key];
  }
  return { exchange, market, sdkPackage, clientClass, method, payload, warnings };
}

export function mapOrderToSdkPayload(
  order: UnifiedOrderRequest,
  context: MappingContext = {},
): MappedSdkOrder {
  validateUnifiedOrder(order);
  const { exchange, market, side, type, reduceOnly, clientOrderId } = order;
  const canonical = parseCanonicalSymbol(order.symbol, market);
  const symbol = toExchangeSymbol(exchange, canonical);
  const size = positive(order.quantity, 'quantity').toFixed();
  const price = type === 'limit' ? positive(order.price, 'price').toFixed() : undefined;
  const tif = order.timeInForce ?? (type === 'market' ? 'IOC' : 'GTC');
  const postOnly = tif === 'POST_ONLY';
  const contracts = () =>
    exactNumber(new D(size).div(positive(context.contractSize, 'base units per contract')));
  const quoteAmount = () =>
    type === 'market' && side === 'buy'
      ? positive(context.referencePrice, 'reference price').mul(size).toFixed()
      : size;
  switch (exchange) {
    case 'gate': {
      const text = clientOrderId === undefined ? undefined : 't-' + clientOrderId;
      if (text && text.length > 30) throw new OrderError('Gate client order ID exceeds 28 characters');
      const gateTif = ({ GTC: 'gtc', IOC: 'ioc', FOK: 'fok', POST_ONLY: 'poc' } as const)[tif];
      if (market === 'spot')
        return mapped(exchange, market, 'gateio-api', 'RestClient', 'submitSpotOrder', {
          currency_pair: symbol,
          account: 'spot',
          side,
          type,
          amount: quoteAmount(),
          price,
          time_in_force: gateTif,
          text,
        } satisfies SubmitSpotOrderReq);
      return mapped(exchange, market, 'gateio-api', 'RestClient', 'submitFuturesOrder', {
        settle: gateSettlement(canonical.quote),
        contract: symbol,
        size: contracts() * (side === 'sell' ? -1 : 1),
        price: price ?? '0',
        tif: gateTif,
        reduce_only: reduceOnly,
        text,
      } satisfies SubmitFuturesOrderReq);
    }
    case 'kucoin': {
      const clientOid = clientOrderId ?? randomUUID();
      if (market === 'spot')
        return mapped(exchange, market, 'kucoin-api', 'SpotClient', 'submitHFOrder', {
          symbol,
          clientOid,
          type,
          side,
          size,
          price,
          timeInForce: type === 'limit' && tif !== 'POST_ONLY' ? tif : undefined,
          postOnly: postOnly || undefined,
        } satisfies SubmitHFOrderRequest);
      if (tif === 'FOK') throw new OrderError('KuCoin futures does not support FOK');
      return mapped(exchange, market, 'kucoin-api', 'FuturesClient', 'submitOrder', {
        symbol,
        clientOid,
        type,
        side,
        size: contracts(),
        price,
        reduceOnly,
        timeInForce: type === 'limit' && tif !== 'POST_ONLY' ? tif : undefined,
        postOnly: postOnly || undefined,
      } satisfies Order);
    }
    case 'coinbase': {
      if (market === 'perp')
        return mapped(
          exchange,
          market,
          'coinbase-api',
          'CBAdvancedTradeGlobalClient',
          side === 'buy' ? 'submitBuy' : 'submitSell',
          {
            instrument_name: coinbasePerpetual(canonical.base),
            amount: exactNumber(new D(size)),
            type,
            price: price === undefined ? undefined : exactNumber(new D(price)),
            reduce_only: reduceOnly,
            post_only: postOnly || undefined,
            reject_post_only: postOnly || undefined,
            label: clientOrderId,
            time_in_force:
              tif === 'IOC' ? 'immediate_or_cancel' : tif === 'FOK' ? 'fill_or_kill' : 'good_til_cancelled',
          } satisfies AdvTradeGlobalPlaceOrderRequest,
        );
      const limit = { base_size: size, limit_price: price! };
      const config: SubmitAdvTradeOrderRequest['order_configuration'] =
        type === 'market'
          ? { market_market_ioc: { base_size: size } }
          : tif === 'IOC'
            ? { sor_limit_ioc: limit }
            : tif === 'FOK'
              ? { limit_limit_fok: limit }
              : { limit_limit_gtc: { ...limit, post_only: postOnly } };
      return mapped(exchange, market, 'coinbase-api', 'CBAdvancedTradeClient', 'submitOrder', {
        client_order_id: clientOrderId ?? randomUUID(),
        product_id: symbol,
        side: side === 'buy' ? 'BUY' : 'SELL',
        order_configuration: config,
      } satisfies SubmitAdvTradeOrderRequest);
    }
    case 'kraken': {
      if (market === 'spot')
        return mapped(exchange, market, '@siebly/kraken-api', 'SpotClient', 'submitOrder', {
          pair: symbol,
          type: side,
          ordertype: type,
          volume: size,
          price,
          cl_ord_id: clientOrderId,
          oflags: postOnly ? 'post' : undefined,
          timeinforce: type === 'limit' && tif !== 'POST_ONLY' ? tif : undefined,
        } satisfies SpotSubmitOrderParams);
      return mapped(exchange, market, '@siebly/kraken-api', 'DerivativesClient', 'submitOrder', {
        symbol,
        side,
        size: contracts(),
        limitPrice: price ? exactNumber(new D(price)) : undefined,
        orderType:
          type === 'market'
            ? 'mkt'
            : ({ POST_ONLY: 'post', FOK: 'fok', IOC: 'ioc', GTC: 'lmt' } as const)[tif],
        cliOrdId: clientOrderId,
        reduceOnly,
      } satisfies FuturesSendOrderParams);
    }
    case 'htx': {
      if (market === 'spot') {
        const suffix =
          type === 'market'
            ? 'market'
            : ({ POST_ONLY: 'limit-maker', FOK: 'limit-fok', IOC: 'ioc', GTC: 'limit' } as const)[tif];
        return mapped(
          exchange,
          market,
          '@siebly/htx-api',
          'SpotClient',
          'submitOrder',
          {
            'account-id': context.accountId ?? '<HTX_ACCOUNT_ID>',
            symbol,
            type: `${side}-${suffix}`,
            amount: quoteAmount(),
            price,
            'client-order-id': clientOrderId,
          } satisfies SpotV1OrderPlaceReq,
          context.accountId ? [] : ['Preview account placeholder. Live execution requires HTX_ACCOUNT_ID.'],
        );
      }
      const volume = contracts();
      if (!Number.isSafeInteger(volume)) throw new OrderError('HTX requires whole contracts');
      if (
        clientOrderId &&
        (!/^[1-9]\d*$/.test(clientOrderId) || !Number.isSafeInteger(Number(clientOrderId)))
      )
        throw new OrderError('HTX futures requires a positive safe integer client order ID');
      return mapped(exchange, market, '@siebly/htx-api', 'FuturesClient', 'submitLinearSwapIsolatedOrder', {
        contract_code: symbol,
        volume,
        direction: side,
        price,
        lever_rate: 1,
        offset: 'both',
        reduce_only: reduceOnly ? 1 : undefined,
        order_price_type:
          type === 'market'
            ? 'market'
            : ({ POST_ONLY: 'post_only', FOK: 'fok', IOC: 'ioc', GTC: 'limit' } as const)[tif],
        client_order_id: clientOrderId ? Number(clientOrderId) : randomInt(1, 2 ** 47),
      } satisfies FuturesSubmitOrderReq);
    }
    case 'hyperliquid': {
      if (tif === 'FOK') throw new OrderError('Hyperliquid does not support FOK');
      const id = clientOrderId ?? '0x' + randomBytes(16).toString('hex');
      if (!/^0x[0-9a-f]{32}$/i.test(id))
        throw new OrderError('Hyperliquid requires a 128-bit hex client order ID');
      const common = { symbol, side, size, reduceOnly, clientOrderId: id };
      if (type === 'market')
        return mapped(
          exchange,
          market,
          '@siebly/hyperliquid-api',
          'RestClient',
          'submitMarketOrder',
          {
            ...common,
            price: positive(context.referencePrice, 'reference price').toFixed(),
            maxSlippage: 0,
          } satisfies SubmitMarketOrderRequest,
          [hyperliquidNotice],
        );
      return mapped(
        exchange,
        market,
        '@siebly/hyperliquid-api',
        'RestClient',
        'submitLimitOrder',
        {
          ...common,
          price: price!,
          timeInForce: tif === 'IOC' ? 'IOC' : 'GTC',
          postOnly,
        } satisfies SubmitLimitOrderRequest,
        [hyperliquidNotice],
      );
    }
  }
}
