import { diagnostic } from './errors.js';
import { defaultLedger, readLedger, withLedger } from './ledger.js';
import { hyperliquidNotice } from './mappers.js';
import { checkVenues } from './planner.js';
import { cancelRecorded } from './transport.js';
import type { CancelOptions, CancelResult, TrackedOrder } from './types.js';

export async function cancelTrackedOrders(options: CancelOptions = {}): Promise<CancelResult[]> {
  const { live, exchanges, ledger = defaultLedger } = structuredClone(options);
  if (exchanges) checkVenues(exchanges);
  const announce = live === true && exchanges?.includes('hyperliquid');
  if (announce) console.error(hyperliquidNotice);
  async function process(entries: TrackedOrder[], save?: () => Promise<void>) {
    const selected = entries.filter(r => r.status !== 'canceled' && (!exchanges || exchanges.includes(r.exchange)));
    if (live === true && !announce && selected.some(r => r.exchange === 'hyperliquid')) console.error(hyperliquidNotice);
    const results: CancelResult[] = [];
    for (const record of selected) {
      const { exchange, venueSymbol, orderId, clientOrderId } = record;
      const row: CancelResult = { exchange, venueSymbol, orderId, clientOrderId, status: 'would-cancel' };
      if (!orderId) {
        row.status = 'error';
        row.error = 'Unconfirmed submission. Reconcile the client order ID with the venue';
      } else if (save) {
        try {
          await cancelRecorded(record, orderId);
          record.status = 'canceled';
          row.status = 'canceled';
          await save();
        } catch (e) {
          row.error = diagnostic(e, 'Cancellation unconfirmed. Check the venue before retrying');
          if (record.status !== 'canceled') row.status = 'error';
        }
      }
      results.push(row);
    }
    return results;
  }
  if (live !== true) return process(await readLedger(ledger));
  return withLedger(ledger, false, journal => process(journal.entries, journal.save));
}
