export const exchanges = ['gate', 'kucoin', 'coinbase', 'kraken', 'htx', 'hyperliquid'] as const;
export type ExchangeId = (typeof exchanges)[number];
export type MarketType = 'spot' | 'perp';
export interface CanonicalSymbol {
  base: string;
  quote: string;
  market: MarketType;
}
export type SymbolInput = string | CanonicalSymbol;
export type Numeric = number | string;
export interface UnifiedOrderRequest {
  exchange: ExchangeId;
  symbol: SymbolInput;
  market: MarketType;
  side: 'buy' | 'sell';
  type: 'limit' | 'market';
  quantity: Numeric;
  price?: Numeric;
  timeInForce?: 'GTC' | 'IOC' | 'FOK' | 'POST_ONLY';
  reduceOnly?: boolean;
  clientOrderId?: string;
}
export interface InstrumentRules {
  exchange: ExchangeId;
  symbol: CanonicalSymbol;
  exchangeSymbol: string;
  market: MarketType;
  tickSize: Numeric;
  stepSize: Numeric;
  minQuantity?: Numeric;
  minNotional?: Numeric;
  contractSize?: Numeric;
}
export interface TopOfBook {
  bid: Numeric;
  ask: Numeric;
}

type Route<E, M, P, C, K, T> = {
  exchange: E;
  market: M;
  sdkPackage: P;
  clientClass: C;
  method: K;
  payload: T;
  warnings: string[];
};
export type MappedSdkOrder =
  | Route<
      'gate',
      'spot',
      'gateio-api',
      'RestClient',
      'submitSpotOrder',
      import('gateio-api').SubmitSpotOrderReq
    >
  | Route<
      'gate',
      'perp',
      'gateio-api',
      'RestClient',
      'submitFuturesOrder',
      import('gateio-api').SubmitFuturesOrderReq
    >
  | Route<
      'kucoin',
      'spot',
      'kucoin-api',
      'SpotClient',
      'submitHFOrder',
      import('kucoin-api').SubmitHFOrderRequest
    >
  | Route<'kucoin', 'perp', 'kucoin-api', 'FuturesClient', 'submitOrder', import('kucoin-api').Order>
  | Route<
      'coinbase',
      'perp',
      'coinbase-api',
      'CBAdvancedTradeGlobalClient',
      'submitBuy' | 'submitSell',
      import('coinbase-api').AdvTradeGlobalPlaceOrderRequest
    >
  | Route<
      'coinbase',
      'spot',
      'coinbase-api',
      'CBAdvancedTradeClient',
      'submitOrder',
      import('coinbase-api').SubmitAdvTradeOrderRequest
    >
  | Route<
      'kraken',
      'spot',
      '@siebly/kraken-api',
      'SpotClient',
      'submitOrder',
      import('@siebly/kraken-api').SpotSubmitOrderParams
    >
  | Route<
      'kraken',
      'perp',
      '@siebly/kraken-api',
      'DerivativesClient',
      'submitOrder',
      import('@siebly/kraken-api').FuturesSendOrderParams
    >
  | Route<
      'htx',
      'spot',
      '@siebly/htx-api',
      'SpotClient',
      'submitOrder',
      import('@siebly/htx-api').SpotV1OrderPlaceReq
    >
  | Route<
      'htx',
      'perp',
      '@siebly/htx-api',
      'FuturesClient',
      'submitLinearSwapIsolatedOrder',
      import('@siebly/htx-api').FuturesSubmitOrderReq
    >
  | Route<
      'hyperliquid',
      MarketType,
      '@siebly/hyperliquid-api',
      'RestClient',
      'submitLimitOrder',
      import('@siebly/hyperliquid-api').SubmitLimitOrderRequest
    >
  | Route<
      'hyperliquid',
      MarketType,
      '@siebly/hyperliquid-api',
      'RestClient',
      'submitMarketOrder',
      import('@siebly/hyperliquid-api').SubmitMarketOrderRequest
    >;

export type SplitMode = 'equal' | 'per-exchange' | 'weights';
export type Weights = Partial<Record<ExchangeId, Numeric>>;

export interface MultiExchangeOrder {
  exchanges: readonly ExchangeId[];
  symbol: string;
  market: MarketType;
  side: UnifiedOrderRequest['side'];
  type: UnifiedOrderRequest['type'];
  qty: Numeric;
  split?: SplitMode;
  weights?: Weights;
  price?: Numeric;
  offsetBps?: Numeric;
  tif?: UnifiedOrderRequest['timeInForce'];
  timeoutMs?: number;
}

export interface ExecutionOptions {
  live?: boolean;
  ledger?: string;
  maxNotionalUsd?: Numeric;
  maxTotalNotionalUsd?: Numeric;
  maxOpenOrders?: number;
}

export interface OrderLeg {
  exchange: ExchangeId;
  venueSymbol?: string;
  side: MultiExchangeOrder['side'];
  type: MultiExchangeOrder['type'];
  qty?: string;
  price?: string;
  referencePrice?: string;
  notionalUsd?: string;
  sdkMethod?: string;
  status: 'preview' | 'error' | 'blocked' | 'submitted' | 'unconfirmed';
  error?: string;
  orderId?: string;
  clientOrderId?: string;
}

export interface OrderPlan {
  dryRun: boolean;
  legs: OrderLeg[];
}

export interface TrackedOrder {
  exchange: ExchangeId;
  market: MarketType;
  venueSymbol: string;
  clientOrderId: string;
  timestamp: string;
  orderId?: string;
  status: 'unconfirmed' | 'submitted' | 'canceled';
}

export interface CancelOptions {
  ledger?: string;
  live?: boolean;
  exchanges?: readonly ExchangeId[];
}

export interface CancelResult {
  exchange: ExchangeId;
  venueSymbol: string;
  orderId?: string;
  clientOrderId: string;
  status: 'would-cancel' | 'canceled' | 'error';
  error?: string;
}
