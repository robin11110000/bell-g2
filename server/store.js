// Tiny JSON-file store. One record per user plus a few global keys.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const USER_DEFAULTS = {
  watchlist: ['NVDA', 'AAPL', 'TSLA', 'AMD', 'PLTR', 'SPY', 'BTC', 'ETH'],
  dailyLossCap: 500,
  maxOrderValue: 10000,
  alerts: [], // { id, symbol, op: '>' | '<', price, fired: false }
  broker: 'demo', // 'demo' | 'alpaca'
  chatId: null, // Telegram chat for notifications
  name: null,
};

export class Store {
  constructor(path) {
    this.path = path;
    try {
      this.data = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      this.data = {};
    }
    this.data.users ??= {};
    this.data.waitlist ??= {}; // broker -> [userId]
  }

  save() {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }

  /** A per-user view with the same get/set shape the engine expects. */
  user(id) {
    const u = (this.data.users[id] ??= structuredClone(USER_DEFAULTS));
    for (const [k, v] of Object.entries(USER_DEFAULTS)) if (!(k in u)) u[k] = structuredClone(v);
    return {
      id,
      get: (k) => u[k],
      set: (k, v) => { u[k] = v; this.save(); },
    };
  }

  users() {
    return Object.keys(this.data.users);
  }

  joinWaitlist(broker, userId) {
    const list = (this.data.waitlist[broker] ??= []);
    const isNew = !list.includes(userId);
    if (isNew) { list.push(userId); this.save(); }
    return { isNew, count: list.length };
  }

  waitlistCounts() {
    return Object.fromEntries(Object.entries(this.data.waitlist).map(([k, v]) => [k, v.length]));
  }
}
