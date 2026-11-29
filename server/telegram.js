// Telegram companion bot (long polling, no dependencies).
// Every Telegram user gets their own Bell account:
//   - /connect picks a broker (demo now; Alpaca for the owner; IBKR, Schwab... waitlist)
//   - set the glasses up from the phone: /watch, /unwatch, /cap, /alert
//   - type an order in chat; confirm with an inline button (same risk checks)
//   - fills, alerts and loss-cap warnings arrive here even when the glasses app is closed
// The bot never asks for API keys or passwords in chat.
import { readback } from './engine.js';
import { BROKERS, OWNER } from './accounts.js';
import { SNAP_BROKERS } from './snaptrade.js';

const HELP = [
  'Bell: the US market open on Even G2 (paper trading)',
  '',
  '/connect: choose your broker account',
  '/board: watchlist movers and earnings',
  '/pos: positions and P&L',
  '/watch NVDA AMD: add to watchlist',
  '/unwatch TSLA: remove',
  '/cap 500: daily loss cap in $',
  '/alert NVDA > 190: price alert',
  '/alerts: list alerts',
  '',
  'Or just type an order: "buy 10 NVDA limit 5 under"',
].join('\n');

export function startTelegram({ token, accounts, store }) {
  const api = (method, body) => fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());
  const send = (chat_id, text, extra = {}) => api('sendMessage', { chat_id, text, ...extra });

  // Notifications go to the chat of the account they belong to.
  accounts.onEvent((userId, e) => {
    const chat = store.user(userId).get('chatId');
    if (!chat) return;
    if (e.type === 'prepared') return;
    const icon = { alert: '🔔', fill: '✅', order: '📨', risk: '⚠️' }[e.type] || '•';
    send(chat, `${icon} ${e.text}`).catch(() => {});
  });

  function connectMenu(userId) {
    const current = accounts.brokerOf(userId);
    const rows = BROKERS.map((b) => {
      const usable = accounts.canUse(userId, b.id);
      const mark = b.id === current ? '● ' : '';
      const tail = usable ? '' : b.status === 'snaptrade' ? ' · Connect' : b.status === 'owner' ? ' · soon' : ' · join waitlist';
      return [{ text: `${mark}${b.label}${tail}`, callback_data: `cx:${b.id}` }];
    });
    return {
      text: `Connected: ${labelOf(current)}\n\nPick the account Bell should use. Live brokers connect through the broker's own sign-in page. Bell never asks for passwords or API keys in chat.`,
      extra: { reply_markup: { inline_keyboard: rows } },
    };
  }

  async function handle(msg) {
    const chat = msg.chat.id;
    const userId = accounts.userIdForTelegram(msg.from || { id: chat });
    const user = store.user(userId);
    if (user.get('chatId') !== chat) user.set('chatId', chat);
    if (!user.get('name')) user.set('name', msg.from?.first_name || null);
    const engine = accounts.engine(userId);

    const text = (msg.text || '').trim();
    const [cmd, ...args] = text.split(/\s+/);
    switch (cmd.split('@')[0]) {
      case '/start': {
        await send(chat, `Hi${msg.from?.first_name ? ' ' + msg.from.first_name : ''}! ${userId === OWNER ? 'This is your owner account, shared with your glasses.' : 'You have your own $100k demo account.'}\n\n${HELP}`);
        const m = connectMenu(userId);
        return send(chat, m.text, m.extra);
      }
      case '/help':
        return send(chat, HELP);
      case '/connect':
      case '/account': {
        const m = connectMenu(userId);
        return send(chat, m.text, m.extra);
      }
      case '/board': {
        const b = await engine.board();
        const lines = b.rows.map((r) => `${r.symbol.padEnd(5)} ${fmtPct(r.changePct).padStart(7)}  ${r.last.toFixed(2)}${r.earnings ? '  ER ' + (r.earnings.hour || '') : ''}`);
        return send(chat, `<pre>${esc(`${b.market.toUpperCase()} · ${labelOf(accounts.brokerOf(userId))} · loss room $${Math.max(0, b.account.lossRoom).toFixed(0)}\n` + lines.join('\n'))}</pre>`, { parse_mode: 'HTML' });
      }
      case '/pos': {
        const p = await engine.positionsView();
        const lines = p.positions.map((x) => `${x.symbol.padEnd(5)} ${String(x.qty).padStart(5)}  ${fmtUsd(x.pnl).padStart(9)}`);
        return send(chat, `<pre>${esc(`Day ${fmtUsd(p.account.dayPnl)} · equity $${p.account.equity.toFixed(0)}\n` + (lines.join('\n') || 'No positions'))}</pre>`, { parse_mode: 'HTML' });
      }
      case '/watch': {
        const add = args.map((s) => s.toUpperCase().replace(/[^A-Z.]/g, '')).filter(Boolean);
        const wl = [...new Set([...user.get('watchlist'), ...add])].slice(0, 12);
        user.set('watchlist', wl);
        return send(chat, `Watching: ${wl.join(' ')}`);
      }
      case '/unwatch': {
        const rm = new Set(args.map((s) => s.toUpperCase()));
        const wl = user.get('watchlist').filter((s) => !rm.has(s));
        user.set('watchlist', wl);
        return send(chat, `Watching: ${wl.join(' ') || '(empty)'}`);
      }
      case '/cap': {
        const n = Number(args[0]);
        if (!(n >= 50 && n <= 5000)) return send(chat, `Daily loss cap is $${user.get('dailyLossCap')}. Usage: /cap 500 (50 to 5000)`);
        user.set('dailyLossCap', n);
        return send(chat, `Daily loss cap set to $${n}. New risk is blocked once you are down that much today.`);
      }
      case '/alert': {
        const m = args.join(' ').match(/^([A-Za-z.]+)\s*([<>])\s*(\d+(?:\.\d+)?)$/);
        if (!m) return send(chat, 'Usage: /alert NVDA > 190');
        const alerts = user.get('alerts');
        if (alerts.filter((a) => !a.fired).length >= 20) return send(chat, 'Max 20 active alerts');
        alerts.push({ id: Date.now().toString(36), symbol: m[1].toUpperCase(), op: m[2], price: Number(m[3]), fired: false });
        user.set('alerts', alerts);
        return send(chat, `Alert set: ${m[1].toUpperCase()} ${m[2]} ${m[3]}`);
      }
      case '/alerts': {
        const a = user.get('alerts').filter((x) => !x.fired);
        return send(chat, a.map((x) => `${x.symbol} ${x.op} ${x.price}`).join('\n') || 'No active alerts');
      }
      default: {
        if (cmd.startsWith('/')) return send(chat, HELP);
        // The owner also gets the confirm card on their glasses.
        const prep = await engine.prepare(text, { push: userId === OWNER });
        if (!prep.ok) return send(chat, prep.dismissed ? 'OK, nothing sent.' : `✋ ${prep.error}`);
        return send(chat, `${readback(prep.order)}\n≈ $${prep.order.estValue.toFixed(0)} · ${labelOf(accounts.brokerOf(userId))} · loss room $${prep.lossRoom.toFixed(0)}\nConfirm within ${prep.expiresInS}s`, {
          reply_markup: { inline_keyboard: [[{ text: '✅ Confirm', callback_data: `ok:${prep.id}` }, { text: '✖ Cancel', callback_data: `no:${prep.id}` }]] },
        });
      }
    }
  }

  async function handleCallback(cb) {
    const chat = cb.message.chat.id;
    const userId = accounts.userIdForTelegram(cb.from);
    const [act, arg] = String(cb.data).split(':');

    if (act === 'cx') {
      const b = BROKERS.find((x) => x.id === arg);
      if (!b) return api('answerCallbackQuery', { callback_query_id: cb.id });
      if (accounts.connect(userId, b.id)) {
        await api('answerCallbackQuery', { callback_query_id: cb.id, text: `Connected: ${b.label}` });
        const m = connectMenu(userId);
        await api('editMessageText', { chat_id: chat, message_id: cb.message.message_id, text: m.text, ...m.extra });
        return send(chat, b.id === 'demo' ? 'Demo account ready: $100k of simulated money. Try /board or "buy 5 AMD".' : `Connected to ${b.label}. Try /pos.`);
      }
      if (b.status === 'snaptrade') {
        await api('answerCallbackQuery', { callback_query_id: cb.id });
        let url = null;
        try { url = await accounts.snapStart(userId, b.id); } catch (e) { return send(chat, `Couldn't open the ${b.label} sign-in: ${e.message}`); }
        const done = [{ text: `✅ I've signed in`, callback_data: `sx:${b.id}` }];
        const kb = url ? [[{ text: `🔗 Sign in to ${b.label}`, url }], done] : [[{ text: `🔗 Sign in to ${b.label} (sandbox)`, callback_data: `sx:${b.id}` }]];
        const trade = SNAP_BROKERS[b.id].trade ? 'You can view positions and place orders (each one still needs read-back + your tap).' : 'View-only: positions and P&L. This broker doesn\'t allow trading through SnapTrade.';
        return send(chat, `Connect ${b.label}\n\nYou sign in on ${b.label}'s own page through SnapTrade. Bell never sees your password.\n${trade}${url ? '' : '\n\nSandbox mode: no SnapTrade keys on this server, so the sign-in is simulated with demo data.'}`, { reply_markup: { inline_keyboard: kb } });
      }
      const { isNew, count } = store.joinWaitlist(b.id, userId);
      await api('answerCallbackQuery', { callback_query_id: cb.id, text: isNew ? 'Added to the waitlist' : 'Already on the waitlist' });
      return send(chat, `${b.label} is coming soon. You're on the waitlist (${count} ${count === 1 ? 'trader' : 'traders'} so far) and we'll message you here when it's live.\n\nUntil then you're on: ${labelOf(accounts.brokerOf(userId))}.`);
    }

    if (act === 'sx') {
      const b = BROKERS.find((x) => x.id === arg);
      if (!b || b.status !== 'snaptrade') return api('answerCallbackQuery', { callback_query_id: cb.id });
      let r;
      try { r = await accounts.snapFinish(userId, b.id); } catch (e) { r = { ok: false, error: e.message }; }
      await api('answerCallbackQuery', { callback_query_id: cb.id, text: r.ok ? `Connected: ${b.label}` : 'Not linked yet' });
      if (!r.ok) return send(chat, r.error);
      return send(chat, `Connected to ${b.label}${r.sandbox ? ' (sandbox, demo data)' : ''}. ${r.tradable ? 'Try /pos or type "buy 5 AMD".' : 'View-only: try /pos and /board.'}`);
    }

    const engine = accounts.engine(userId);
    const res = act === 'ok' ? await engine.confirm(arg) : engine.cancel(arg);
    await api('answerCallbackQuery', { callback_query_id: cb.id, text: act === 'ok' ? (res.ok ? 'Sent' : res.error) : 'Cancelled' });
    await api('editMessageReplyMarkup', { chat_id: chat, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (act === 'ok' && !res.ok) await send(chat, `✋ ${res.error}`);
  }

  // Command menu in Telegram's "/" picker
  api('setMyCommands', {
    commands: [
      { command: 'connect', description: 'Choose your broker account' },
      { command: 'board', description: 'Watchlist movers and earnings' },
      { command: 'pos', description: 'Positions and P&L' },
      { command: 'watch', description: 'Add tickers: /watch NVDA AMD' },
      { command: 'cap', description: 'Daily loss cap: /cap 500' },
      { command: 'alert', description: 'Price alert: /alert NVDA > 190' },
      { command: 'help', description: 'All commands' },
    ],
  }).catch(() => {});

  let offset = 0;
  let stopped = false;
  (async function loop() {
    while (!stopped) {
      try {
        const r = await api('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] });
        for (const u of r.result || []) {
          offset = u.update_id + 1;
          if (u.message?.text) await handle(u.message).catch((e) => console.warn('[tg]', e.message));
          if (u.callback_query) await handleCallback(u.callback_query).catch((e) => console.warn('[tg]', e.message));
        }
      } catch (err) {
        console.warn('[tg] poll failed:', err.message);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  })();
  console.log('[tg] bot polling');
  return () => { stopped = true; };
}

const labelOf = (id) => (BROKERS.find((b) => b.id === id)?.label || id).replace(' ($100k simulated)', '');
const fmtPct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
const fmtUsd = (n) => `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(0)}`;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
