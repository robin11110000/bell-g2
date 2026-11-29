// End-to-end run in the official Even Hub simulator via its automation API.
// Usage: npm run server; npm run dev; evenhub-simulator --automation-port 9898 http://localhost:5173
//        node scripts/sim-e2e.mjs out/frames   (saves every glasses frame + captions)
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const SIM = 'http://127.0.0.1:9898';
const API = 'http://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = [];
let n = 0;

async function input(action) {
  await fetch(`${SIM}/api/input`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
}
async function order(text) {
  await fetch(`${API}/api/prepare`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, push: true }) });
}
// capture for `secs` at 4 fps under one caption
async function hold(caption, secs, sub = '') {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    const t0 = Date.now();
    const buf = Buffer.from(await (await fetch(`${SIM}/api/screenshot/glasses`)).arrayBuffer());
    const file = `f${String(n++).padStart(4, '0')}.png`;
    writeFileSync(join(OUT, file), buf);
    frames.push({ file, caption, sub });
    await sleep(Math.max(0, 250 - (Date.now() - t0)));
  }
}

// start from the board
await sleep(500);
await hold('Pre-open board on G2', 6, 'Biggest movers first · earnings flagged (ER-PM) · your shares · live BTC/ETH from Binance');
await input('click'); await sleep(800);
await hold('Tap: one stock at a glance', 5, 'Price, change, gap, high/low, earnings, your position and P&L');
await input('double_click'); await sleep(1200);
{ const b = await (await fetch(`${API}/api/board`)).json(); const k = b.rows.findIndex((r) => r.symbol === 'BTC'); for (let i = 0; i < k; i++) { await input('down'); await sleep(350); } await sleep(400); }
await hold('Ring scrolls the list', 2.5, 'Swipe on the temple or R1 ring');
await input('click'); await sleep(800);
await hold('Live Binance quote', 4, 'Crypto sits next to stocks, quoted from the Binance market-data API');
await input('double_click'); await sleep(1000);
await input('long_press'); await sleep(800);
await hold('Hold to speak an order', 4, 'Glasses mic → your server → Whisper → deterministic parser (no LLM on the money path)');
await input('double_click'); await sleep(800);
await order('buy 10 NVDA limit 2 under'); await sleep(3800);
await hold('Read-back before anything is sent', 6, '"buy 10 NVDA limit 2 under" → limit priced from the live quote · loss room · PAPER');
await input('click'); await sleep(1500);
await hold('One tap confirms', 3.5, 'Sent to the paper broker · double tap would cancel · unconfirmed orders expire in 45 s');
await sleep(2500);
await order('buy 0.02 bitcoin'); await sleep(3800);
await hold('Crypto, same flow', 4.5, '"buy 0.02 bitcoin" → priced at the live Binance price');
await input('click'); await sleep(1500);
await hold('Filled at the Binance price', 3.5, 'Demo account · Binance Spot Testnet when keys are set');
await sleep(2500);
await order('buy 500 TSLA'); await sleep(3800);
await hold('Safety rails', 5, 'Max order size · daily loss cap (closing-only once hit) · buying power · re-checked at send time');
await input('click'); await sleep(1000);
await input('double_click'); await sleep(1500);
await hold('Positions and P&L', 5, 'Day P&L and loss room always in the header');

writeFileSync(join(OUT, 'frames.json'), JSON.stringify(frames));
console.log('frames', frames.length);
