import { OrderError, diagnostic, within } from './errors.js';
import { defaultLedger, withLedger } from './ledger.js';
import { hyperliquidNotice, mapOrderToSdkPayload } from './mappers.js';
import { planMultiExchangeOrder, prepare } from './planner.js';
import { D, positive } from './rounding.js';
import { credentials, sdkTransport, type OrderTransport } from './transport.js';
import type { ExecutionOptions, MultiExchangeOrder, OrderLeg, OrderPlan, TrackedOrder } from './types.js';

function block(legs: OrderLeg[], reason: string): void {
  for (const leg of legs) {
    if (leg.status === 'preview') {
      leg.status = 'blocked';
      leg.error = reason;
    }
  }
}

export async function executeMultiExchangeOrder(input: MultiExchangeOrder, options: ExecutionOptions = {}): Promise<OrderPlan> {
  if (options.live !== true) return planMultiExchangeOrder(input);
  const request = structuredClone(input);
  if (request.exchanges.includes('hyperliquid')) console.error(hyperliquidNotice);
  const { maxOpenOrders = 5, ledger = defaultLedger } = options;
  const perLeg = positive(options.maxNotionalUsd ?? 100, 'max-notional-usd');
  const combined = positive(options.maxTotalNotionalUsd ?? 250, 'max-total-notional-usd');
  if (!Number.isSafeInteger(maxOpenOrders) || maxOpenOrders < 1) throw new OrderError('Invalid max-open-orders');
  const rows = await prepare(request);
  const legs = rows.map(r => r.leg);
  const result = { dryRun: false, legs };
  const total = legs.reduce((sum, l) => sum.plus(l.notionalUsd ?? 0), new D(0));
  for (const leg of legs) {
    if (leg.notionalUsd && perLeg.lt(leg.notionalUsd)) {
      leg.status = 'error';
      leg.error = `Estimated USD ${leg.notionalUsd} exceeds --max-notional-usd ${perLeg.toFixed()}`;
    }
  }
  if (total.gt(combined)) {
    const reason = `Estimated total USD ${total.toFixed()} exceeds --max-total-notional-usd ${combined.toFixed()}`;
    for (const leg of legs) {
      if (leg.error) leg.error += '. ' + reason;
    }
    block(legs, reason);
  }
  if (legs.some(l => l.status !== 'preview')) {
    block(legs, 'Batch failed pre-flight');
    return result;
  }

  return withLedger(ledger, true, async journal => {
    const timeout = request.timeoutMs ?? 12000;
    const ready = await Promise.all(rows.map(async ({ order, rules, reference, leg }) => {
      try {
        const keys = credentials(leg.exchange, request.market);
        const mapped = mapOrderToSdkPayload(order!, { referencePrice: reference, contractSize: rules!.contractSize, accountId: keys.accountId });
        const session = sdkTransport(mapped, keys, timeout);
        const count = await within(session.countOpenOrders(maxOpenOrders), timeout, 'Open-order check');
        if (!Number.isSafeInteger(count) || count < 0) throw new OrderError('Invalid open-order count');
        if (count >= maxOpenOrders) throw new OrderError(`Open orders ${count} already reach --max-open-orders ${maxOpenOrders}`);
        const clientOrderId = mapped.exchange === 'gate' ? mapped.payload.text! : order!.clientOrderId!;
        const record: TrackedOrder = {
          exchange: leg.exchange, market: request.market, venueSymbol: leg.venueSymbol!, clientOrderId,
          timestamp: new Date().toISOString(), status: 'unconfirmed',
        };
        return { leg, session, record };
      } catch (e) {
        leg.status = 'error';
        leg.error = diagnostic(e, 'Unable to verify credentials or open orders');
      }
    }));
    if (ready.some(r => !r)) {
      block(legs, 'Batch failed pre-flight');
      return result;
    }
    const submissions = ready.filter((r): r is { leg: OrderLeg; session: OrderTransport; record: TrackedOrder } => r !== undefined);
    journal.entries.push(...submissions.map(r => r.record));
    await journal.save();
    await Promise.all(submissions.map(async ({ leg, session, record }) => {
      leg.clientOrderId = record.clientOrderId;
      try {
        record.orderId = await session.submit();
        record.status = 'submitted';
        leg.orderId = record.orderId;
        leg.status = 'submitted';
      } catch {
        leg.status = 'unconfirmed';
        leg.error = 'Submission unconfirmed. Reconcile the client order ID before retrying';
        return;
      }
      try { await journal.save(); }
      catch (e) { leg.error = diagnostic(e, 'Could not persist confirmed order ID'); }
    }));
    return result;
  });
}
