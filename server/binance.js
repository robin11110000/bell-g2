// Binance integration (track app).
//  - Live crypto quotes from Binance's public market data API (no key needed).
//  - Optional order routing to Binance Spot Testnet when BINANCE_TESTNET_KEY/SECRET are set.
// Bell shows crypto next to stocks on the same board; orders still need read-back + tap.
import { createHmac } from 'node:crypto';

const DATA = 'https://data-api.binance.vision';
const TESTNET = 'https://testnet.binance.vision';

export const CRYPTO = new Set(['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'TON']);
export const isCrypto = (s) => CRYPTO.has(String(s).toUpperCase());
const pair = (s) => `${s.toUpperCase()}USDT`;

export async function binanceSnapshots(symbols) {
  const list = symbols.filter(isCrypto);
  if (!list.length) return [];
  const q = encodeURIComponent(JSON.stringify(list.map(pair)));
  const r = await fetch(`${DATA}/api/v3/ticker/24hr?symbols=${q}`);
  if (!r.ok) throw new Error(`Binance ${r.status}`);
  const rows = await r.json();
  return rows.map((t) => {
    const symbol = t.symbol.replace(/USDT$/, '');
    const last = Number(t.lastPrice);
    const open = Number(t.openPrice);
    return {
      symbol,
      last,
      prevClose: open, // crypto trades 24/7: "change" is the rolling 24h move
      changePct: Number(t.priceChangePercent),
      gapPct: 0,
      volume: Number(t.volume),
      high: Number(t.highPrice),
      low: Number(t.lowPrice),
      source: 'binance',
    };
  });
}

export class BinanceTestnet {
  constructor({ key, secret }) {
    this.key = key;
    this.secret = secret;
  }

  async #signed(method, path, params) {
    const qs = new URLSearchParams({ ...params, timestamp: String(Date.now()), recvWindow: '5000' }).toString();
    const sig = createHmac('sha256', this.secret).update(qs).digest('hex');
    const r = await fetch(`${TESTNET}${path}?${qs}&signature=${sig}`, { method, headers: { 'X-MBX-APIKEY': this.key } });
    const j = await r.json();
    if (!r.ok) throw new Error(`Binance testnet: ${j.msg || r.status}`);
    return j;
  }

  async submitOrder(o) {
    const params = { symbol: pair(o.symbol), side: o.side.toUpperCase(), type: o.type === 'limit' ? 'LIMIT' : 'MARKET', quantity: String(o.qty), newClientOrderId: o.clientId };
    if (o.type === 'limit') Object.assign(params, { price: String(o.limit), timeInForce: 'GTC' });
    const j = await this.#signed('POST', '/api/v3/order', params);
    const filledQty = Number(j.executedQty || 0);
    const quote = Number(j.cummulativeQuoteQty || 0);
    return {
      id: String(j.orderId), status: j.status === 'FILLED' ? 'filled' : 'accepted', symbol: o.symbol, side: o.side, qty: o.qty,
      filledPrice: filledQty ? quote / filledQty : undefined, venue: 'binance-testnet',
    };
  }
}

/**
 * Wraps a stock broker so crypto symbols use Binance:
 *  quotes from Binance; orders to Binance Spot Testnet if configured,
 *  otherwise to the demo broker at the live Binance price.
 */
export function withBinance(inner, env = process.env) {
  const testnet = env.BINANCE_TESTNET_KEY && env.BINANCE_TESTNET_SECRET
    ? new BinanceTestnet({ key: env.BINANCE_TESTNET_KEY, secret: env.BINANCE_TESTNET_SECRET }) : null;
  return {
    name: inner.name,
    readOnly: !!inner.readOnly,
    crypto: testnet ? 'binance-testnet' : 'binance-data',
    async snapshots(symbols) {
      const [stocks, crypto] = await Promise.all([
        inner.snapshots(symbols.filter((s) => !isCrypto(s))),
        binanceSnapshots(symbols).catch((e) => { console.warn('[binance]', e.message); return []; }),
      ]);
      if (inner.setExternal) crypto.forEach((c) => inner.setExternal(c));
      const by = new Map([...stocks, ...crypto].map((s) => [s.symbol, s]));
      return symbols.map((s) => by.get(s)).filter(Boolean);
    },
    account: () => inner.account(),
    positions: () => inner.positions(),
    recentFills: (since) => inner.recentFills(since),
    async submitOrder(o) {
      if (isCrypto(o.symbol)) {
        if (testnet) return testnet.submitOrder(o);
        if (!inner.setExternal) throw new Error('Crypto orders need Binance testnet keys');
        const [q] = await binanceSnapshots([o.symbol]);
        if (q) inner.setExternal(q);
      }
      return inner.submitOrder(o);
    },
  };
}
