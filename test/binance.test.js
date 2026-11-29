// Live check against Binance public market data (skips when offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { binanceSnapshots, withBinance } from '../server/binance.js';
import { MockBroker } from '../server/broker.js';

test('Binance quotes BTC/ETH and demo fills crypto at the live price', async (t) => {
  let q;
  try { q = await binanceSnapshots(['BTC', 'ETH', 'NVDA']); } catch { return t.skip('offline'); }
  assert.deepEqual(q.map((x) => x.symbol).sort(), ['BTC', 'ETH']);
  assert.ok(q[0].last > 0);
  const b = withBinance(new MockBroker(), {});
  const snaps = await b.snapshots(['NVDA', 'BTC']);
  assert.deepEqual(snaps.map((s) => s.symbol), ['NVDA', 'BTC']);
  const live = snaps[1].last;
  const res = await b.submitOrder({ symbol: 'BTC', side: 'buy', qty: 0.01, type: 'market' });
  assert.equal(res.status, 'filled');
  assert.ok(Math.abs(res.filledPrice - live) / live < 0.01, 'filled near the Binance price');
  const pos = await b.positions();
  assert.equal(pos.find((p) => p.symbol === 'BTC').qty, 0.01);
});
