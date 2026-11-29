// Tiny JSON-file store for user settings (single user per server).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DEFAULTS = {
  watchlist: ['NVDA', 'AAPL', 'TSLA', 'AMD', 'PLTR', 'COIN', 'SPY'],
  dailyLossCap: 500,
  maxOrderValue: 10000,
  alerts: [], // { id, symbol, op: '>' | '<', price, fired: false }
  telegramChatId: null,
};

export class Store {
  constructor(path) {
    this.path = path;
    try {
      this.data = { ...DEFAULTS, ...JSON.parse(readFileSync(path, 'utf8')) };
    } catch {
      this.data = structuredClone(DEFAULTS);
    }
  }

  get(k) {
    return this.data[k];
  }

  set(k, v) {
    this.data[k] = v;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data, null, 2));
  }
}
