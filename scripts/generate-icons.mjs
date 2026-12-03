/**
 * Rasterises the app icon (the same artwork as public/favicon.svg) into the
 * PNG icons the PWA manifest and iOS need, with no image dependencies: the
 * favicon's handful of shapes are drawn here with 4x4 supersampling and the
 * result is encoded as PNG with node:zlib. If favicon.svg changes, mirror
 * the change in SHAPES below and rerun:
 *
 *   node scripts/generate-icons.mjs
 *
 * Writes into public/:
 *   icon-192.png, icon-512.png           purpose "any" (rounded, transparent corners)
 *   icon-maskable-512.png                purpose "maskable" (full bleed, art inside the 80% safe zone)
 *   apple-touch-icon.png (180x180)       full bleed; iOS rounds the corners itself
 */
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const VIEW = 64; // favicon.svg viewBox is 0 0 64 64
const SS = 4; // supersamples per axis

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function roundRect(x, y, w, h, r) {
  return (u, v) => {
    if (u < x || v < y || u > x + w || v > y + h) return false;
    const cx = Math.min(Math.max(u, x + r), x + w - r);
    const cy = Math.min(Math.max(v, y + r), y + h - r);
    return (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
  };
}

function circle(cx, cy, r) {
  return (u, v) => (u - cx) ** 2 + (v - cy) ** 2 <= r * r;
}

/** Stroke of a cubic Bezier with round caps (distance to a flattened polyline). */
function cubicStroke(p0, p1, p2, p3, width) {
  const pts = [];
  const N = 64;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const a = (1 - t) ** 3, b = 3 * (1 - t) ** 2 * t, c = 3 * (1 - t) * t * t, d = t ** 3;
    pts.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
  const hw = width / 2;
  const minX = Math.min(...pts.map((p) => p[0])) - hw, maxX = Math.max(...pts.map((p) => p[0])) + hw;
  const minY = Math.min(...pts.map((p) => p[1])) - hw, maxY = Math.max(...pts.map((p) => p[1])) + hw;
  return (u, v) => {
    if (u < minX || u > maxX || v < minY || v > maxY) return false;
    for (let i = 0; i < N; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
      if ((u - ax - t * dx) ** 2 + (v - ay - t * dy) ** 2 <= hw * hw) return true;
    }
    return false;
  };
}

/** favicon.svg, minus the background, in paint order. */
const SHAPES = [
  [cubicStroke([10, 40], [10, 18], [54, 18], [54, 40], 9), hex('#3a4560')],
  [cubicStroke([10, 40], [10, 26], [54, 26], [54, 40], 1.5), hex('#7a879f')],
  [roundRect(26, 32, 16, 9, 3), hex('#ff3b5c')],
  [roundRect(29, 28, 9, 6, 2), hex('#9ce8ff')],
  [circle(30, 43, 3), hex('#07090f')],
  [circle(39, 43, 3), hex('#07090f')],
];
const BG = hex('#0d1220');

/**
 * @param size output pixels
 * @param artScale fraction of the image the 64x64 artwork box covers (centred)
 * @param fullBleed square opaque background instead of the rounded tile
 */
function render(size, artScale, fullBleed) {
  const rgba = Buffer.alloc(size * size * 4);
  const boxPx = size * artScale;
  const off = (size - boxPx) / 2;
  const bgShape = roundRect(0, 0, VIEW, VIEW, 14);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((px + (sx + 0.5) / SS - off) / boxPx) * VIEW;
          const v = ((py + (sy + 0.5) / SS - off) / boxPx) * VIEW;
          let col = null;
          if (fullBleed || bgShape(u, v)) col = BG;
          for (const [hit, c] of SHAPES) if (hit(u, v)) col = c;
          if (col) { r += col[0]; g += col[1]; b += col[2]; a += 1; }
        }
      }
      const i = (py * size + px) * 4;
      if (a > 0) {
        rgba[i] = Math.round(r / a);
        rgba[i + 1] = Math.round(g / a);
        rgba[i + 2] = Math.round(b / a);
      }
      rgba[i + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const OUTPUTS = [
  ['icon-192.png', 192, 1, false],
  ['icon-512.png', 512, 1, false],
  // Safe zone is a centred circle of radius 40%; the artwork's far corners sit
  // ~30 units from the centre, so an 80% box keeps them at ~37.5%.
  ['icon-maskable-512.png', 512, 0.8, true],
  ['apple-touch-icon.png', 180, 1, true],
];

for (const [name, size, scale, bleed] of OUTPUTS) {
  writeFileSync(join(PUBLIC_DIR, name), render(size, scale, bleed));
  console.log(`wrote public/${name} (${size}x${size})`);
}
