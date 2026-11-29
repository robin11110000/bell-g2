// Formatting for a 576x288 monochrome display: short, fixed-order, no colour cues.
import type { Board, Position, Prepared, Row } from './api';

export const pct = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
export const usd = (n: number) => `${n < 0 ? '-' : '+'}$${Math.abs(n) >= 10000 ? (Math.abs(n) / 1000).toFixed(1) + 'k' : Math.abs(n).toFixed(0)}`;
export const px = (n: number) => (n >= 1000 ? n.toFixed(0) : n.toFixed(2));
const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const lpad = (s: string, n: number) => (s.length >= n ? s : ' '.repeat(n - s.length) + s);

const PHASE: Record<Board['market'], string> = { pre: 'PRE-OPEN', open: 'OPEN', post: 'AFTER-HRS', closed: 'CLOSED' };

export function nyClock(d = new Date()) {
  return d.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function boardHeader(b: Board) {
  return `${PHASE[b.market]} ${nyClock()} ET   day ${usd(b.account.dayPnl)}   room $${Math.max(0, b.account.lossRoom).toFixed(0)}`;
}

export function boardRow(r: Row) {
  const er = r.earnings ? (r.earnings.hour === 'bmo' ? ' ER-AM' : r.earnings.hour === 'amc' ? ' ER-PM' : ' ER') : '';
  const held = r.held ? ` ${r.held > 0 ? '+' : ''}${r.held}sh` : '';
  return `${pad(r.symbol, 6)}${lpad(pct(r.changePct), 7)}  ${lpad(px(r.last), 8)}${er}${held}`;
}

export function detailBody(r: Row, pos?: Position) {
  const lines = [
    `${r.symbol}   ${px(r.last)}   ${pct(r.changePct)}`,
    `gap ${pct(r.gapPct)}   H ${px(r.high)}   L ${px(r.low)}`,
    r.earnings ? `EARNINGS TODAY ${r.earnings.hour === 'bmo' ? 'before open' : r.earnings.hour === 'amc' ? 'after close' : ''}`.trim() : 'no earnings today',
    pos ? `you: ${pos.qty} sh @ ${px(pos.avg)}   ${usd(pos.pnl)} (${pct(pos.pnlPct)})` : 'you: flat',
  ];
  return lines.join('\n');
}

export function positionsHeader(acct: { dayPnl: number; lossRoom: number; equity: number }) {
  return `POSITIONS   day ${usd(acct.dayPnl)}   room $${Math.max(0, acct.lossRoom).toFixed(0)}`;
}

export function positionRow(p: Position) {
  return `${pad(p.symbol, 6)}${lpad(String(p.qty), 5)}  ${lpad(usd(p.pnl), 7)}  ${lpad(pct(p.pnlPct), 7)}`;
}

export function confirmBody(p: Extract<Prepared, { ok: true }>) {
  const o = p.order;
  return [
    p.readback,
    `~$${o.estValue.toLocaleString('en-US', { maximumFractionDigits: 0 })}   last ${px(p.last)}`,
    `loss room today: $${Math.max(0, p.lossRoom).toFixed(0)}   PAPER`,
    `heard: "${p.heard.slice(0, 44)}"`,
  ].join('\n');
}
