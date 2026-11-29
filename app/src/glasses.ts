// Display + input abstraction.
//  - EvenGlasses: the real G2 via the Even Hub SDK (also works in the simulator)
//  - PreviewGlasses: a 576x288 DOM preview for plain-browser development
//
// Screens describe themselves as a Page; the glasses layer turns it into SDK containers.
import {
  AudioInputSource,
  OsEventTypeList,
  StartUpPageCreateResult,
  waitForEvenAppBridge,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk';

export const W = 576;
export const H = 288;

export type Page = {
  header: string;
  /** Either a selectable list of rows... */
  list?: string[];
  /** ...or a block of text. */
  body?: string;
  footer: string;
  /** Initial highlighted row (preview only; G2 keeps its own cursor). */
  selected?: number;
};

export type Input =
  | { kind: 'click'; index?: number }
  | { kind: 'double' }
  | { kind: 'up' }
  | { kind: 'down' }
  | { kind: 'hold' }
  | { kind: 'release' }
  | { kind: 'menu'; id: number }
  | { kind: 'exit' };

export interface Glasses {
  readonly real: boolean;
  render(page: Page): Promise<void>;
  /** Update just the footer line, cheaper than a full rebuild. */
  footer(text: string): Promise<void>;
  /** Update just the header line (keeps the list cursor where it is). */
  header(text: string): Promise<void>;
  onInput(fn: (i: Input) => void): void;
  startMic(onPcm: (chunk: Uint8Array) => void): Promise<boolean>;
  stopMic(): Promise<void>;
}

const HEADER = { id: 1, name: 'hdr' };
const BODY = { id: 2, name: 'body' };
const FOOTER = { id: 3, name: 'ftr' };

export const MENU = [
  { itemID: 1, itemName: 'Watchlist' },
  { itemID: 2, itemName: 'Positions' },
  { itemID: 3, itemName: 'Speak order' },
];

class EvenGlasses implements Glasses {
  readonly real = true;
  private started = false;
  private listeners: ((i: Input) => void)[] = [];
  private micHandler: ((c: Uint8Array) => void) | null = null;
  /** Last highlighted list row: click events do not always carry the index. */
  private selected = 0;

  constructor(private bridge: EvenAppBridge) {
    bridge.onEvenHubEvent((e) => {
      if (e.audioEvent && this.micHandler) this.micHandler(e.audioEvent.audioPcm);
      if (e.menuItemClickEvent) return this.emit({ kind: 'menu', id: Number(e.menuItemClickEvent.itemID) });
      const ev = e.listEvent ?? e.textEvent ?? e.sysEvent;
      if (!ev) return;
      // CLICK_EVENT is enum 0 and protobuf may omit it, so a missing type means click.
      const t = ev.eventType ?? OsEventTypeList.CLICK_EVENT;
      if (e.listEvent?.currentSelectItemIndex != null) this.selected = e.listEvent.currentSelectItemIndex;
      const index = e.listEvent ? this.selected : undefined;
      switch (t) {
        case OsEventTypeList.CLICK_EVENT: return this.emit({ kind: 'click', index });
        case OsEventTypeList.DOUBLE_CLICK_EVENT: return this.emit({ kind: 'double' });
        case OsEventTypeList.SCROLL_TOP_EVENT: return this.emit({ kind: 'up' });
        case OsEventTypeList.SCROLL_BOTTOM_EVENT: return this.emit({ kind: 'down' });
        case OsEventTypeList.LONG_PRESS_EVENT: return this.emit({ kind: 'hold' });
        case OsEventTypeList.LONG_PRESS_RELEASE_EVENT: return this.emit({ kind: 'release' });
        case OsEventTypeList.SYSTEM_EXIT_EVENT:
        case OsEventTypeList.ABNORMAL_EXIT_EVENT: return this.emit({ kind: 'exit' });
      }
    });
  }

  private emit(i: Input) {
    this.listeners.forEach((fn) => fn(i));
  }

  onInput(fn: (i: Input) => void) {
    this.listeners.push(fn);
  }

  async render(p: Page) {
    if (p.list) this.selected = 0;
    const textObject: any[] = [
      { xPosition: 0, yPosition: 0, width: W, height: 34, containerID: HEADER.id, containerName: HEADER.name, content: p.header, isEventCapture: 0, zOrderIndex: 1 },
      { xPosition: 0, yPosition: 254, width: W, height: 34, containerID: FOOTER.id, containerName: FOOTER.name, content: p.footer, textColor: 2, isEventCapture: 0, zOrderIndex: 3 },
    ];
    const listObject: any[] = [];
    if (p.list) {
      listObject.push({
        xPosition: 0, yPosition: 38, width: W, height: 212, containerID: BODY.id, containerName: BODY.name, zOrderIndex: 2,
        itemContainer: { itemCount: p.list.length, itemName: p.list, itemWidth: W - 8, isItemSelectBorderEn: 1 },
        isEventCapture: 1,
      });
    } else {
      textObject.push({ xPosition: 0, yPosition: 38, width: W, height: 212, containerID: BODY.id, containerName: BODY.name, content: p.body ?? '', isEventCapture: 1, zOrderIndex: 2 });
    }
    const page = { containerTotalNum: textObject.length + listObject.length, textObject, listObject, menuObject: { menuItems: MENU } };
    if (!this.started) {
      const r = await this.bridge.createStartUpPageContainer(page as any);
      this.started = true;
      if (r === StartUpPageCreateResult.success) return;
      // A startup page can only be created once per session. After a WebView
      // reload it already exists, so rebuild it instead.
      console.warn('[bell] startup page exists or failed, rebuilding', r);
    }
    const ok = await this.bridge.rebuildPageContainer(page as any);
    if (!ok) console.warn('[bell] rebuild failed');
  }

  async footer(text: string) {
    await this.bridge.textContainerUpgrade({ containerID: FOOTER.id, containerName: FOOTER.name, content: text } as any);
  }

  async header(text: string) {
    await this.bridge.textContainerUpgrade({ containerID: HEADER.id, containerName: HEADER.name, content: text } as any);
  }

  async startMic(onPcm: (c: Uint8Array) => void) {
    this.micHandler = onPcm;
    return this.bridge.audioControl(true, AudioInputSource.Glasses);
  }

  async stopMic() {
    this.micHandler = null;
    await this.bridge.audioControl(false);
  }
}

/** Browser-only stand-in: keyboard drives it (Enter, Backspace, arrows, hold Space). */
class PreviewGlasses implements Glasses {
  readonly real = false;
  private listeners: ((i: Input) => void)[] = [];
  private sel = 0;
  private page: Page | null = null;
  private holding = false;

  constructor(private el: HTMLElement) {
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.emit({ kind: 'click', index: this.sel });
      else if (e.key === 'Backspace' || e.key === 'Escape') this.emit({ kind: 'double' });
      else if (e.key === 'ArrowUp') { this.move(-1); this.emit({ kind: 'up' }); }
      else if (e.key === 'ArrowDown') { this.move(1); this.emit({ kind: 'down' }); }
      else if (e.key === ' ' && !this.holding) { this.holding = true; this.emit({ kind: 'hold' }); }
      else if (/^[1-3]$/.test(e.key)) this.emit({ kind: 'menu', id: Number(e.key) });
      else return;
      e.preventDefault();
    });
    el.addEventListener('keyup', (e) => {
      if (e.key === ' ' && this.holding) { this.holding = false; this.emit({ kind: 'release' }); }
    });
    el.addEventListener('click', () => el.focus());
  }

  private move(d: number) {
    if (!this.page?.list) return;
    this.sel = Math.max(0, Math.min(this.page.list.length - 1, this.sel + d));
    this.draw();
  }

  private emit(i: Input) {
    this.listeners.forEach((fn) => fn(i));
  }

  onInput(fn: (i: Input) => void) {
    this.listeners.push(fn);
  }

  async render(p: Page) {
    const same = this.page?.list && p.list && this.page.header.split(' ')[0] === p.header.split(' ')[0];
    this.page = p;
    if (!same) this.sel = p.selected ?? 0;
    if (p.list) this.sel = Math.min(this.sel, Math.max(0, p.list.length - 1));
    this.draw();
  }

  async footer(text: string) {
    if (this.page) { this.page.footer = text; this.draw(); }
  }

  async header(text: string) {
    if (this.page) { this.page.header = text; this.draw(); }
  }

  private draw() {
    const p = this.page!;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const body = p.list
      ? p.list.map((r, i) => `<div class="row${i === this.sel ? ' sel' : ''}">${esc(r)}</div>`).join('')
      : `<div class="text">${esc(p.body ?? '')}</div>`;
    this.el.innerHTML = `<div class="hdr">${esc(p.header)}</div><div class="body">${body}</div><div class="ftr">${esc(p.footer)}</div>`;
  }

  async startMic() { return false; }
  async stopMic() {}
}

export async function connectGlasses(previewEl: HTMLElement): Promise<Glasses> {
  const inApp = typeof (window as any).flutter_inappwebview !== 'undefined';
  if (inApp) {
    const bridge = await Promise.race([
      waitForEvenAppBridge(),
      new Promise<null>((r) => setTimeout(() => r(null), 4000)),
    ]);
    if (bridge) return new EvenGlasses(bridge);
  }
  return new PreviewGlasses(previewEl);
}
