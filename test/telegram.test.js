// Drives the Telegram bot with a fake Telegram API to check per-user accounts and /connect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.js';
import { Accounts, OWNER } from '../server/accounts.js';
import { startTelegram } from '../server/telegram.js';

function fakeTelegram(updates) {
  const sent = [];
  const answers = [];
  let served = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).includes('api.telegram.org')) return realFetch(url, opts);
    const method = String(url).split('/').pop();
    const body = JSON.parse(opts.body);
    if (method === 'getUpdates') {
      if (!served) { served = true; return { json: async () => ({ ok: true, result: updates }) }; }
      await new Promise((r) => setTimeout(r, 50));
      return { json: async () => ({ ok: true, result: [] }) };
    }
    if (method === 'sendMessage') sent.push(body);
    if (method === 'answerCallbackQuery') answers.push(body);
    return { json: async () => ({ ok: true, result: {} }) };
  };
  return { sent, answers, restore: () => { globalThis.fetch = realFetch; } };
}

const msg = (id, from, text) => ({ update_id: id, message: { chat: { id: from.id }, from, text } });
const tap = (id, from, data) => ({ update_id: id, callback_query: { id: `cb${id}`, from, data, message: { chat: { id: from.id }, message_id: 1 } } });

test('each Telegram user gets their own account; waitlist for unwired brokers', async () => {
  const alice = { id: 111, first_name: 'Alice', username: 'alice' };
  const bob = { id: 222, first_name: 'Bob', username: 'bob' };
  const owner = { id: 333, first_name: 'Owner', username: 'theowner' };
  const tg = fakeTelegram([
    msg(1, alice, '/start'),
    msg(2, alice, '/watch MSFT'),
    msg(3, bob, '/board'),
    tap(4, bob, 'cx:ibkr'),
    tap(5, alice, 'cx:ibkr'),
    tap(6, alice, 'cx:alpaca'),
    msg(7, alice, 'buy 5 AMD'),
    msg(8, owner, '/start'),
  ]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'bell-')), 'store.json'));
  const accounts = new Accounts({ store, env: { TELEGRAM_OWNER: '@theowner' } });
  const stop = startTelegram({ token: 'x', accounts, store });
  await new Promise((r) => setTimeout(r, 3000));
  stop();
  tg.restore();

  const to = (u) => tg.sent.filter((s) => s.chat_id === u.id).map((s) => s.text);

  // separate settings
  assert.ok(store.user('tg:111').get('watchlist').includes('MSFT'));
  assert.ok(!store.user('tg:222').get('watchlist').includes('MSFT'));
  assert.ok(to(bob).some((t) => t.includes('Demo account')), 'board names the demo account');

  // waitlist counts distinct traders
  assert.equal(store.waitlistCounts().ibkr, 2);
  assert.ok(to(alice).some((t) => t.includes('Interactive Brokers is coming soon') && t.includes('2 traders')));

  // Alpaca is not available to non-owners without server keys; it joins the waitlist instead
  assert.equal(accounts.brokerOf('tg:111'), 'demo');

  // typed order gets a confirm card
  const card = tg.sent.find((s) => s.chat_id === alice.id && s.text.startsWith('BUY 5 AMD'));
  assert.ok(card?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data.startsWith('ok:'));

  // the owner's Telegram maps onto the glasses account
  assert.equal(accounts.userIdForTelegram(owner), OWNER);
  assert.ok(to(owner).some((t) => t.includes('owner account')));
});

test('Connect via SnapTrade (sandbox): Robinhood trades, Fidelity is view-only', async () => {
  const carol = { id: 444, first_name: 'Carol', username: 'carol' };
  const dan = { id: 555, first_name: 'Dan', username: 'dan' };
  const tg = fakeTelegram([
    tap(1, carol, 'cx:robinhood'),
    tap(2, carol, 'sx:robinhood'),
    msg(3, carol, 'buy 5 AMD'),
    tap(4, dan, 'cx:fidelity'),
    tap(5, dan, 'sx:fidelity'),
    msg(6, dan, 'buy 5 AMD'),
  ]);
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'bell-')), 'store.json'));
  const accounts = new Accounts({ store, env: {} });
  const stop = startTelegram({ token: 'x', accounts, store });
  await new Promise((r) => setTimeout(r, 3000));
  stop();
  tg.restore();
  const to = (u) => tg.sent.filter((s) => s.chat_id === u.id);

  // the Connect message carries a sign-in button and says Bell never sees the password
  const connect = to(carol).find((s) => s.text.startsWith('Connect Robinhood'));
  assert.ok(connect?.text.includes('never sees your password'));
  assert.equal(connect.reply_markup.inline_keyboard[0][0].callback_data, 'sx:robinhood');

  assert.equal(accounts.brokerOf('tg:444'), 'robinhood');
  assert.ok(to(carol).some((s) => s.text.startsWith('BUY 5 AMD') && s.reply_markup), 'Robinhood can trade');

  assert.equal(accounts.brokerOf('tg:555'), 'fidelity');
  assert.ok(to(dan).some((s) => s.text.includes('View-only')));
  assert.ok(!to(dan).some((s) => s.text.startsWith('BUY 5 AMD') && s.reply_markup), 'Fidelity cannot trade');
  assert.ok(to(dan).some((s) => /view-only/i.test(s.text) && s.text.includes('Connect a broker')));
});
