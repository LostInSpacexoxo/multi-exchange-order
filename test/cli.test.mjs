import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function cli(...args) {
  return spawnSync(process.execPath, ['--import', './test/market-fixture.mjs', 'dist/cli.js', ...args], { encoding: 'utf8' });
}
const order = ['order','--exchanges','gate,kucoin','--symbol','BTC/USDT','--market','spot','--side','buy','--type','limit','--qty','1'];

test('CLI help, negative offset, weighted JSON and table output', () => {
  const help = cli('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--max-total-notional-usd/);
  const result = cli(...order, '--split','weights','--weights','gate:3,kucoin:1','--offset-bps','-50','--format','json');
  assert.equal(result.status, 0, result.stderr);
  const json = JSON.parse(result.stdout);
  assert.equal(json.dryRun, true);
  assert.deepEqual(json.legs.map(l => [l.qty, l.price]), [['0.75','99.61'], ['0.25','99.6']]);
  assert.match(cli(...order, '--price','100','--split','per-exchange').stdout, /SDK method.*Status/);
});

test('invalid commands and options exit 2 before trading', () => {
  for (const flags of [
    ['cancel-all'], ['cancel','--order-id','42'], [...order,'--price','100','--live=true'],
    [...order,'--price','100','--offset-bps','-50'], [...order,'--qty','2'], [...order,'--price',''],
    [...order,'--price','100','--max-open-orders','0'],
    [...order,'--split','weights','--weights','gate:1,gate:1','--price','100'],
  ]) {
    const result = cli(...flags);
    assert.equal(result.status, 2, flags.join(' '));
    assert.ok(result.stderr);
  }
});

test('refused live request emits disclosure on stderr and leg errors in JSON, exits 1', () => {
  const r = cli('order','--exchanges','hyperliquid','--symbol','BTC/USDC','--market','spot','--side','buy',
    '--type','limit','--qty','2','--price','100','--live','--format','json');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /referral code.*0\.1% builder fee/);
  assert.match(JSON.parse(r.stdout).legs[0].error, /200 exceeds --max-notional-usd 100/);
});

test('CLI cancel defaults to listing ledger IDs and reports unreadable ledger', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'multi-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = join(dir, 'ledger.json');
  assert.equal(cli('cancel','--ledger',ledger).status, 1);
  await writeFile(ledger, JSON.stringify([{ exchange: 'gate', market:'spot', venueSymbol:'BTC_USDT',
    orderId:'offline-order', clientOrderId:'offline-client', timestamp:new Date().toISOString(), status:'submitted' }]));
  const r = cli('cancel','--ledger',ledger,'--format','json');
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout)[0].status, 'would-cancel');
});
