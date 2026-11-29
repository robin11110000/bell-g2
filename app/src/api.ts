// Thin client for the Bell backend. Keys never live in the glasses app.

export type Row = {
  symbol: string; last: number; changePct: number; gapPct: number; prevClose: number;
  volume: number; high: number; low: number; held: number;
  earnings: { hour: string; epsEst: number | null; demo?: boolean } | null;
};
export type Account = { equity: number; dayPnl: number; buyingPower: number; lossRoom: number; dailyLossCap: number };
export type Board = { broker: string; market: 'pre' | 'open' | 'post' | 'closed'; rows: Row[]; account: Account };
export type Position = { symbol: string; qty: number; avg: number; last: number; pnl: number; pnlPct: number; dayPnl: number };
export type Order = { side: 'buy' | 'sell'; symbol: string; qty: number; type: 'market' | 'limit'; limit: number | null; estPrice: number; estValue: number };
export type Prepared =
  | { ok: true; id: string; heard: string; order: Order; last: number; lossRoom: number; readback: string; expiresInS: number }
  | { ok: false; error?: string; heard?: string; dismissed?: boolean };
export type BellEvent = { id: string; type: 'alert' | 'fill' | 'order' | 'risk' | 'prepared'; text: string; at: number; prep?: Prepared };

export class Api {
  constructor(public base: string, public token = '') {}

  private async req<T>(method: string, path: string, body?: BodyInit, type = 'application/json'): Promise<T> {
    const headers: Record<string, string> = { 'content-type': type };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const r = await fetch(this.base.replace(/\/$/, '') + path, { method, headers, body });
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!r.ok && !('ok' in j)) throw new Error(j.error || `HTTP ${r.status}`);
    return j as T;
  }

  health() { return this.req<{ ok: boolean; broker: string; stt: boolean; telegram: boolean }>('GET', '/health'); }
  board() { return this.req<Board>('GET', '/api/board'); }
  positions() { return this.req<{ positions: Position[]; account: Account }>('GET', '/api/positions'); }
  events(since: number) { return this.req<{ events: BellEvent[] }>('GET', `/api/events?since=${since}`); }
  prepare(text: string) { return this.req<Prepared>('POST', '/api/prepare', JSON.stringify({ text })); }
  voice(pcm: Uint8Array) { return this.req<Prepared>('POST', '/api/voice', pcm as unknown as BodyInit, 'application/octet-stream'); }
  confirm(id: string) { return this.req<{ ok: boolean; error?: string; result?: { status: string; filledPrice?: number } }>('POST', '/api/confirm', JSON.stringify({ id })); }
  cancel(id: string) { return this.req<{ ok: boolean }>('POST', '/api/cancel', JSON.stringify({ id })); }
}
