// Shared text metrics + theme defaults, so layout (sizing) and render (drawing) agree.
export const DEFAULT_THEME = {
  font: 'Liberation Sans, Helvetica, Arial, sans-serif', stroke: '#000', bg: '#fff', text: '#000', bubble: '#fff',
  box: '#dbe9f7', reg: '#d9f0d9', op: '#fde9c9', gate: '#fde9c9', muted: '#888', groupFill: '#f6f8fb', groupStroke: '#7a8ca3',
  fontSize: 11, wire: 1.4, bus: 3,
};

// East Asian wide/fullwidth + emoji ranges render ~2 columns wide
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;

/** approximate rendered width of `str` in px (sans-serif average glyph ~0.58em); multi-line text: the widest line */
export function measure(str, fontSize) {
  let n = 0, m = 0;
  for (const c of String(str ?? '')) { if (c === '\n') { m = Math.max(m, n); n = 0; } else n += WIDE.test(c) ? 2 : 1; }
  return Math.max(m, n) * fontSize * 0.58;
}
export const LINE = 1.2;   // line height in em
/** height a multi-line text adds over a single line */
export const extraH = (str, fontSize) => (String(str ?? '').split('\n').length - 1) * fontSize * LINE;

import { CLOCKED } from './grammar.mjs';

/** box/reg vertical bands: N-port label row, header (N row + title) and bottom (S labels + clock) */
export function bands(b, fs) {
  const f = fonts(fs), clocked = CLOCKED.has(b.type);
  const hN = b.ports.N.length ? f.port + 6 : 0, hI = clocked && b.init != null ? f.mux + 4 : 0;
  const hL = extraH(b.label, f.title);   // titleY is the centre line of a multi-line title
  return { hN, hL, titleY: hN + f.title + 4 + hL / 2, top: hN + f.title + 13 + hI + hL, bottom: (b.ports.S.length ? f.port + 8 : 0) + (clocked ? 14 : 6) };
}

/** font sizes of each text role, derived from theme.fontSize; small roles never drop below 1px (invisible labels) */
export const fonts = (fs) => ({ port: fs, title: fs + 2, op: fs + 1, io: fs + 1, bus: Math.max(1, fs - 1), mux: Math.max(1, fs - 2), sym: fs * 2 });

export const validScale = (s) => typeof s === 'number' && Number.isFinite(s) && s > 0 && s <= 20;
/** output scale from render opts (default 1.6); throws on a bad value */
export function scaleOf(opts) {
  const s = opts?.scale ?? 1.6;
  if (!validScale(s)) throw new Error(`rtldraw render: scale must be a finite number > 0 and <= 20 (got ${s})`);
  return s;
}
