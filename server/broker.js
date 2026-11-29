// Two brokers with one interface:
//  - AlpacaBroker: real market data + Alpaca *paper* trading
//  - MockBroker:   offline simulation so the app demos with zero keys
//
// Shared shape:
//   snapshots(symbols) -> [{ symbol, last, prevClose, changePct, gapPct, volume, high, low }]
//   account()          -> { equity, lastEquity, dayPnl, buyingPower, paper: true }
//   positions()        -> [{ symbol, qty, avg, last, pnl, pnlPct, dayPnl }]
//   submitOrder(o)     -> { id, status, symbol, side, qty, filledPrice? }
//   recentFills(since) -> [{ id, symbol, side, qty, price, at }]

const PAPER_TRADING = 'https://paper-api.alpaca.markets';
const DATA = 'https://data.alpaca.markets';

export class AlpacaBroker {
  constructor({ keyId, secret, feed = 'iex' }) {
    this.headers = { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret };
    this.feed = feed;
    this.name = 'alpaca-paper';
  }

  async #get(base, path) {
    const r = await fetch(base + path, { headers: this.headers });
    if (!r.ok) throw new Error(`Alpaca ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return r.json();
  }

  async snapshots(symbols) {
    if (!symbols.length) return [];
    const data = await this.#get(DATA, `/v2/stocks/snapshots?symbols=${symbols.map(encodeURIComponent).join(',')}&feed=${this.feed}`);
    return symbols.filter((s) => data[s]).map((s) => {
      const d = data[s];
      const last = d.latestTrade?.p ?? d.minuteBar?.c ?? d.dailyBar?.c;
      const prevClose = d.prevDailyBar?.c ?? last;
      const open = d.dailyBar?.o ?? last;
      return {
        symbol: s,
        last,
        prevClose,
        changePct: prevClose ? ((last - prevClose) / prevClose) * 100 : 0,
        gapPct: prevClose ? ((open - prevClose) / prevClose) * 100 : 0,
        volume: d.dailyBar?.v ?? 0,
        high: d.dailyBar?.h ?? last,
        low: d.dailyBar?.l ?? last,
      };
    });
  }

  async account() {
    const a = await this.#get(PAPER_TRADING, '/v2/account');
    const equity = Number(a.equity);
    const lastEquity = Number(a.last_equity);
    return { equity, lastEquity, dayPnl: equity - lastEquity, buyingPower: Number(a.buying_power), paper: true };
  }

  async positions() {
    const ps = await this.#get(PAPER_TRADING, '/v2/positions');
    return ps.map((p) => ({
      symbol: p.symbol,
      qty: Number(p.qty),
      avg: Number(p.avg_entry_price),
      last: Number(p.current_price),
      pnl: Number(p.unrealized_pl),
      pnlPct: Number(p.unrealized_plpc) * 100,
      dayPnl: Number(p.unrealized_intraday_pl),
    }));
  }

  async submitOrder(o) {
    const body = {
      symbol: o.symbol,
      qty: String(o.qty),
      side: o.side,
      type: o.type,
      time_in_force: 'day',
      client_order_id: o.clientId,
    };
    if (o.type === 'limit') body.limit_price = String(o.limit);
    const r = await fetch(PAPER_TRADING + '/v2/orders', {
      method: 'POST',
      headers: { ...this.headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message || `Order rejected (${r.status})`);
    return { id: j.id, status: j.status, symbol: j.symbol, side: j.side, qty: Number(j.qty) };
  }

  async recentFills(sinceIso) {
    const os = await this.#get(PAPER_TRADING, `/v2/orders?status=closed&after=${encodeURIComponent(sinceIso)}&limit=50`);
    return os.filter((o) => o.filled_at).map((o) => ({
      id: o.id, symbol: o.symbol, side: o.side, qty: Number(o.filled_qty), price: Number(o.filled_avg_price), at: o.filled_at,
    }));
  }
}

// ---------------------------------------------------------------------------

const SEED_PRICES = {
  NVDA: 181.2, AAPL: 231.5, TSLA: 342.1, MSFT: 468.9, AMZN: 214.3, GOOGL: 192.4, META: 702.6,
  AMD: 158.7, PLTR: 96.4, COIN: 288.2, SPY: 668.3, QQQ: 589.1, AVGO: 341.0, NFLX: 1184.0, SMCI: 44.1,
};

export class MockBroker {
  constructor() {
    this.name = 'mock';
    this.cash = 100_000;
    this.lastEquity = null; // set from previous closes on first account() call
    this.pos = new Map([['NVDA', { qty: 20, avg: 176.4 }], ['AAPL', { qty: 15, avg: 236.1 }]]);
    this.prices = new Map();
    this.prev = new Map();
    this.open = new Map();
    this.fills = [];
    this.pending = [];
    this.t0 = Date.now();
    this.external = new Set(); // symbols priced by a live feed (Binance), not simulated
  }

  /** Use a live quote (e.g. from Binance) instead of the simulation for this symbol. */
  setExternal(q) {
    this.external.add(q.symbol);
    this.prices.set(q.symbol, q.last);
    this.prev.set(q.symbol, q.prevClose);
    this.open.set(q.symbol, q.prevClose);
  }

  #seed(s) {
    if (this.prices.has(s)) return;
    const base = SEED_PRICES[s] ?? 20 + (([...s].reduce((a, c) => a + c.charCodeAt(0), 0) * 7) % 300);
    // deterministic overnight gap per symbol so the pre-open screen has movers
    const gap = (((s.charCodeAt(0) * 13 + s.length * 7) % 90) - 40) / 10; // -4% .. +5%
    this.prev.set(s, base);
    this.open.set(s, base * (1 + gap / 100));
    this.prices.set(s, base * (1 + gap / 100));
  }

  #tick() {
    for (const [s, p] of this.prices) {
      if (this.external.has(s)) continue;
      const drift = (Math.random() - 0.5) * 0.004 * p;
      this.prices.set(s, Math.max(0.5, Math.round((p + drift) * 100) / 100));
    }
    // fill resting limits that crossed
    this.pending = this.pending.filter((o) => {
      const last = this.prices.get(o.symbol);
      const cross = o.side === 'buy' ? last <= o.limit : last >= o.limit;
      if (cross) this.#fill(o, o.limit);
      return !cross;
    });
  }

  #fill(o, price) {
    const p = this.pos.get(o.symbol) || { qty: 0, avg: 0 };
    const signed = o.side === 'buy' ? o.qty : -o.qty;
    const nq = p.qty + signed;
    if (nq === 0) this.pos.delete(o.symbol);
    else {
      const sameDir = Math.sign(p.qty) === Math.sign(signed) || p.qty === 0;
      const avg = sameDir ? (p.avg * Math.abs(p.qty) + price * o.qty) / Math.abs(nq) : (Math.sign(nq) === Math.sign(p.qty) ? p.avg : price);
      this.pos.set(o.symbol, { qty: nq, avg });
    }
    this.cash -= signed * price;
    this.fills.push({ id: o.id, symbol: o.symbol, side: o.side, qty: o.qty, price, at: new Date().toISOString() });
  }

  async snapshots(symbols) {
    symbols.forEach((s) => this.#seed(s));
    this.#tick();
    return symbols.map((s) => {
      const last = this.prices.get(s);
      const prevClose = this.prev.get(s);
      return {
        symbol: s,
        last,
        prevClose,
        changePct: ((last - prevClose) / prevClose) * 100,
        gapPct: ((this.open.get(s) - prevClose) / prevClose) * 100,
        volume: Math.round(1e6 + Math.random() * 5e6),
        high: Math.max(last, this.open.get(s)),
        low: Math.min(last, this.open.get(s)),
      };
    });
  }

  async account() {
    await this.snapshots([...this.pos.keys()]);
    if (this.lastEquity === null) {
      // seed positions were bought earlier: pay for them and mark yesterday at the close
      for (const [, p] of this.pos) this.cash -= p.qty * p.avg;
      let prevMv = 0;
      for (const [s, p] of this.pos) prevMv += p.qty * this.prev.get(s);
      this.lastEquity = this.cash + prevMv;
    }
    let mv = 0;
    for (const [s, p] of this.pos) mv += p.qty * this.prices.get(s);
    const equity = this.cash + mv;
    return { equity, lastEquity: this.lastEquity, dayPnl: equity - this.lastEquity, buyingPower: this.cash * 2, paper: true };
  }

  async positions() {
    await this.snapshots([...this.pos.keys()]);
    return [...this.pos].map(([symbol, p]) => {
      const last = this.prices.get(symbol);
      const prev = this.prev.get(symbol);
      return {
        symbol, qty: p.qty, avg: p.avg, last,
        pnl: (last - p.avg) * p.qty,
        pnlPct: ((last - p.avg) / p.avg) * 100 * Math.sign(p.qty),
        dayPnl: (last - prev) * p.qty,
      };
    });
  }

  async submitOrder(o) {
    await this.snapshots([o.symbol]);
    const order = { ...o, id: `mock-${Date.now().toString(36)}` };
    const last = this.prices.get(o.symbol);
    if (o.type === 'market' || (o.side === 'buy' ? last <= o.limit : last >= o.limit)) {
      this.#fill(order, o.type === 'market' ? last : o.limit);
      return { id: order.id, status: 'filled', symbol: o.symbol, side: o.side, qty: o.qty, filledPrice: o.type === 'market' ? last : o.limit };
    }
    this.pending.push(order);
    return { id: order.id, status: 'accepted', symbol: o.symbol, side: o.side, qty: o.qty };
  }

  async recentFills(sinceIso) {
    return this.fills.filter((f) => f.at > sinceIso);
  }
}

export function makeBroker(env = process.env) {
  if (env.ALPACA_KEY_ID && env.ALPACA_SECRET_KEY) {
    return new AlpacaBroker({ keyId: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY, feed: env.ALPACA_FEED || 'iex' });
  }
  return new MockBroker();
}
