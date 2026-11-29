// Which watchlist names report earnings today (or before the next open).
// Uses Finnhub's free earnings calendar when FINNHUB_API_KEY is set,
// otherwise a deterministic demo set so the pre-open screen is never empty.

const cache = { day: null, map: new Map() };

function today() {
  return new Date().toISOString().slice(0, 10);
}

export async function earningsToday(symbols, env = process.env) {
  const day = today();
  if (cache.day !== day) {
    cache.day = day;
    cache.map = new Map();
    if (env.FINNHUB_API_KEY) {
      try {
        const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${day}&to=${day}&token=${env.FINNHUB_API_KEY}`);
        const j = await r.json();
        for (const e of j.earningsCalendar || []) {
          cache.map.set(e.symbol, { hour: e.hour || '', epsEst: e.epsEstimate ?? null });
        }
        cache.live = true;
      } catch (err) {
        console.warn('[earnings] finnhub failed:', err.message);
      }
    }
  }
  const out = {};
  for (const s of symbols) {
    if (cache.map.has(s)) out[s] = cache.map.get(s);
    else if (!cache.live && ['NVDA', 'COIN', 'SMCI'].includes(s)) out[s] = { hour: s === 'NVDA' ? 'amc' : 'bmo', epsEst: null, demo: true };
  }
  return out;
}
