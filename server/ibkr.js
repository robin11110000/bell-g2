// Interactive Brokers adapter (track app) via the IBKR Client Portal Web API.
//
// Run IBKR's Client Portal Gateway locally, log in with your *paper* account,
// then set IBKR_GATEWAY_URL=https://localhost:5000 (and optionally IBKR_ACCOUNT_ID).
// The gateway uses a self-signed certificate: set IBKR_INSECURE_TLS=1 for local use.
//
// STATUS: implemented against the published Client Portal API, not yet verified
// against a live gateway (no IBKR account during the hackathon). The demo uses
// the built-in demo broker; this adapter plugs into the same interface.

const FIELDS = { last: '31', changePct: '83', open: '7295', high: '70', low: '71', volume: '87', prevClose: '7741' };

export class IbkrBroker {
  constructor({ base = 'https://localhost:5000', account } = {}) {
    this.base = base.replace(/\/$/, '') + '/v1/api';
    this.accountId = account || null;
    this.conids = new Map(); // symbol -> conid
    this.symbols = new Map(); // conid -> symbol
    this.name = 'ibkr';
    if (process.env.IBKR_INSECURE_TLS === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }

  async #req(method, path, body) {
    const r = await fetch(this.base + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    const j = text ? JSON.parse(text) : {};
    if (!r.ok) throw new Error(`IBKR ${r.status}: ${j.error || text.slice(0, 160)}`);
    return j;
  }

  async #account() {
    if (this.accountId) return this.accountId;
    const j = await this.#req('GET', '/iserver/accounts');
    this.accountId = j.selectedAccount || j.accounts?.[0];
    if (!this.accountId) throw new Error('IBKR: no account. Is the gateway logged in?');
    return this.accountId;
  }

  async #conid(symbol) {
    if (this.conids.has(symbol)) return this.conids.get(symbol);
    const res = await this.#req('GET', `/iserver/secdef/search?symbol=${encodeURIComponent(symbol)}&secType=STK`);
    const hit = (Array.isArray(res) ? res : []).find((x) => x.conid && (x.symbol || '').toUpperCase() === symbol) || res?.[0];
    if (!hit?.conid) throw new Error(`IBKR: unknown symbol ${symbol}`);
    const conid = Number(hit.conid);
    this.conids.set(symbol, conid);
    this.symbols.set(conid, symbol);
    return conid;
  }

  async snapshots(symbols) {
    if (!symbols.length) return [];
    await this.#account(); // market data requires an initialised brokerage session
    const conids = await Promise.all(symbols.map((s) => this.#conid(s).catch(() => null)));
    const ids = conids.filter(Boolean);
    const path = `/iserver/marketdata/snapshot?conids=${ids.join(',')}&fields=${Object.values(FIELDS).join(',')}`;
    let rows = await this.#req('GET', path);
    // The first snapshot call subscribes; values arrive on the next call.
    if (!rows.some?.((r) => r[FIELDS.last])) {
      await new Promise((r) => setTimeout(r, 400));
      rows = await this.#req('GET', path);
    }
    const num = (v) => Number(String(v ?? '').replace(/[^0-9.\-]/g, '')) || 0;
    return rows.map((r) => {
      const last = num(r[FIELDS.last]);
      const prevClose = num(r[FIELDS.prevClose]) || last;
      const open = num(r[FIELDS.open]) || last;
      return {
        symbol: this.symbols.get(Number(r.conid)) || String(r.conid),
        last,
        prevClose,
        changePct: num(r[FIELDS.changePct]),
        gapPct: prevClose ? ((open - prevClose) / prevClose) * 100 : 0,
        volume: num(r[FIELDS.volume]),
        high: num(r[FIELDS.high]) || last,
        low: num(r[FIELDS.low]) || last,
      };
    }).filter((r) => r.last);
  }

  async account() {
    const id = await this.#account();
    const s = await this.#req('GET', `/portfolio/${id}/summary`);
    const pnl = await this.#req('GET', '/iserver/account/pnl/partitioned').catch(() => null);
    const part = pnl?.upnl ? Object.values(pnl.upnl)[0] : null;
    const equity = Number(s.netliquidation?.amount ?? 0);
    const dayPnl = Number(part?.dpl ?? 0);
    return { equity, lastEquity: equity - dayPnl, dayPnl, buyingPower: Number(s.buyingpower?.amount ?? 0), paper: true };
  }

  async positions() {
    const id = await this.#account();
    const ps = await this.#req('GET', `/portfolio/${id}/positions/0`);
    return (ps || []).filter((p) => p.position).map((p) => {
      const symbol = (p.ticker || p.contractDesc || String(p.conid)).toUpperCase();
      this.conids.set(symbol, Number(p.conid));
      this.symbols.set(Number(p.conid), symbol);
      const qty = Number(p.position);
      const avg = Number(p.avgPrice ?? p.avgCost ?? 0);
      return {
        symbol, qty, avg, last: Number(p.mktPrice),
        pnl: Number(p.unrealizedPnl ?? 0),
        pnlPct: avg ? ((Number(p.mktPrice) - avg) / avg) * 100 * Math.sign(qty) : 0,
        dayPnl: Number(p.dailyPnl ?? 0),
      };
    });
  }

  async submitOrder(o) {
    const id = await this.#account();
    const conid = await this.#conid(o.symbol);
    const order = { conid, orderType: o.type === 'limit' ? 'LMT' : 'MKT', side: o.side.toUpperCase(), quantity: o.qty, tif: 'DAY', cOID: o.clientId };
    if (o.type === 'limit') order.price = o.limit;
    let res = await this.#req('POST', `/iserver/account/${id}/orders`, { orders: [order] });
    // IBKR may ask to confirm precautionary warnings. The user already confirmed the
    // read-back on the glasses, so we answer each prompt once, up to 3 times.
    for (let i = 0; i < 3 && Array.isArray(res) && res[0]?.id && res[0]?.message; i++) {
      res = await this.#req('POST', `/iserver/reply/${res[0].id}`, { confirmed: true });
    }
    const r = Array.isArray(res) ? res[0] : res;
    if (!r?.order_id) throw new Error(`IBKR rejected: ${r?.error || JSON.stringify(r).slice(0, 120)}`);
    return { id: String(r.order_id), status: /filled/i.test(r.order_status || '') ? 'filled' : 'accepted', symbol: o.symbol, side: o.side, qty: o.qty };
  }

  async recentFills(sinceIso) {
    const trades = await this.#req('GET', '/iserver/account/trades').catch(() => []);
    return (trades || [])
      .map((t) => ({ id: String(t.execution_id), symbol: t.symbol, side: t.side === 'B' ? 'buy' : 'sell', qty: Number(t.size), price: Number(t.price), at: new Date(Number(t.trade_time_r)).toISOString() }))
      .filter((f) => f.at > sinceIso);
  }
}
