// Turns a short spoken phrase into a structured order intent.
// Deterministic on purpose: money actions should never depend on an LLM guess.
// Every intent is read back on the glasses and needs a tap to confirm.

const NAME_TO_TICKER = {
  nvidia: 'NVDA', apple: 'AAPL', tesla: 'TSLA', microsoft: 'MSFT', amazon: 'AMZN',
  google: 'GOOGL', alphabet: 'GOOGL', meta: 'META', facebook: 'META', netflix: 'NFLX',
  amd: 'AMD', intel: 'INTC', palantir: 'PLTR', coinbase: 'COIN', spy: 'SPY',
  qqq: 'QQQ', broadcom: 'AVGO', 'super micro': 'SMCI', supermicro: 'SMCI',
  microstrategy: 'MSTR', strategy: 'MSTR', uber: 'UBER', shopify: 'SHOP',
  bitcoin: 'BTC', ether: 'ETH', ethereum: 'ETH', solana: 'SOL', dogecoin: 'DOGE', ripple: 'XRP',
  disney: 'DIS', boeing: 'BA', 'jp morgan': 'JPM', jpmorgan: 'JPM', walmart: 'WMT',
};

const WORD_NUM = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
  'twenty five': 25, thirty: 30, forty: 40, fifty: 50, hundred: 100, 'a hundred': 100,
  'one hundred': 100,
};

function normalise(text) {
  let t = ` ${String(text).toLowerCase().replace(/[,!?]/g, ' ').replace(/\s+/g, ' ')} `;
  // longest phrases first so "twenty five" wins over "twenty"
  const words = Object.keys(WORD_NUM).sort((a, b) => b.length - a.length);
  for (const w of words) t = t.replace(new RegExp(` ${w} `, 'g'), ` ${WORD_NUM[w]} `);
  t = t.replace(/\$/g, ' ').replace(/ dollars? /g, ' ').replace(/ bucks? /g, ' ');
  t = t.replace(/ percent /g, '% ');
  return t.replace(/\s+/g, ' ').trim();
}

function findSymbol(t, watchlist = []) {
  const names = Object.keys(NAME_TO_TICKER).sort((a, b) => b.length - a.length);
  for (const n of names) if (new RegExp(`\\b${n}\\b`).test(t)) return NAME_TO_TICKER[n];
  const upper = new Set(watchlist.map((s) => s.toUpperCase()));
  for (const tok of t.split(' ')) {
    const u = tok.toUpperCase().replace(/[^A-Z.]/g, '');
    if (upper.has(u)) return u;
  }
  // spelled-out ticker, e.g. "n v d a"
  const spelled = t.match(/\b((?:[a-z] ){1,4}[a-z])\b/);
  if (spelled) return spelled[1].replace(/ /g, '').toUpperCase();
  // fall back to the token after the quantity / side
  const m = t.match(/\b(?:buy|sell|short|cover)\s+(?:\d+(?:\.\d+)?\s+)?(?:shares? of\s+)?([a-z]{1,5})\b/);
  if (m && !['of', 'my', 'the', 'all', 'half', 'some', 'at', 'shares', 'share'].includes(m[1])) return m[1].toUpperCase();
  return null;
}

/**
 * @param {string} text spoken phrase
 * @param {{ watchlist?: string[], positions?: Record<string, number> }} ctx
 * @returns {{ ok: true, intent: object } | { ok: false, error: string }}
 */
export function parseIntent(text, ctx = {}) {
  const t = normalise(text);
  if (!t) return { ok: false, error: 'Did not catch that' };
  const positions = ctx.positions || {};

  if (/\b(cancel|never ?mind|stop)\b/.test(t) && !/\bstop loss\b/.test(t)) return { ok: true, intent: { kind: 'dismiss' } };

  if (/\b(flatten|close out|close|exit|get me out of|dump)\b/.test(t)) {
    const symbol = findSymbol(t, ctx.watchlist);
    if (!symbol) return { ok: false, error: 'Which stock should I close?' };
    const held = positions[symbol] || 0;
    if (!held) return { ok: false, error: `No ${symbol} position to close` };
    return { ok: true, intent: { kind: 'order', side: held > 0 ? 'sell' : 'buy', symbol, qty: Math.abs(held), type: 'market', reason: 'close' } };
  }

  const sideMatch = t.match(/\b(buy|sell|short|cover|add|trim)\b/);
  if (!sideMatch) return { ok: false, error: 'Say buy or sell, then the stock' };
  const side = ['buy', 'cover', 'add'].includes(sideMatch[1]) ? 'buy' : 'sell';

  const symbol = findSymbol(t, ctx.watchlist);
  if (!symbol) return { ok: false, error: 'Which stock?' };

  let qty = null;
  let notional = null;
  const held = Math.abs(positions[symbol] || 0);
  if (/\b(half)\b/.test(t)) qty = Math.floor(held / 2);
  else if (/\b(all|everything|whole)\b/.test(t)) qty = held;
  else {
    const dollars = t.match(/\b(\d+(?:\.\d+)?)\s*(k)?\s*(?:worth|notional)\b/);
    if (dollars) notional = Number(dollars[1]) * (dollars[2] ? 1000 : 1);
    else {
      const q = t.match(new RegExp(`\\b${sideMatch[1]}\\s+(\\d+(?:\\.\\d+)?)\\b`)) || t.match(/\b(\d+(?:\.\d+)?)\s+shares?\b/);
      if (q) qty = Number(q[1]);
    }
  }
  if (qty !== null && side === 'sell' && held === 0 && /\b(half|all)\b/.test(t)) {
    return { ok: false, error: `No ${symbol} position` };
  }
  if (qty === null && notional === null) qty = 1;
  if (qty !== null && (!Number.isFinite(qty) || qty <= 0)) return { ok: false, error: 'Quantity must be above zero' };

  // price instructions
  let type = 'market';
  let limit = null;
  let offset = null;
  const under = t.match(/\blimit\s+(\d+(?:\.\d+)?)(%)?\s*(under|below|less)\b/) || t.match(/\b(\d+(?:\.\d+)?)(%)?\s*(under|below)\b/);
  const over = t.match(/\blimit\s+(\d+(?:\.\d+)?)(%)?\s*(over|above)\b/) || t.match(/\b(\d+(?:\.\d+)?)(%)?\s*(over|above)\b/);
  const at = t.match(/\b(?:limit(?: at)?|at)\s+(\d+(?:\.\d+)?)\b(?!\s*(?:%|under|below|over|above))/);
  if (under) { type = 'limit'; offset = { amount: -Number(under[1]), pct: !!under[2] }; }
  else if (over) { type = 'limit'; offset = { amount: Number(over[1]), pct: !!over[2] }; }
  else if (at) { type = 'limit'; limit = Number(at[1]); }

  return { ok: true, intent: { kind: 'order', side, symbol, qty, notional, type, limit, offset } };
}

/** Resolve relative limits / notional against a live price. */
export function priceIntent(intent, last) {
  const o = { ...intent };
  if (o.type === 'limit' && o.offset) {
    const delta = o.offset.pct ? (last * o.offset.amount) / 100 : o.offset.amount;
    o.limit = Math.round((last + delta) * 100) / 100;
  }
  if (o.notional && !o.qty) o.qty = Math.max(1, Math.floor(o.notional / (o.limit || last)));
  o.estPrice = o.limit || last;
  o.estValue = Math.round(o.qty * o.estPrice * 100) / 100;
  return o;
}
