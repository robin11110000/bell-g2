// SnapTrade: one "Connect your broker" flow for the apps people actually use
// (Robinhood, Schwab, Fidelity, Trading 212, ...). The user logs in on the
// broker's own page through SnapTrade's Connection Portal; Bell never sees
// their password.
//
// With SNAPTRADE_CLIENT_ID + SNAPTRADE_CONSUMER_KEY set, Bell calls the real API.
// Without keys it runs a sandbox: the portal step is simulated and the account is
// the demo broker, labelled as the chosen broker, with the same read-only rules.
//
// STATUS: the live API client is written to SnapTrade's published v1 API
// (request signing, registerUser, login portal, accounts, positions, balances,
// quotes, place order) and has not been run against real keys yet.
import { createHmac } from 'node:crypto';

const BASE = 'https://api.snaptrade.com';

// What SnapTrade allows per broker (trading varies by broker).
export const SNAP_BROKERS = {
  robinhood: { label: 'Robinhood', slug: 'ROBINHOOD', trade: true },
  trading212: { label: 'Trading 212', slug: 'TRADING212', trade: true },
  schwab: { label: 'Schwab', slug: 'SCHWAB', trade: false },
  fidelity: { label: 'Fidelity', slug: 'FIDELITY', trade: false },
};

export const snapConfigured = (env = process.env) => !!(env.SNAPTRADE_CLIENT_ID && env.SNAPTRADE_CONSUMER_KEY);

/** Stable JSON with sorted keys, as SnapTrade's signature expects. */
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

export class SnapTradeClient {
  constructor({ clientId, consumerKey }) {
    this.clientId = clientId;
    this.consumerKey = consumerKey;
  }

  async req(method, path, { query = {}, body = null } = {}) {
    const fullPath = `/api/v1${path}`;
    const qs = new URLSearchParams({ clientId: this.clientId, timestamp: String(Math.floor(Date.now() / 1000)), ...query }).toString();
    const sig = createHmac('sha256', encodeURI(this.consumerKey))
      .update(canonical({ content: body, path: fullPath, query: qs }))
      .digest('base64');
    const r = await fetch(`${BASE}${fullPath}?${qs}`, {
      method,
      headers: { Signature: sig, 'content-type': 'application/json', accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    const j = text ? JSON.parse(text) : null;
    if (!r.ok) throw new Error(`SnapTrade ${r.status}: ${j?.detail || j?.message || text.slice(0, 160)}`);
    return j;
  }

  registerUser(userId) {
    return this.req('POST', '/snapTrade/registerUser', { body: { userId } });
  }

  /** URL of SnapTrade's hosted Connection Portal for one broker. */
  async portalUrl(user, brokerSlug) {
    const j = await this.req('POST', '/snapTrade/login', {
      query: { userId: user.userId, userSecret: user.userSecret },
      body: { broker: brokerSlug, immediateRedirect: true, connectionType: 'trade' },
    });
    return j.redirectURI;
  }

  accounts(user) {
    return this.req('GET', '/accounts', { query: { userId: user.userId, userSecret: user.userSecret } });
  }
}

/** Bell broker interface on top of one SnapTrade-linked account. */
export class SnapTradeBroker {
  constructor({ client, user, accountId, broker }) {
    this.client = client;
    this.user = user;
    this.accountId = accountId;
    this.name = `snaptrade-${broker}`;
    this.readOnly = !SNAP_BROKERS[broker]?.trade;
    this.q = { userId: user.userId, userSecret: user.userSecret };
  }

  #get(path, query = {}) {
    return this.client.req('GET', `/accounts/${this.accountId}${path}`, { query: { ...this.q, ...query } });
  }

  async snapshots(symbols) {
    if (!symbols.length) return [];
    const qs = await this.#get('/quotes', { symbols: symbols.join(','), use_ticker: 'true' });
    return (qs || []).map((q) => {
      const last = Number(q.last_trade_price ?? q.bid_price ?? 0);
      return { symbol: q.symbol?.symbol ?? q.symbol?.raw_symbol, last, prevClose: last, changePct: 0, gapPct: 0, volume: 0, high: last, low: last };
    }).filter((s) => s.symbol && s.last);
  }

  async account() {
    const [bal, acct] = await Promise.all([this.#get('/balances'), this.#get('')]);
    const usd = (bal || []).find((b) => b.currency?.code === 'USD') || bal?.[0] || {};
    const equity = Number(acct?.balance?.total?.amount ?? usd.cash ?? 0);
    return { equity, lastEquity: equity, dayPnl: 0, buyingPower: Number(usd.buying_power ?? usd.cash ?? 0), paper: false };
  }

  async positions() {
    const ps = await this.#get('/positions');
    return (ps || []).map((p) => {
      const qty = Number(p.units ?? p.fractional_units ?? 0);
      const last = Number(p.price ?? 0);
      const avg = Number(p.average_purchase_price ?? last);
      return {
        symbol: p.symbol?.symbol?.symbol ?? p.symbol?.symbol ?? '?',
        qty, avg, last,
        pnl: Number(p.open_pnl ?? (last - avg) * qty),
        pnlPct: avg ? ((last - avg) / avg) * 100 : 0,
        dayPnl: 0,
      };
    });
  }

  async submitOrder(o) {
    if (this.readOnly) throw new Error('This broker is read-only through SnapTrade');
    const body = {
      account_id: this.accountId,
      action: o.side.toUpperCase(),
      symbol: o.symbol,
      order_type: o.type === 'limit' ? 'Limit' : 'Market',
      time_in_force: 'Day',
      units: o.qty,
    };
    if (o.type === 'limit') body.price = o.limit;
    const j = await this.client.req('POST', '/trade/place', { query: this.q, body });
    return { id: String(j.brokerage_order_id || j.id || ''), status: /executed|filled/i.test(j.status || '') ? 'filled' : 'accepted', symbol: o.symbol, side: o.side, qty: o.qty };
  }

  async recentFills() {
    return [];
  }
}

/** Sandbox stand-in: demo data, the chosen broker's label and its read-only rule. */
export function sandboxBroker(inner, broker) {
  const readOnly = !SNAP_BROKERS[broker]?.trade;
  return {
    name: `sandbox-${broker}`,
    readOnly,
    setExternal: inner.setExternal ? (q) => inner.setExternal(q) : undefined,
    snapshots: (symbols) => inner.snapshots(symbols),
    account: () => inner.account(),
    positions: () => inner.positions(),
    recentFills: (since) => inner.recentFills(since),
    submitOrder: (o) => {
      if (readOnly) return Promise.reject(new Error(`${SNAP_BROKERS[broker].label} is read-only through SnapTrade`));
      return inner.submitOrder(o);
    },
  };
}
