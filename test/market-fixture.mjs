// Fixed SDK responses for offline tests and the reproducible README preview.
import { Gate, KuSpot, KuFutures, Coinbase, CoinbaseGlobal, KrakenSpot, KrakenFutures,
  HtxSpot, HtxFutures, Hyperliquid } from '../dist/clients.js';

import { Socket } from 'node:net';

// A newly added SDK method must fail the test before it can contact an exchange.
Socket.prototype.connect = function () { throw new Error('Network disabled by offline fixture'); };

const book = { bids: [['100.12', '3']], asks: [['100.34', '3']] };
const fixed = value => async () => structuredClone(value);
Object.assign(Gate.prototype, {
  getSpotCurrencyPair: fixed({ precision: 2, amount_precision: 3, min_base_amount: '0.001', min_quote_amount: '1' }),
  getSpotOrderBook: fixed(book),
  getFuturesContract: fixed({ quanto_multiplier: '0.003', order_size_min: 1, order_price_round: '0.1' }),
  getFuturesOrderBook: fixed({ bids: [{ p: '100.12' }], asks: [{ p: '100.34' }] }),
});
Object.assign(KuSpot.prototype, {
  getSymbol: fixed({ data: { priceIncrement: '0.1', baseIncrement: '0.001', baseMinSize: '0.001', minFunds: '1' } }),
  getOrderBookLevel20: fixed({ data: book }),
});
Object.assign(KuFutures.prototype, {
  getSymbol: fixed({ data: { tickSize: '0.1', multiplier: '0.003', lotSize: 1 } }),
  getPartOrderBookLevel2Depth20: fixed({ data: book }),
});
Object.assign(Coinbase.prototype, {
  getPublicProduct: fixed({ price_increment: '0.01', base_increment: '0.001' }),
  getPublicProductBook: fixed({ pricebook: { bids: [{ price: '100.12' }], asks: [{ price: '100.34' }] } }),
});
Object.assign(CoinbaseGlobal.prototype, {
  getInstrument: fixed({ tick_size: 0.1, contract_size: 0.001, min_trade_amount: 0.001 }),
  getOrderBook: fixed({ best_bid_price: 100.12, best_ask_price: 100.34 }),
});
Object.assign(KrakenSpot.prototype, {
  getAssetPairs: fixed({ result: { pair: { tick_size: '0.01', lot_decimals: 3 } } }),
  getOrderBook: fixed({ result: { pair: book } }),
});
Object.assign(KrakenFutures.prototype, {
  getInstruments: fixed({ instruments: [{ symbol: 'PF_XBTUSD', tickSize: 0.1, contractSize: 1, contractValueTradePrecision: 3 }] }),
  getOrderbook: fixed({ orderBook: { bids: [[100.12, 3]], asks: [[100.34, 3]] } }),
});
Object.assign(HtxSpot.prototype, {
  getMarketSymbolsSettings: async ({ symbols }) => ({ data: [{ symbol: symbols, pp: 2, ap: 3, minov: 1 }] }),
  getMarketDepth: fixed({ tick: book }),
});
Object.assign(HtxFutures.prototype, {
  getLinearSwapContractInfo: async ({ contract_code }) => ({ data: [{ contract_code, price_tick: 0.1, contract_size: 0.003 }] }),
  getLinearSwapMarketDepth: fixed({ tick: book }),
});
Object.assign(Hyperliquid.prototype, {
  getSpotMetadata: fixed({ tokens: [{ index: 0, name: 'USDC', szDecimals: 2 }, { index: 1, name: 'BTC', szDecimals: 3 }],
    universe: [{ tokens: [1, 0] }] }),
  getPerpMetadata: fixed({ universe: [{ name: 'BTC', szDecimals: 3 }] }),
  getOrderBook: fixed({ levels: [[{ px: '100.12' }], [{ px: '100.34' }]] }),
});
