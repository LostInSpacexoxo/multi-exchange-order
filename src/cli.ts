#!/usr/bin/env node
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { cancelTrackedOrders, executeMultiExchangeOrder, formatPlanTable } from './index.js';
import { OrderError, diagnostic } from './errors.js';
import { formatCancelTable } from './format.js';
import { checkVenues, splitQuantity, validateRequest } from './planner.js';
import { positive } from './rounding.js';
import { checkExchange } from './symbols.js';
import type { ExchangeId, MultiExchangeOrder, Weights } from './types.js';

const help = `multi-exchange-order

  order --exchanges LIST --symbol BASE/QUOTE --market spot|perp --side buy|sell
        --type limit|market --qty BASE_UNITS
        [--split equal|per-exchange|weights] [--weights gate:50,kucoin:50]
        [--price PRICE | --offset-bps BPS] [--tif GTC|IOC|FOK|POST_ONLY]
        [--timeout-ms 12000] [--max-notional-usd 100]
        [--max-total-notional-usd 250] [--max-open-orders 5]
  cancel [--exchanges LIST]

Both commands accept --format table|json, --ledger PATH and --live.
Dry-run is the default. The default ledger is ./multi-exchange-orders.json.
Exchanges: gate, kucoin, coinbase, kraken, htx, hyperliquid.
Limit orders require a price or offset. A negative offset is passive.
Equal splitting divides the total quantity. Per-exchange repeats it on every venue.`;

function parse(command: string, args: string[]) {
  const flags = ['exchanges', 'format', 'ledger'];
  if (command === 'order') flags.push('symbol', 'market', 'side', 'type', 'qty', 'split', 'weights',
    'price', 'offset-bps', 'tif', 'timeout-ms', 'max-notional-usd', 'max-total-notional-usd', 'max-open-orders');
  const options: NonNullable<ParseArgsConfig['options']> = { live: { type: 'boolean' } };
  for (const flag of flags) options[flag] = { type: 'string' };
  const normalized: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--offset-bps' && args[i + 1]?.startsWith('-') && !args[i + 1]?.startsWith('--'))
      normalized.push('--offset-bps=' + args[++i]);
    else normalized.push(args[i]!);
  }
  let parsed;
  try {
    parsed = parseArgs({ args: normalized, options, strict: true, tokens: true });
  } catch {
    throw new OrderError('Unknown option, unexpected argument or missing value. See --help');
  }
  const names = parsed.tokens.filter(t => t.kind === 'option').map(t => t.name);
  if (new Set(names).size !== names.length) throw new OrderError('Duplicate option');
  const str = (name: string) => {
    const value = parsed.values[name];
    if (value === '') throw new OrderError('Empty --' + name);
    return typeof value === 'string' ? value : undefined;
  };
  const required = (name: string) => {
    const value = str(name);
    if (!value) throw new OrderError('Missing --' + name);
    return value;
  };
  const format = str('format') ?? 'table';
  if (!['table', 'json'].includes(format)) throw new OrderError('Invalid --format');
  const selected = str('exchanges')?.split(',') as ExchangeId[] | undefined;
  if (selected) checkVenues(selected);
  const optionsCommon = { ledger: str('ledger'), live: parsed.values.live === true };
  if (command === 'cancel') return { command, format, cancel: { ...optionsCommon, exchanges: selected } } as const;
  if (!selected) throw new OrderError('Missing --exchanges');
  let weights: Weights | undefined;
  if (str('weights') !== undefined) {
    weights = {};
    for (const pair of required('weights').split(',')) {
      const [venue, weight, extra] = pair.split(':');
      if (!venue || !weight || extra !== undefined) throw new OrderError('Expected venue:weight pairs');
      checkExchange(venue);
      if (Object.hasOwn(weights, venue)) throw new OrderError('Duplicate weight');
      weights[venue] = weight;
    }
  }
  const order: MultiExchangeOrder = {
    exchanges: selected, symbol: required('symbol'), market: required('market') as MultiExchangeOrder['market'],
    side: required('side') as MultiExchangeOrder['side'], type: required('type') as MultiExchangeOrder['type'],
    qty: required('qty'), split: str('split') as MultiExchangeOrder['split'], weights,
    price: str('price'), offsetBps: str('offset-bps'), tif: str('tif') as MultiExchangeOrder['tif'],
    timeoutMs: Number(str('timeout-ms') ?? 12000),
  };
  validateRequest(order);
  splitQuantity(order.qty, selected, order.split, weights);
  const maxOpenOrders = Number(str('max-open-orders') ?? 5);
  if (!Number.isSafeInteger(maxOpenOrders) || maxOpenOrders < 1) throw new OrderError('Invalid --max-open-orders');
  const optionsLive = { ...optionsCommon, maxOpenOrders,
    maxNotionalUsd: positive(str('max-notional-usd') ?? 100, 'max-notional-usd').toFixed(),
    maxTotalNotionalUsd: positive(str('max-total-notional-usd') ?? 250, 'max-total-notional-usd').toFixed(),
  };
  return { command: 'order', order, format, optionsLive } as const;
}

async function main(args: string[]): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return 0;
  }
  const [command, ...flags] = args;
  let input;
  try {
    if (command !== 'cancel' && command !== 'order') throw new OrderError('Expected order or cancel. See --help');
    input = parse(command, flags);
  } catch (e) {
    console.error(diagnostic(e, 'Invalid arguments'));
    return 2;
  }
  try {
    if (input.cancel) {
      const rows = await cancelTrackedOrders(input.cancel);
      console.log(input.format === 'json' ? JSON.stringify(rows, null, 2) : formatCancelTable(rows));
      return Number(rows.some(r => r.error));
    }
    const plan = await executeMultiExchangeOrder(input.order, input.optionsLive);
    console.log(input.format === 'json' ? JSON.stringify(plan, null, 2) : formatPlanTable(plan));
    return Number(plan.legs.some(l => l.error));
  } catch (e) {
    console.error(diagnostic(e, 'Operation failed'));
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
