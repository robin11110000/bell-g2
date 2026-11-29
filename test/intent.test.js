import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIntent, priceIntent } from '../server/intent.js';
import { checkOrder } from '../server/risk.js';

const ctx = { watchlist: ['NVDA', 'AAPL', 'TSLA', 'AMD'], positions: { TSLA: 30, AAPL: 15 } };

test('buy with relative limit under', () => {
  const r = parseIntent('buy 10 NVDA limit 5 under', ctx);
  assert.equal(r.ok, true);
  assert.deepEqual({ ...r.intent }, { kind: 'order', side: 'buy', symbol: 'NVDA', qty: 10, notional: null, type: 'limit', limit: null, offset: { amount: -5, pct: false } });
  const p = priceIntent(r.intent, 181.2);
  assert.equal(p.limit, 176.2);
  assert.equal(p.estValue, 1762);
});

test('spoken numbers and company names', () => {
  const r = parseIntent('Buy ten Nvidia at market', ctx);
  assert.equal(r.intent.symbol, 'NVDA');
  assert.equal(r.intent.qty, 10);
  assert.equal(r.intent.type, 'market');
});

test('sell half of a position', () => {
  const r = parseIntent('sell half my Tesla', ctx);
  assert.equal(r.intent.side, 'sell');
  assert.equal(r.intent.qty, 15);
});

test('close a position uses held size', () => {
  const r = parseIntent('close Apple', ctx);
  assert.equal(r.intent.side, 'sell');
  assert.equal(r.intent.qty, 15);
  assert.equal(r.intent.reason, 'close');
});

test('close with no position is rejected', () => {
  assert.equal(parseIntent('flatten AMD', ctx).ok, false);
});

test('dollar notional', () => {
  const r = parseIntent('buy 2k worth of AMD', ctx);
  assert.equal(r.intent.notional, 2000);
  const p = priceIntent(r.intent, 158.7);
  assert.equal(p.qty, 12);
});

test('absolute limit price', () => {
  const r = parseIntent('buy 5 AAPL limit 228.50', ctx);
  assert.equal(r.intent.type, 'limit');
  assert.equal(r.intent.limit, 228.5);
});

test('percent offset', () => {
  const r = parseIntent('buy 4 nvda 2 percent below', ctx);
  const p = priceIntent(r.intent, 200);
  assert.equal(p.limit, 196);
});

test('cancel phrase dismisses', () => {
  assert.equal(parseIntent('never mind', ctx).intent.kind, 'dismiss');
});

test('garbage is rejected', () => {
  assert.equal(parseIntent('what is the weather', ctx).ok, false);
});

const limits = { dailyLossCap: 500, maxOrderValue: 10000 };

test('risk: loss cap blocks new risk but allows reducing', () => {
  const acct = { dayPnl: -520, buyingPower: 50000 };
  assert.equal(checkOrder({ side: 'buy', qty: 1, estValue: 100 }, acct, limits, 0).ok, false);
  assert.equal(checkOrder({ side: 'sell', qty: 10, estValue: 1000 }, acct, limits, 30).ok, true);
  assert.equal(checkOrder({ side: 'sell', qty: 40, estValue: 4000 }, acct, limits, 30).ok, false, 'flipping short is new risk');
});

test('risk: max order value and buying power', () => {
  assert.equal(checkOrder({ side: 'buy', qty: 100, estValue: 18000 }, { dayPnl: 0, buyingPower: 50000 }, limits, 0).ok, false);
  assert.equal(checkOrder({ side: 'buy', qty: 10, estValue: 1800 }, { dayPnl: 0, buyingPower: 1000 }, limits, 0).ok, false);
  const ok = checkOrder({ side: 'buy', qty: 10, estValue: 1800 }, { dayPnl: -100, buyingPower: 50000 }, limits, 0);
  assert.equal(ok.ok, true);
  assert.equal(ok.lossRoom, 400);
});

test('crypto names map to Binance symbols, fractional qty', () => {
  const r = parseIntent('buy 0.05 bitcoin', { watchlist: ['BTC'] });
  assert.equal(r.intent.symbol, 'BTC');
  assert.equal(r.intent.qty, 0.05);
});
