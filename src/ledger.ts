import { open, readFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { OrderError } from './errors.js';
import { exchanges, type TrackedOrder } from './types.js';

export const defaultLedger = './multi-exchange-orders.json';

function validId(value: unknown): boolean {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}
function validEntry(value: unknown): value is TrackedOrder {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<TrackedOrder>;
  return exchanges.includes(r.exchange!) && (r.market === 'spot' || r.market === 'perp')
    && typeof r.venueSymbol === 'string' && /^[A-Z0-9_/-]{1,100}$/i.test(r.venueSymbol)
    && validId(r.clientOrderId) && typeof r.timestamp === 'string' && Number.isFinite(Date.parse(r.timestamp))
    && ((r.status === 'unconfirmed' && r.orderId === undefined)
      || ((r.status === 'submitted' || r.status === 'canceled') && validId(r.orderId)));
}

export async function readLedger(path: string, allowMissing = false): Promise<TrackedOrder[]> {
  let contents: string;
  try {
    contents = await readFile(path, 'utf8');
  } catch (e) {
    if (allowMissing && (e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new OrderError('Cannot read ledger file');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(contents); } catch { throw new OrderError('Invalid ledger JSON'); }
  if (!Array.isArray(parsed) || !parsed.every(validEntry)) throw new OrderError('Invalid ledger records');
  return parsed;
}

async function save(path: string, entries: TrackedOrder[]): Promise<void> {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(JSON.stringify(entries, null, 2) + '\n');
      await file.sync();
    } finally { await file.close(); }
    await rename(temp, path);
  } catch {
    await unlink(temp).catch(() => {});
    throw new OrderError('Cannot save ledger. Reconcile recorded client IDs before retrying');
  }
}

export interface Ledger {
  entries: TrackedOrder[];
  save(): Promise<void>;
}
export async function withLedger<T>(path: string, allowMissing: boolean, work: (ledger: Ledger) => Promise<T>): Promise<T> {
  const lockPath = path + '.lock';
  const lock = await open(lockPath, 'wx', 0o600).catch(e => {
    throw new OrderError(e.code === 'EEXIST' ? 'Ledger is locked by another operation' : 'Cannot lock ledger file');
  });
  try {
    const entries = await readLedger(path, allowMissing);
    // Venue requests finish independently. Serialize snapshots so an older write cannot replace a newer one.
    let tail: Promise<void> = Promise.resolve();
    return await work({ entries, save() {
      const current = tail.then(() => save(path, entries));
      tail = current.catch(() => {});
      return current;
    } });
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}
