// Generates desktop/icon.png (256 px) and desktop/icon.ico from the Axhorizon mark (public/brand/mark.svg),
// without dependencies: the mark is made of straight-edged shapes, filled here with 4×4 supersampling on a
// rounded midnight square.
import { deflateSync } from 'node:zlib';
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = dirname(fileURLToPath(import.meta.url));
const svg = readFileSync(join(dir, '..', 'public', 'brand', 'mark.svg'), 'utf8');
const [vx, vy, vw, vh] = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
// paths → polygons (absolute M / L / H / V / Z only)
const shapes = [...svg.matchAll(/<path fill="(#[0-9A-Fa-f]{6})"[^>]* d="([^"]+)"/g)].map(([, fill, d]) => {
  const polys = []; let cur = null, x = 0, y = 0;
  for (const [, c, args] of d.matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
    const n = args.split(/[ ,]+/).filter(Boolean).map(Number);
    if (c === 'M') { cur = [[n[0], n[1]]]; polys.push(cur); x = n[0]; y = n[1]; }
    else if (c === 'L') for (let i = 0; i < n.length; i += 2) { x = n[i]; y = n[i + 1]; cur.push([x, y]); }
    else if (c === 'H') { x = n[0]; cur.push([x, y]); }
    else if (c === 'V') { y = n[0]; cur.push([x, y]); }
  }
  return { rgb: [1, 3, 5].map(i => parseInt(fill.slice(i, i + 2), 16)), polys };
});
const inside = (polys, px, py) => { // even-odd over all polygons of one shape
  let c = false;
  for (const p of polys) for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
};

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const BG = [12, 26, 46];   // midnight

function png(S) {
  const raw = Buffer.alloc((S * 4 + 1) * S), r = S * 0.2, pad = S * 0.12, SS = 4;
  for (let y = 0; y < S; y++) {
    raw[y * (S * 4 + 1)] = 0;
    for (let x = 0; x < S; x++) {
      let R = 0, G = 0, B = 0, A = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        const dx = Math.max(Math.abs(px - S / 2) - (S / 2 - r), 0), dy = Math.max(Math.abs(py - S / 2) - (S / 2 - r), 0);
        if (Math.hypot(dx, dy) > r) continue;
        let col = BG;
        const mx = vx + (px - pad) / (S - 2 * pad) * vw, my = vy + (py - pad) / (S - 2 * pad) * vh;
        for (const sh of shapes) if (inside(sh.polys, mx, my)) col = sh.rgb;
        R += col[0]; G += col[1]; B += col[2]; A += 255;
      }
      const n = SS * SS, o = y * (S * 4 + 1) + 1 + x * 4, a = A / n;
      raw[o] = a ? Math.round(R / (A / 255)) : 0; raw[o + 1] = a ? Math.round(G / (A / 255)) : 0; raw[o + 2] = a ? Math.round(B / (A / 255)) : 0; raw[o + 3] = Math.round(a);
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const sizes = [16, 32, 48, 256], pngs = sizes.map(png);
writeFileSync(join(dir, 'icon.png'), pngs[3]);
writeFileSync(join(dir, '..', 'public', 'brand', 'icon-64.png'), png(64));
const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length; const entries = [];
sizes.forEach((s, i) => { const e = Buffer.alloc(16); e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12); offset += pngs[i].length; entries.push(e); });
writeFileSync(join(dir, 'icon.ico'), Buffer.concat([head, ...entries, ...pngs]));
console.log('icon.png + icon.ico written');
