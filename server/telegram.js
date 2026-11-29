// Telegram companion bot (long polling, no dependencies).
// - Set up the glasses from your phone: /watch, /unwatch, /cap, /alert
// - Type an order in chat; confirm with an inline button (same risk checks)
// - Get fills, alerts and loss-cap warnings even when the glasses app is closed
import { readback } from './engine.js';

const HELP = [
  'Bell: your US market open on Even G2 (paper trading)',
  'Shared demo: everyone here trades one simulated portfolio.',
  '',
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

export function startTelegram({ token, engine, store }) {
  const api = (method, body) => fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => r.json());

  const allowed = (process.env.TELEGRAM_ALLOWED_USER || '').trim();
  const send = (chat_id, text, extra = {}) => api('sendMessage', { chat_id, text, ...extra });

  // Shared demo: everyone who has used the bot gets fills, alerts and risk warnings.
  const chats = () => store.get('telegramChats') || [];
  const subscribe = (chat) => {
    if (!chats().includes(chat)) store.set('telegramChats', [...chats(), chat].slice(-200));
  };
  engine.onEvent((e) => {
    const icon = { alert: '🔔', fill: '✅', order: '📨', risk: '⚠️' }[e.type] || '•';
    for (const chat of chats()) send(chat, `${icon} ${e.text}`).catch(() => {});
  });

  async function handle(msg) {
    const chat = msg.chat.id;
    if (allowed && String(msg.from?.id) !== allowed && msg.from?.username !== allowed) {
      return send(chat, 'This Bell server is private.');
    }
    subscribe(chat);
    const text = (msg.text || '').trim();
    const [cmd, ...args] = text.split(/\s+/);
    switch (cmd.split('@')[0]) {
      case '/start':
        return send(chat, HELP);
      case '/help':
        return send(chat, HELP);
      case '/board': {
        const b = await engine.board();
        const lines = b.rows.map((r) => `${r.symbol.padEnd(5)} ${fmtPct(r.changePct).padStart(7)}  ${r.last.toFixed(2)}${r.earnings ? '  ER ' + (r.earnings.hour || '') : ''}`);
        return send(chat, `<pre>${esc(`${b.market.toUpperCase()} · loss room $${b.account.lossRoom.toFixed(0)}\n` + lines.join('\n'))}</pre>`, { parse_mode: 'HTML' });
      }
      case '/pos': {
        const p = await engine.positionsView();
        const lines = p.positions.map((x) => `${x.symbol.padEnd(5)} ${String(x.qty).padStart(5)}  ${fmtUsd(x.pnl).padStart(9)}`);
        return send(chat, `<pre>${esc(`Day ${fmtUsd(p.account.dayPnl)} · equity $${p.account.equity.toFixed(0)}\n` + (lines.join('\n') || 'No positions'))}</pre>`, { parse_mode: 'HTML' });
      }
      case '/watch': {
        const add = args.map((s) => s.toUpperCase().replace(/[^A-Z.]/g, '')).filter(Boolean);
        const wl = [...new Set([...store.get('watchlist'), ...add])].slice(0, 12);
        store.set('watchlist', wl);
        return send(chat, `Watching: ${wl.join(' ')}`);
      }
      case '/unwatch': {
        const rm = new Set(args.map((s) => s.toUpperCase()));
        const wl = store.get('watchlist').filter((s) => !rm.has(s));
        store.set('watchlist', wl);
        return send(chat, `Watching: ${wl.join(' ') || '(empty)'}`);
      }
      case '/cap': {
        const n = Number(args[0]);
        if (!(n >= 50 && n <= 5000)) return send(chat, `Daily loss cap is $${store.get('dailyLossCap')}. Usage: /cap 500 (50 to 5000)`);
        store.set('dailyLossCap', n);
        return send(chat, `Daily loss cap set to $${n}. New risk is blocked once you are down that much today.`);
      }
      case '/alert': {
        const m = args.join(' ').match(/^([A-Za-z.]+)\s*([<>])\s*(\d+(?:\.\d+)?)$/);
        if (!m) return send(chat, 'Usage: /alert NVDA > 190');
        const alerts = store.get('alerts');
        alerts.push({ id: Date.now().toString(36), symbol: m[1].toUpperCase(), op: m[2], price: Number(m[3]), fired: false });
        store.set('alerts', alerts);
        return send(chat, `Alert set: ${m[1].toUpperCase()} ${m[2]} ${m[3]}`);
      }
      case '/alerts': {
        const a = store.get('alerts').filter((x) => !x.fired);
        return send(chat, a.map((x) => `${x.symbol} ${x.op} ${x.price}`).join('\n') || 'No active alerts');
      }
      default: {
        if (cmd.startsWith('/')) return send(chat, HELP);
        const prep = await engine.prepare(text);
        if (!prep.ok) return send(chat, prep.dismissed ? 'OK, nothing sent.' : `✋ ${prep.error}`);
        return send(chat, `${readback(prep.order)}\n≈ $${prep.order.estValue.toFixed(0)} · loss room $${prep.lossRoom.toFixed(0)}\nConfirm within ${prep.expiresInS}s`, {
          reply_markup: { inline_keyboard: [[{ text: '✅ Confirm', callback_data: `ok:${prep.id}` }, { text: '✖ Cancel', callback_data: `no:${prep.id}` }]] },
        });
      }
    }
  }

  async function handleCallback(cb) {
    const [act, id] = String(cb.data).split(':');
    const res = act === 'ok' ? await engine.confirm(id) : engine.cancel(id);
    await api('answerCallbackQuery', { callback_query_id: cb.id, text: act === 'ok' ? (res.ok ? 'Sent' : res.error) : 'Cancelled' });
    await api('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } });
    if (act === 'ok' && !res.ok) await send(cb.message.chat.id, `✋ ${res.error}`);
  }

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

const fmtPct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
const fmtUsd = (n) => `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(0)}`;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
