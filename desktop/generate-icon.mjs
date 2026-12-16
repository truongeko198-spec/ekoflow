import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Exact geometry from client/public/brand/ekotech-appicon-blue.svg (1024x1024)
const RX = 229.1;
const POLY = [
  [797.51, 217.09],
  [201.91, 497.99],
  [336.79, 599.15],
  [394.49, 541.45],
  [357.69, 513.84],
  [632.49, 384.24],
  [380.83, 635.9],
  [380.83, 831.49],
  [494.72, 717.6],
  [646.13, 831.16],
  [667.14, 745.93],
  [506.26, 625.27],
  [563.96, 567.57],
  [688.15, 660.71],
  [709.16, 575.48],
  [621.67, 509.86],
  [679.37, 452.16],
  [730.17, 490.26],
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pointInRoundedSquare(x, y) {
  if (x < 0 || x > 1024 || y < 0 || y > 1024) return false;
  const cx = x < RX ? RX : x > 1024 - RX ? 1024 - RX : x;
  const cy = y < RX ? RX : y > 1024 - RX ? 1024 - RX : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= RX * RX;
}

function pointInPolygon(x, y) {
  let inside = false;
  for (let i = 0, j = POLY.length - 1; i < POLY.length; j = i++) {
    const [xi, yi] = POLY[i];
    const [xj, yj] = POLY[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderIconPng(size, opaqueBg = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 supersampling for crisp anti-aliasing
  const invTotal = 1 / (ss * ss);
  const scale = 1024 / size;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let bgHits = 0;
      let fgHits = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        const y = (py + (sy + 0.5) / ss) * scale;
        for (let sx = 0; sx < ss; sx += 1) {
          const x = (px + (sx + 0.5) / ss) * scale;
          if (opaqueBg || pointInRoundedSquare(x, y)) {
            bgHits += 1;
            if (pointInPolygon(x, y)) fgHits += 1;
          }
        }
      }
      const idx = (py * size + px) * 4;
      const alpha = opaqueBg ? 1 : bgHits * invTotal;
      if (alpha === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        const fgRatio = fgHits / bgHits;
        // Blend #0052FF (0, 82, 255) and #FFFFFF (255, 255, 255)
        rgba[idx] = Math.round(0 * (1 - fgRatio) + 255 * fgRatio);
        rgba[idx + 1] = Math.round(82 * (1 - fgRatio) + 255 * fgRatio);
        rgba[idx + 2] = 255;
        rgba[idx + 3] = Math.round(alpha * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const dirSize = 16 * frames.length;
  let offset = 6 + dirSize;
  const entries = [];
  const payloads = [];

  for (const { size, png } of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    payloads.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...entries, ...payloads]);
}

const sizes = [256, 64, 48, 32, 16];
const frames = sizes.map((size) => ({ size, png: renderIconPng(size) }));

const pngPath = path.join(__dirname, 'icon.png');
const icoPath = path.join(__dirname, 'icon.ico');
fs.writeFileSync(pngPath, frames[0].png);
fs.writeFileSync(icoPath, encodeIco(frames));

// Also generate PWA / iOS / Android PNG icons under client/public/brand
const brandDir = path.join(__dirname, '..', 'client', 'public', 'brand');
if (fs.existsSync(brandDir)) {
  const pwa192 = renderIconPng(192, false);
  const pwa512 = renderIconPng(512, false);
  const apple180 = renderIconPng(180, true);
  fs.writeFileSync(path.join(brandDir, 'icon-192.png'), pwa192);
  fs.writeFileSync(path.join(brandDir, 'icon-512.png'), pwa512);
  fs.writeFileSync(path.join(brandDir, 'apple-touch-icon.png'), apple180);
  console.log(`Generated PWA brand icons in ${brandDir} (192=${pwa192.length}B, 512=${pwa512.length}B, apple=${apple180.length}B)`);
}

console.log(`Generated ${pngPath} (${frames[0].png.length} bytes) and ${icoPath} (${fs.statSync(icoPath).size} bytes)`);
