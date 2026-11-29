// Core logic shared by the glasses API and the Telegram bot.
import { randomUUID } from 'node:crypto';
import { parseIntent, priceIntent } from './intent.js';
import { checkOrder } from './risk.js';
import { earningsToday } from './earnings.js';

const CONFIRM_TTL_MS = 45_000;

export class Engine {
  constructor({ broker, store, env = process.env }) {
    this.broker = broker;
    this.store = store;
    this.env = env;
    this.pending = new Map(); // id -> { order, expires }
    this.listeners = new Set(); // (event) => void, e.g. Telegram
    this.events = []; // ring buffer the glasses poll for banners
    this.lastFillCheck = new Date().toISOString();
  }

  onEvent(fn) {
    this.listeners.add(fn);
  }

  emit(ev) {
    const e = { ...ev, at: Date.now(), id: randomUUID().slice(0, 8) };
    this.events.push(e);
    if (this.events.length > 50) this.events.shift();
    for (const fn of this.listeners) {
      try { fn(e); } catch (err) { console.warn('[engine] listener failed', err.message); }
    }
  }

  limits() {
    return { dailyLossCap: this.store.get('dailyLossCap'), maxOrderValue: this.store.get('maxOrderValue') };
  }

  async heldMap() {
    const ps = await this.broker.positions();
    return Object.fromEntries(ps.map((p) => [p.symbol, p.qty]));
  }

  /** Pre-open / session board: watchlist sorted by absolute move, earnings flagged. */
  async board() {
    const wl = this.store.get('watchlist');
    const [snaps, er, acct, held] = await Promise.all([
      this.broker.snapshots(wl), earningsToday(wl, this.env), this.broker.account(), this.heldMap(),
    ]);
    const rows = snaps.map((s) => ({ ...s, earnings: er[s.symbol] || null, held: held[s.symbol] || 0 }))
      .sort((a, b) => (b.earnings ? 1 : 0) - (a.earnings ? 1 : 0) || Math.abs(b.changePct) - Math.abs(a.changePct));
    const lim = this.limits();
    return {
      broker: this.broker.name,
      market: marketPhase(),
      rows,
      account: { ...acct, lossRoom: lim.dailyLossCap + Math.min(0, acct.dayPnl), dailyLossCap: lim.dailyLossCap },
    };
  }

