// One Engine per user, each with its own broker connection.
//
// User ids:
//   'owner'   the person running this server: their glasses and (via TELEGRAM_OWNER) their Telegram
//   'tg:<id>' everyone else who uses the Telegram bot
//
// Broker connections:
//   demo    simulated $100k paper account, per user, instant
//   alpaca  Alpaca paper trading. Uses the server's keys, so only the owner can pick it
//           until per-user OAuth ships with the hosted version.
//   ibkr, schwab, ...  listed in /connect with a waitlist so we measure demand
import { AlpacaBroker, MockBroker } from './broker.js';
import { Engine } from './engine.js';
import { withBinance } from './binance.js';
import { IbkrBroker } from './ibkr.js';

export const OWNER = 'owner';

export const BROKERS = [
  { id: 'demo', label: 'Demo account ($100k simulated)', status: 'live' },
  { id: 'alpaca', label: 'Alpaca (paper)', status: 'owner' },
  { id: 'ibkr', label: 'Interactive Brokers', status: 'owner' },
  { id: 'schwab', label: 'Schwab / thinkorswim', status: 'waitlist' },
  { id: 'webull', label: 'Webull', status: 'waitlist' },
  { id: 'trading212', label: 'Trading 212', status: 'waitlist' },
];

export class Accounts {
  constructor({ store, env = process.env }) {
    this.store = store;
    this.env = env;
    this.engines = new Map(); // userId -> { broker, engine }
    this.listeners = [];
  }

  alpacaAvailable() {
    return !!(this.env.ALPACA_KEY_ID && this.env.ALPACA_SECRET_KEY);
  }

  /** Telegram user -> Bell user id. The owner's Telegram shares the glasses account. */
  userIdForTelegram(from) {
    const owner = String(this.env.TELEGRAM_OWNER || '').replace(/^@/, '').toLowerCase();
    if (owner && (String(from.id) === owner || String(from.username || '').toLowerCase() === owner)) return OWNER;
    return `tg:${from.id}`;
  }

  canUse(userId, brokerId) {
    if (brokerId === 'demo') return true;
    if (brokerId === 'alpaca') return userId === OWNER && this.alpacaAvailable();
    if (brokerId === 'ibkr') return userId === OWNER && !!this.env.IBKR_GATEWAY_URL;
    return false;
  }

  /** Owner defaults to Alpaca when keys are configured; everyone else to demo. */
  brokerOf(userId) {
    const u = this.store.user(userId);
    const fresh = !this.store.data.users[userId]?.brokerChosen;
    if (fresh && userId === OWNER && this.env.IBKR_GATEWAY_URL) return 'ibkr';
    if (fresh && userId === OWNER && this.alpacaAvailable()) return 'alpaca';
    const b = u.get('broker');
    return this.canUse(userId, b) ? b : 'demo';
  }

  connect(userId, brokerId) {
    if (!this.canUse(userId, brokerId)) return false;
    const u = this.store.user(userId);
    this.store.data.users[userId].brokerChosen = true;
    u.set('broker', brokerId);
    this.engines.delete(userId);
    return true;
  }

  engine(userId) {
    const brokerId = this.brokerOf(userId);
    const cached = this.engines.get(userId);
    if (cached && cached.broker === brokerId) return cached.engine;
    const stock = brokerId === 'alpaca'
      ? new AlpacaBroker({ keyId: this.env.ALPACA_KEY_ID, secret: this.env.ALPACA_SECRET_KEY, feed: this.env.ALPACA_FEED || 'iex' })
      : brokerId === 'ibkr'
        ? new IbkrBroker({ base: this.env.IBKR_GATEWAY_URL, account: this.env.IBKR_ACCOUNT_ID })
        : new MockBroker();
    // Crypto symbols (BTC, ETH, ...) are always quoted from Binance.
    const broker = withBinance(stock, this.env);
    const engine = new Engine({ broker, store: this.store.user(userId), env: this.env });
    engine.onEvent((e) => this.listeners.forEach((fn) => fn(userId, e)));
    this.engines.set(userId, { broker: brokerId, engine });
    return engine;
  }

  onEvent(fn) {
    this.listeners.push(fn);
  }

  /** Background checks for every account that has been active since start. */
  async tickAll() {
    for (const [id, { engine }] of this.engines) {
      await engine.tick().catch((e) => console.warn(`[tick ${id}]`, e.message));
    }
  }
}
