// Bell: the US market open on Even G2.
// Screen flow:  board ⇄ detail → listening → confirm → done
//               positions (2x tap from board, or the menu)
import './style.css';
import { Api, type Board, type Position, type Prepared, type Row } from './api';
import { connectGlasses, type Glasses, type Input } from './glasses';
import * as f from './format';

type Screen =
  | { name: 'board' }
  | { name: 'detail'; symbol: string }
  | { name: 'positions' }
  | { name: 'listening'; from: Screen }
  | { name: 'thinking'; from: Screen }
  | { name: 'confirm'; prep: Extract<Prepared, { ok: true }>; from: Screen }
  | { name: 'message'; text: string; from: Screen };

const DEFAULT_API = (import.meta.env.VITE_API_BASE as string) || 'http://localhost:8787';
const settings = {
  get api() { return read('bell.api') || DEFAULT_API; },
  get token() { return read('bell.token'); },
};
function read(k: string) { try { return localStorage.getItem(k) || ''; } catch { return ''; } }
function write(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
let api = new Api(settings.api, settings.token);
let g: Glasses;
let screen: Screen = { name: 'board' };
let board: Board | null = null;
let positions: Position[] = [];
let posAccount: { dayPnl: number; lossRoom: number; equity: number } | null = null;
let lastInputAt = 0;
let lastEventAt = Date.now();
let banner: { text: string; until: number } | null = null;
let confirmTimer: number | undefined;
let audio: Uint8Array[] = [];
const MAX_LISTEN_MS = 8000;
let listenTimer: number | undefined;

// ---------------------------------------------------------------- rendering

function footerFor(s: Screen): string {
  if (banner && banner.until > Date.now()) return `! ${banner.text}`;
  switch (s.name) {
    case 'board': return 'tap: open   hold: speak order   2x: positions';
    case 'detail': return 'tap or hold: speak order   2x: back';
    case 'positions': return 'tap: open   hold: speak order   2x: watchlist';
    case 'listening': return g.real ? 'release (or tap) to send   2x: cancel' : 'type the order on the phone panel';
    case 'thinking': return 'checking price and limits...';
    case 'confirm': return 'TAP: confirm   2x: cancel';
    case 'message': return 'tap: ok   hold: try again';
  }
}

async function show(s: Screen) {
  screen = s;
  clearInterval(confirmTimer);
  const footer = footerFor(s);
  switch (s.name) {
    case 'board': {
      if (!board) return g.render({ header: 'BELL', body: 'Loading watchlist...', footer });
      return g.render({ header: f.boardHeader(board), list: board.rows.map(f.boardRow), footer });
    }
    case 'detail': {
      const r = rowFor(s.symbol);
      const pos = positions.find((p) => p.symbol === s.symbol);
      return g.render({ header: `${s.symbol}  ${board ? f.nyClock() + ' ET' : ''}`, body: r ? f.detailBody(r, pos) : `${s.symbol}\nloading...`, footer });
    }
    case 'positions': {
      if (!posAccount) return g.render({ header: 'POSITIONS', body: 'Loading...', footer });
      const list = positions.length ? positions.map(f.positionRow) : ['No open positions'];
      return g.render({ header: f.positionsHeader(posAccount), list, footer });
    }
    case 'listening':
      return g.render({ header: 'SPEAK ORDER', body: 'Listening...\n\n"buy 10 NVDA limit 5 under"\n"sell half my Tesla"   "close AMD"', footer });
    case 'thinking':
      return g.render({ header: 'SPEAK ORDER', body: '...', footer });
    case 'confirm': {
      await g.render({ header: 'CONFIRM ORDER  (paper)', body: f.confirmBody(s.prep), footer });
      const deadline = Date.now() + s.prep.expiresInS * 1000;
      confirmTimer = window.setInterval(() => {
        const left = Math.round((deadline - Date.now()) / 1000);
        if (screen !== s) return clearInterval(confirmTimer);
        if (left <= 0) { clearInterval(confirmTimer); api.cancel(s.prep.id); show({ name: 'message', text: 'Expired. Nothing sent.', from: s.from }); return; }
        g.footer(`TAP: confirm   2x: cancel   ${left}s`);
      }, 1000);
      return;
    }
    case 'message':
      return g.render({ header: 'BELL', body: s.text, footer });
  }
}

function rowFor(symbol: string): Row | undefined {
  return board?.rows.find((r) => r.symbol === symbol);
}

// ---------------------------------------------------------------- input

async function onInput(i: Input) {
  lastInputAt = Date.now();
  const s = screen;
  if (i.kind === 'menu') {
    if (i.id === 1) return show({ name: 'board' });
    if (i.id === 2) return refreshPositions().then(() => show({ name: 'positions' }));
    if (i.id === 3) return startListening(s);
  }
  if (i.kind === 'exit') { await stopMic(); return; }

  switch (s.name) {
    case 'board':
      if (i.kind === 'click' && board) {
        const r = board.rows[i.index ?? 0];
        if (r) return show({ name: 'detail', symbol: r.symbol });
      }
      if (i.kind === 'double') return refreshPositions().then(() => show({ name: 'positions' }));
      if (i.kind === 'hold') return startListening(s);
      return;
    case 'positions':
      if (i.kind === 'click' && positions[i.index ?? 0]) return show({ name: 'detail', symbol: positions[i.index ?? 0].symbol });
      if (i.kind === 'double') return show({ name: 'board' });
      if (i.kind === 'hold') return startListening(s);
      return;
    case 'detail':
      if (i.kind === 'double') return show({ name: 'board' });
      if (i.kind === 'click' || i.kind === 'hold') return startListening(s);
      return;
    case 'listening':
      if (i.kind === 'release' || i.kind === 'click') return finishListening();
      if (i.kind === 'double') { await stopMic(); return show(s.from); }
      return;
    case 'confirm':
      if (i.kind === 'click') return doConfirm(s);
      if (i.kind === 'double') { api.cancel(s.prep.id); return show({ name: 'message', text: 'Cancelled. Nothing sent.', from: s.from }); }
      return;
    case 'message':
      if (i.kind === 'hold') return startListening(s.from);
      if (i.kind === 'click' || i.kind === 'double') return show(s.from);
      return;
  }
}

// ---------------------------------------------------------------- voice

async function startListening(from: Screen) {
  const base = from.name === 'listening' || from.name === 'thinking' || from.name === 'confirm' || from.name === 'message' ? { name: 'board' as const } : from;
  audio = [];
  await show({ name: 'listening', from: base });
  if (!g.real) { $('#order').focus(); return; }
  const ok = await g.startMic((c) => audio.push(c));
  if (!ok) return show({ name: 'message', text: 'Mic unavailable on glasses.\nType the order on your phone.', from: base });
  clearTimeout(listenTimer);
  listenTimer = window.setTimeout(() => { if (screen.name === 'listening') finishListening(); }, MAX_LISTEN_MS);
}

async function stopMic() {
  clearTimeout(listenTimer);
  if (g.real) await g.stopMic();
}

async function finishListening() {
  if (screen.name !== 'listening') return;
  const from = screen.from;
  await stopMic();
  const len = audio.reduce((n, c) => n + c.length, 0);
  const pcm = new Uint8Array(len);
  let o = 0;
  for (const c of audio) { pcm.set(c, o); o += c.length; }
  audio = [];
  await show({ name: 'thinking', from });
  handlePrepared(await api.voice(pcm).catch((e) => ({ ok: false as const, error: e.message })), from);
}

async function submitTyped(text: string) {
  const from = screen.name === 'listening' || screen.name === 'thinking' ? screen.from
    : screen.name === 'confirm' || screen.name === 'message' ? screen.from : screen;
  await show({ name: 'thinking', from });
  handlePrepared(await api.prepare(text).catch((e) => ({ ok: false as const, error: e.message })), from);
}

function handlePrepared(p: Prepared, from: Screen) {
  log(p.ok ? `ready: ${p.readback}` : `no order: ${p.error ?? 'dismissed'}${p.heard ? ` (heard "${p.heard}")` : ''}`);
  if (p.ok) return show({ name: 'confirm', prep: p, from });
  if (p.dismissed) return show(from);
  return show({ name: 'message', text: `${p.error}${p.heard ? `\n\nheard: "${p.heard.slice(0, 50)}"` : ''}`, from });
}

async function doConfirm(s: Extract<Screen, { name: 'confirm' }>) {
  await show({ name: 'thinking', from: s.from });
  const r = await api.confirm(s.prep.id).catch((e) => ({ ok: false, error: e.message } as const));
  if (!r.ok) return show({ name: 'message', text: `Not sent: ${r.error}`, from: s.from });
  const filled = r.result?.status === 'filled';
  log(`${filled ? 'filled' : 'sent'}: ${s.prep.readback}`);
  await show({ name: 'message', text: `${filled ? 'FILLED' : 'SENT'}\n\n${s.prep.readback}${r.result?.filledPrice ? ` @ ${f.px(r.result.filledPrice)}` : ''}`, from: s.from });
  refreshBoard(true);
  setTimeout(() => { if (screen.name === 'message') show(s.from); }, 3000);
}

// ---------------------------------------------------------------- data loops

async function refreshBoard(force = false) {
  try {
    board = await api.board();
    setStatus(`connected · ${board.broker === 'mock' ? 'demo data' : 'Alpaca paper'}`);
  } catch (e: any) {
    setStatus(`backend unreachable: ${e.message}`);
    return;
  }
  if (screen.name === 'board') {
    // Rebuilding the list resets the G2 cursor, so only rebuild when the user is idle.
    if (force || Date.now() - lastInputAt > 15000) await show(screen);
    else await g.header(f.boardHeader(board));
  } else if (screen.name === 'detail') {
    await show(screen);
  }
}

async function refreshPositions() {
  try {
    const r = await api.positions();
    positions = r.positions;
    posAccount = r.account;
  } catch { /* status shows it */ }
}

async function pollEvents() {
  try {
    const { events } = await api.events(lastEventAt);
    for (const e of events) {
      lastEventAt = Math.max(lastEventAt, e.at);
      log(`${e.type}: ${e.text}`);
      if (e.type === 'order') continue; // already shown on the confirm flow
      if (e.type === 'prepared' && e.prep && !e.prep.ok) {
        const from = screen.name === 'confirm' || screen.name === 'listening' || screen.name === 'thinking' || screen.name === 'message' ? screen.from : screen;
        await show({ name: 'message', text: `${e.prep.error}${e.prep.heard ? `

heard: "${e.prep.heard.slice(0, 50)}"` : ''}`, from });
        continue;
      }
      if (e.type === 'prepared' && e.prep?.ok) {
        // An order typed in Telegram (or elsewhere) waits for a tap on the glasses.
        const from = screen.name === 'confirm' || screen.name === 'listening' || screen.name === 'thinking' || screen.name === 'message' ? screen.from : screen;
        log(`from Telegram: ${e.prep.readback}`);
        await show({ name: 'confirm', prep: e.prep, from });
        continue;
      }
      banner = { text: e.text, until: Date.now() + 8000 };
      if (!['listening', 'thinking', 'confirm'].includes(screen.name)) await g.footer(footerFor(screen));
    }
  } catch { /* ignore */ }
  if (banner && banner.until < Date.now()) {
    banner = null;
    if (!['confirm'].includes(screen.name)) await g.footer(footerFor(screen));
  }
}

// ---------------------------------------------------------------- phone panel

function log(msg: string) {
  const el = $('#log');
  const li = document.createElement('li');
  li.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  el.prepend(li);
  while (el.children.length > 30) el.lastChild?.remove();
}

function setStatus(s: string) {
  $('#status').textContent = s;
}

function wirePanel() {
  ($('#api') as HTMLInputElement).value = settings.api;
  ($('#token') as HTMLInputElement).value = settings.token;
  $('#save').addEventListener('click', () => {
    write('bell.api', ($('#api') as HTMLInputElement).value.trim());
    write('bell.token', ($('#token') as HTMLInputElement).value.trim());
    api = new Api(settings.api, settings.token);
    refreshBoard(true);
  });
  $('#orderForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#order') as HTMLInputElement;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    submitTyped(text);
  });
  $('#confirmBtn').addEventListener('click', () => onInput({ kind: 'click' }));
  $('#cancelBtn').addEventListener('click', () => onInput({ kind: 'double' }));
}

async function main() {
  wirePanel();
  g = await connectGlasses($('#preview'));
  document.body.classList.toggle('real', g.real);
  $('#mode').textContent = g.real ? 'Running on G2' : 'Browser preview: Enter = tap, Backspace = double tap, arrows = scroll, hold Space = hold';
  g.onInput((i) => onInput(i).catch((e) => log(`error: ${e.message}`)));
  await show({ name: 'board' });
  await Promise.all([refreshBoard(true), refreshPositions()]);
  setInterval(() => refreshBoard(), 5000);
  setInterval(() => { if (screen.name === 'positions') refreshPositions().then(() => { if (Date.now() - lastInputAt > 15000) show(screen); }); else refreshPositions(); }, 7000);
  setInterval(pollEvents, 3000);
}

main();