  async positionsView() {
    const [ps, acct] = await Promise.all([this.broker.positions(), this.broker.account()]);
    ps.sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl));
    const lim = this.limits();
    return { positions: ps, account: { ...acct, lossRoom: lim.dailyLossCap + Math.min(0, acct.dayPnl), dailyLossCap: lim.dailyLossCap } };
  }

  /** Phrase -> priced, risk-checked order waiting for one confirming tap. */
  /**
   * @param {string} text
   * @param {{ push?: boolean }} opts push: also show the confirm card on the glasses
   */
  async prepare(text, opts = {}) {
    const res = await this.#prepare(text);
    if (opts.push && !res.dismissed) this.emit({ type: 'prepared', text: res.ok ? res.readback : res.error, prep: res });
    return res;
  }

  async #prepare(text) {
    if (this.broker.readOnly) return { ok: false, error: 'This account is view-only. Connect a broker that allows trading.', heard: text };
    const held = await this.heldMap();
    const parsed = parseIntent(text, { watchlist: this.store.get('watchlist'), positions: held });
    if (!parsed.ok) return { ok: false, error: parsed.error, heard: text };
    if (parsed.intent.kind === 'dismiss') return { ok: false, dismissed: true, heard: text };
    const [snap] = await this.broker.snapshots([parsed.intent.symbol]);
    if (!snap || !snap.last) return { ok: false, error: `No price for ${parsed.intent.symbol}`, heard: text };
    const order = priceIntent(parsed.intent, snap.last);
    const acct = await this.broker.account();
    const risk = checkOrder(order, acct, this.limits(), held[order.symbol] || 0);
    if (!risk.ok) return { ok: false, error: risk.reason, heard: text, order };
    const id = randomUUID().slice(0, 8);
    this.pending.set(id, { order, expires: Date.now() + CONFIRM_TTL_MS });
    const prep = { ok: true, id, heard: text, order, last: snap.last, lossRoom: risk.lossRoom, readback: readback(order), expiresInS: CONFIRM_TTL_MS / 1000 };
    return prep;
  }

  async confirm(id) {
    const p = this.pending.get(id);
    this.pending.delete(id);
    if (!p) return { ok: false, error: 'Nothing to confirm' };
    if (Date.now() > p.expires) return { ok: false, error: 'Expired. Say it again.' };
    // re-check risk at the moment of sending, prices may have moved
    const [acct, held] = await Promise.all([this.broker.account(), this.heldMap()]);
    const risk = checkOrder(p.order, acct, this.limits(), held[p.order.symbol] || 0);
    if (!risk.ok) return { ok: false, error: risk.reason };
    try {
      const res = await this.broker.submitOrder({ ...p.order, clientId: `bell-${id}` });
      this.emit({ type: 'order', text: `${res.status === 'filled' ? 'FILLED' : 'SENT'} ${readback(p.order)}`, order: res });
      return { ok: true, result: res };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  cancel(id) {
    return { ok: this.pending.delete(id) };
  }

  /** Background loop: price alerts, fills, loss-cap warnings. */
  async tick() {
    const alerts = this.store.get('alerts').filter((a) => !a.fired);
    if (alerts.length) {
      const snaps = await this.broker.snapshots([...new Set(alerts.map((a) => a.symbol))]);
      const px = Object.fromEntries(snaps.map((s) => [s.symbol, s.last]));
      let changed = false;
      for (const a of alerts) {
        const last = px[a.symbol];
        if (last == null) continue;
        if ((a.op === '>' && last >= a.price) || (a.op === '<' && last <= a.price)) {
          a.fired = true;
          changed = true;
          this.emit({ type: 'alert', text: `${a.symbol} ${a.op === '>' ? 'above' : 'below'} ${a.price} (now ${last.toFixed(2)})`, symbol: a.symbol });
        }
      }
      if (changed) this.store.set('alerts', this.store.get('alerts'));
    }
    if (this.broker.name !== 'mock') {
      const fills = await this.broker.recentFills(this.lastFillCheck);
      if (fills.length) this.lastFillCheck = fills.map((f) => f.at).sort().at(-1);
      for (const f of fills) this.emit({ type: 'fill', text: `Filled ${f.side} ${f.qty} ${f.symbol} @ ${f.price.toFixed(2)}` });
    }
    const acct = await this.broker.account();
    const cap = this.store.get('dailyLossCap');
    const used = -Math.min(0, acct.dayPnl) / cap;
    const level = used >= 1 ? 3 : used >= 0.8 ? 2 : used >= 0.5 ? 1 : 0;
    if (level > (this.lossLevel || 0)) {
      this.emit({ type: 'risk', text: level === 3 ? `Loss cap hit: -$${cap}. Closing only.` : `${Math.round(used * 100)}% of daily loss cap used` });
    }
    this.lossLevel = level;
  }

  eventsSince(ts) {
    return this.events.filter((e) => e.at > ts);
  }
}

export function readback(o) {
  const px = o.type === 'limit' ? `LMT ${o.limit.toFixed(2)}` : 'MKT';
  return `${o.side.toUpperCase()} ${o.qty} ${o.symbol} ${px}`;
}

/** US equity session in New York time. Weekends count as closed; holidays are not modelled. */
export function marketPhase(now = new Date()) {
  const ny = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const day = ny.getDay();
  const mins = ny.getHours() * 60 + ny.getMinutes();
  if (day === 0 || day === 6) return 'closed';
  if (mins >= 240 && mins < 570) return 'pre';
  if (mins >= 570 && mins < 960) return 'open';
  if (mins >= 960 && mins < 1200) return 'post';
  return 'closed';
}
