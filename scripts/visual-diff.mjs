#!/usr/bin/env node
// Visual regression & cross-renderer sanity script for hwdiagram.
// Usage:
//   node scripts/visual-diff.mjs examples/*.yaml [--baseline dir] [--out dir] [--update] [--threshold 0.01] [--chromium]
// Compares freshly rendered PNGs (via rsvg-convert) against baseline PNGs and emits
// side-by-side diff images + a JSON summary of changed files and changed pixel ratios.
// With --chromium (requires playwright installed), also checks rsvg-convert vs headless Chromium
// to catch font/SVG decoration differences (like text-decoration="overline").
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { render } from '../src/index.mjs';
import { convertSvg } from '../src/convert.mjs';

const { values: v, positionals: files } = parseArgs({
  options: {
    baseline: { type: 'string', default: 'examples' },
    out: { type: 'string', default: '.visual-diff' },
    update: { type: 'boolean', default: false },
    threshold: { type: 'string', default: '0.005' },
    chromium: { type: 'boolean', default: false },
    scale: { type: 'string', default: '1.6' },
  },
  allowPositionals: true,
});

const threshold = Number(v.threshold);
const scale = Number(v.scale);
if (!files.length || !Number.isFinite(threshold) || threshold < 0 || !Number.isFinite(scale) || scale <= 0) {
  console.error('usage: node scripts/visual-diff.mjs <spec.yaml ...> [--baseline dir] [--out dir] [--update] [--threshold 0.005] [--scale 1.6] [--chromium]');
  process.exit(2);
}

// Minimal dependency-free PNG decoder/encoder for 8-bit RGB/RGBA non-interlaced PNGs (as emitted by rsvg-convert & Chromium).
function decodePng(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buf.subarray(0, 8).equals(sig)) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, colorType = 0, bitDepth = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || data[12] !== 0) {
        throw new Error(`unsupported PNG format (depth=${bitDepth}, color=${colorType}, interlace=${data[12]})`);
      }
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++];
    raw.copy(cur, 0, rp, rp + stride);
    rp += stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (filter === 1) cur[i] = (cur[i] + a) & 255;
      else if (filter === 2) cur[i] = (cur[i] + b) & 255;
      else if (filter === 3) cur[i] = (cur[i] + ((a + b) >> 1)) & 255;
      else if (filter === 4) cur[i] = (cur[i] + paeth(a, b, c)) & 255;
    }
    cur.copy(prev);
    for (let x = 0; x < width; x++) {
      const di = (y * width + x) * 4, si = x * bpp;
      px[di] = cur[si]; px[di + 1] = cur[si + 1]; px[di + 2] = cur[si + 2]; px[di + 3] = bpp === 4 ? cur[si + 3] : 255;
    }
  }
  return { width, height, data: px };
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function encodePng(width, height, rgba) {
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function diffImages(a, b) {
  const w = Math.max(a.width, b.width), h = Math.max(a.height, b.height);
  const diff = Buffer.alloc(w * h * 4, 255);
  let changed = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inA = x < a.width && y < a.height, inB = x < b.width && y < b.height;
      const ai = (y * a.width + x) * 4, bi = (y * b.width + x) * 4, di = (y * w + x) * 4;
      if (!inA || !inB || Math.abs(a.data[ai] - b.data[bi]) > 8 || Math.abs(a.data[ai + 1] - b.data[bi + 1]) > 8 || Math.abs(a.data[ai + 2] - b.data[bi + 2]) > 8 || Math.abs(a.data[ai + 3] - b.data[bi + 3]) > 8) {
        changed++;
        diff[di] = 239; diff[di + 1] = 68; diff[di + 2] = 68; diff[di + 3] = 255;
        if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
      } else {
        diff[di] = Math.round(b.data[bi] * 0.35 + 255 * 0.65);
        diff[di + 1] = Math.round(b.data[bi + 1] * 0.35 + 255 * 0.65);
        diff[di + 2] = Math.round(b.data[bi + 2] * 0.35 + 255 * 0.65);
        diff[di + 3] = 255;
      }
    }
  }
  return { ratio: changed / (w * h), changed, width: w, height: h, diff, bbox: changed ? { x0, y0, x1, y1 } : null };
}

let browser;
if (v.chromium) {
  try {
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
  } catch (e) {
    console.error(`--chromium requires playwright installed (${e.message})`);
    process.exit(2);
  }
}

const results = [];
let failed = false;
try {
  for (const file of files) {
    const name = path.parse(file).name;
    const r = await render(readFileSync(file, 'utf8'), { scale, idPrefix: `${name}-` });
    if (!r.ok) {
      results.push({ file, ok: false, errors: r.errors });
      failed = true;
      continue;
    }
    const png = await convertSvg(r.svg, 'png');
    const basePath = path.join(v.baseline, `${name}.png`);
    if (v.update) {
      mkdirSync(v.baseline, { recursive: true });
      writeFileSync(basePath, png);
      results.push({ file, updated: basePath });
      continue;
    }
    if (!existsSync(basePath)) {
      results.push({ file, ok: false, error: `missing baseline ${basePath}` });
      failed = true;
      continue;
    }
    const cmp = diffImages(decodePng(readFileSync(basePath)), decodePng(png));
    const entry = { file, ok: cmp.ratio <= threshold, diffRatio: Number(cmp.ratio.toFixed(5)), changedPixels: cmp.changed, bbox: cmp.bbox };
    if (!entry.ok) {
      mkdirSync(v.out, { recursive: true });
      const diffPath = path.join(v.out, `${name}.diff.png`);
      writeFileSync(diffPath, encodePng(cmp.width, cmp.height, cmp.diff));
      entry.diffImage = diffPath;
      failed = true;
    }
    if (browser) {
      const page = await browser.newPage({ viewport: { width: Math.ceil(r.metrics.canvas.width * scale) + 32, height: Math.ceil(r.metrics.canvas.height * scale) + 32 } });
      await page.setContent(`<!doctype html><body style="margin:0;background:#fff">${r.svg}</body>`);
      const chPng = await page.locator('svg').screenshot();
      await page.close();
      const xCmp = diffImages(decodePng(png), decodePng(chPng));
      entry.chromiumDiffRatio = Number(xCmp.ratio.toFixed(5));
      if (xCmp.ratio > threshold) {
        mkdirSync(v.out, { recursive: true });
        const xp = path.join(v.out, `${name}.chromium-diff.png`);
        writeFileSync(xp, encodePng(xCmp.width, xCmp.height, xCmp.diff));
        entry.chromiumDiffImage = xp;
        failed = true;
      }
    }
    results.push(entry);
  }
} finally {
  if (browser) await browser.close();
}

console.log(JSON.stringify({ ok: !failed, results }, null, 2));
if (failed) process.exit(1);
