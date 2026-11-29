// Renders docs/logo.png: a bell in G2 green on a dark lens. No dependencies.
// Usage: node scripts/make-logo.mjs docs/logo.png
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 512;
const out = process.argv[2] || 'docs/logo.png';
const px = Buffer.alloc(S * S * 4);

const BG = [5, 8, 10];
const PANEL = [10, 22, 15];
const G = [93, 255, 138];

// signed distance helpers (negative = inside)
const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
const box = (x, y, cx, cy, hw, hh, r = 0) => {
  const dx = Math.abs(x - cx) - hw + r, dy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
};
const union = (...d) => Math.min(...d);
const sub = (a, b) => Math.max(a, -b);

function bell(x, y) {
  // dome + flared body + lip + clapper + handle ring
  const dome = circle(x, y, 256, 228, 96);
  const body = box(x, y, 256, 290, 96, 62, 0);
  const t = Math.min(1, Math.max(0, (y - 228) / 124)); // flare widens toward the lip
  const flare = box(x, y, 256, 300, 96 + 22 * t * t, 52, 0);
  const lip = box(x, y, 256, 356, 132, 14, 12);
  const shell = union(dome, sub(union(body, flare), y < 228 ? -1e9 : 1e9), flare, lip);
  const clapper = circle(x, y, 256, 392, 22);
  const ring = sub(circle(x, y, 256, 120, 22), circle(x, y, 256, 120, 10));
  return union(shell, clapper, ring);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    let c = BG;
    const panel = box(x, y, 256, 256, 236, 236, 72);
    if (panel < 0.5) c = mix(BG, PANEL, Math.min(1, 0.5 - panel));
    const border = Math.abs(panel + 6) - 4; // thin green rim inside the panel edge
    if (border < 0.5) c = mix(c, mix(PANEL, G, 0.55), Math.min(1, 0.5 - border));
    const d = bell(x, y);
    if (d < 0.5) c = mix(c, G, Math.min(1, 0.5 - d));
    // soft glow, like the display
    else if (d < 18) c = mix(c, G, 0.18 * (1 - d / 18) ** 2);
    const i = (y * S + x) * 4;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = panel < 0.5 ? 255 : Math.max(0, Math.min(255, Math.round(255 * (0.5 - panel))));
  }
}

// minimal PNG encoder
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) { raw[y * (S * 4 + 1)] = 0; px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4); }
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('wrote', out);
