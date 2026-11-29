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
import { SNAP_BROKERS, SnapTradeBroker, SnapTradeClient, sandboxBroker, snapConfigured } from './snaptrade.js';

export const OWNER = 'owner';

// status: live (anyone) · snaptrade (Connect via SnapTrade portal) · owner (server keys) · waitlist
export const BROKERS = [
  { id: 'demo', label: 'Demo account ($100k simulated)', status: 'live' },
  { id: 'robinhood', label: 'Robinhood', status: 'snaptrade' },
  { id: 'schwab', label: 'Schwab / thinkorswim', status: 'snaptrade' },
  { id: 'fidelity', label: 'Fidelity', status: 'snaptrade' },
  { id: 'trading212', label: 'Trading 212', status: 'snaptrade' },
  { id: 'ibkr', label: 'Interactive Brokers', status: 'owner' },
  { id: 'alpaca', label: 'Alpaca (paper)', status: 'owner' },
  { id: 'webull', label: 'Webull', status: 'waitlist' },
];
export const isSnap = (id) => id in SNAP_BROKERS;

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
    if (isSnap(brokerId)) return !!this.snapLink(userId)?.linked?.[brokerId];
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

  // ---- SnapTrade -------------------------------------------------------

  snapLive() {
    return snapConfigured(this.env);
  }

  snapClient() {
    return new SnapTradeClient({ clientId: this.env.SNAPTRADE_CLIENT_ID, consumerKey: this.env.SNAPTRADE_CONSUMER_KEY });
  }

  snapLink(userId) {
    return this.store.data.users[userId]?.snap || null;
  }

  /** Start a Connect: returns the SnapTrade portal URL (live) or null (sandbox). */
  async snapStart(userId, brokerId) {
    if (!this.snapLive()) return null;
    const client = this.snapClient();
    this.store.user(userId);
    const rec = this.store.data.users[userId];
    if (!rec.snap?.userSecret) {
      const reg = await client.registerUser(`bell-${userId.replace(/[^a-z0-9]/gi, '-')}`);
      rec.snap = { userId: reg.userId, userSecret: reg.userSecret, linked: {} };
      this.store.save();
    }
    return client.portalUrl(rec.snap, SNAP_BROKERS[brokerId].slug);
  }

  /** Finish a Connect: find the linked account (live) or simulate the portal (sandbox). */
  async snapFinish(userId, brokerId) {
    this.store.user(userId);
    const rec = this.store.data.users[userId];
    rec.snap ??= { linked: {} };
    rec.snap.linked ??= {};
    if (!this.snapLive()) {
      rec.snap.linked[brokerId] = 'sandbox';
    } else {
      const accts = await this.snapClient().accounts(rec.snap);
      const want = SNAP_BROKERS[brokerId].label.toLowerCase().replace(/s/g, '');
      const hit = (accts || []).find((a) => String(a.institution_name || '').toLowerCase().replace(/s/g, '').includes(want));
      if (!hit) return { ok: false, error: `No ${SNAP_BROKERS[brokerId].label} account linked yet. Finish the login, then tap again.` };
      rec.snap.linked[brokerId] = hit.id;
    }
    this.store.save();
    this.connect(userId, brokerId);
    return { ok: true, sandbox: !this.snapLive(), tradable: SNAP_BROKERS[brokerId].trade };
  }

  engine(userId) {
    const brokerId = this.brokerOf(userId);
    const cached = this.engines.get(userId);
    if (cached && cached.broker === brokerId) return cached.engine;
    const stock = brokerId === 'alpaca'
      ? new AlpacaBroker({ keyId: this.env.ALPACA_KEY_ID, secret: this.env.ALPACA_SECRET_KEY, feed: this.env.ALPACA_FEED || 'iex' })
      : brokerId === 'ibkr'
        ? new IbkrBroker({ base: this.env.IBKR_GATEWAY_URL, account: this.env.IBKR_ACCOUNT_ID })
        : isSnap(brokerId)
          ? this.snapBroker(userId, brokerId)
          : new MockBroker();
    // Crypto symbols (BTC, ETH, ...) are always quoted from Binance.
    const broker = withBinance(stock, this.env);
    const engine = new Engine({ broker, store: this.store.user(userId), env: this.env });
    engine.onEvent((e) => this.listeners.forEach((fn) => fn(userId, e)));
    this.engines.set(userId, { broker: brokerId, engine });
    return engine;
  }

  snapBroker(userId, brokerId) {
    const link = this.snapLink(userId);
    const accountId = link?.linked?.[brokerId];
    if (this.snapLive() && accountId && accountId !== 'sandbox') {
      return new SnapTradeBroker({ client: this.snapClient(), user: link, accountId, broker: brokerId });
    }
    return sandboxBroker(new MockBroker(), brokerId);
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
