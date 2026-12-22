import type { CancelResult, OrderPlan } from './types.js';

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, i) => rows.reduce((w, row) => Math.max(w, row[i]!.length), header.length));
  return [headers, ...rows].map(row => row.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd()).join('\n');
}

export function formatPlanTable(plan: OrderPlan): string {
  const ids = plan.dryRun ? [] : ['Order ID', 'Client order ID'];
  return table(['Exchange', 'Venue symbol', 'Side', 'Type', 'Qty', 'Price', 'Est. USD', 'SDK method', ...ids, 'Status'], plan.legs.map(l => [
    l.exchange, l.venueSymbol ?? '-', l.side, l.type, l.qty ?? '-', l.price ?? l.referencePrice ?? '-', l.notionalUsd ?? '-',
    l.sdkMethod ?? '-', ...(plan.dryRun ? [] : [l.orderId ?? '-', l.clientOrderId ?? '-']),
    l.status + (l.error ? ' (' + l.error + ')' : ''),
  ]));
}

export function formatCancelTable(rows: CancelResult[]): string {
  if (!rows.length) return 'No tracked orders to cancel.';
  return table(['Exchange', 'Venue symbol', 'Order ID', 'Client order ID', 'Status'], rows.map(r => [
    r.exchange, r.venueSymbol, r.orderId ?? '-', r.clientOrderId, r.status + (r.error ? ' (' + r.error + ')' : ''),
  ]));
}
