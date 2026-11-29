// Bell backend: market data, paper orders, speech-to-text, Telegram bot.
// Zero runtime dependencies; Node 20+.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadEnv } from './env.js';
import { Store } from './store.js';
import { Accounts, OWNER } from './accounts.js';
import { transcribe } from './stt.js';
import { startTelegram } from './telegram.js';

const here = dirname(fileURLToPath(import.meta.url));
loadEnv(join(here, '..', '.env'));
const env = process.env;

const PORT = Number(env.PORT || 8787);
const TOKEN = env.BELL_TOKEN || '';
const store = new Store(env.BELL_DATA || join(here, '..', 'data', 'store.json'));
const accounts = new Accounts({ store, env });
// The glasses belong to the owner of this server.
const glasses = () => accounts.engine(OWNER);
glasses();

const MAX_AUDIO_BYTES = 16000 * 2 * 20; // 20 s of 16 kHz int16

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', ...cors() });
  res.end(JSON.stringify(body));
}

function cors() {
  return {
    'access-control-allow-origin': env.CORS_ORIGIN || '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  };
}

async function readBody(req, limit) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function json(req) {
  const b = await readBody(req, 16_384);
  try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}

const routes = {
  'GET /health': async () => ({ ok: true, broker: glasses().broker.name, telegramUsers: store.users().filter((u) => u.startsWith("tg:")).length, waitlist: store.waitlistCounts(), stt: !!(env.STT_API_KEY || env.OPENAI_API_KEY), telegram: !!env.TELEGRAM_BOT_TOKEN }),
  'GET /api/board': () => glasses().board(),
  'GET /api/positions': () => glasses().positionsView(),
  'GET /api/events': (req, url) => ({ events: glasses().eventsSince(Number(url.searchParams.get('since') || 0)) }),
  'POST /api/prepare': async (req) => {
    const b = await json(req);
    return glasses().prepare(String(b.text || '').slice(0, 200), { push: !!b.push });
  },
  'POST /api/voice': async (req) => {
    const pcm = await readBody(req, MAX_AUDIO_BYTES);
    if (pcm.length < 3200) return { ok: false, error: 'Too short. Hold and speak.' };
    const text = await transcribe(pcm, env);
    if (!text) return { ok: false, error: 'Did not catch that' };
    return glasses().prepare(text);
  },
  'POST /api/confirm': async (req) => glasses().confirm(String((await json(req)).id || '')),
  'POST /api/cancel': async (req) => glasses().cancel(String((await json(req)).id || '')),
};

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors()); return res.end(); }
  const url = new URL(req.url, 'http://x');
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return send(res, 404, { ok: false, error: 'Not found' });
  if (TOKEN && url.pathname.startsWith('/api/') && req.headers.authorization !== `Bearer ${TOKEN}`) {
    return send(res, 401, { ok: false, error: 'Unauthorized' });
  }
  try {
    send(res, 200, await handler(req, url));
  } catch (err) {
    console.warn(`[http] ${req.method} ${url.pathname}:`, err.message);
    send(res, err.status || 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Bell backend on :${PORT} · broker=${glasses().broker.name} · auth=${TOKEN ? 'on' : 'OFF'}`);
  if (!TOKEN) console.warn('  BELL_TOKEN is not set: anyone who can reach this port can place paper orders.');
});

if (env.TELEGRAM_BOT_TOKEN) startTelegram({ token: env.TELEGRAM_BOT_TOKEN, accounts, store });

// Wake up every account with pending alerts so they keep firing after a restart.
for (const id of store.users()) {
  if (store.user(id).get('alerts').some((a) => !a.fired)) accounts.engine(id);
}

const TICK_MS = Number(env.TICK_MS || 5000);
setInterval(() => accounts.tickAll(), TICK_MS);
