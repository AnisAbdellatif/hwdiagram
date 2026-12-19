// Shared text metrics + theme defaults, so layout (sizing) and render (drawing) agree.
export const DEFAULT_THEME = {
  font: 'Liberation Sans, Helvetica, Arial, sans-serif', stroke: '#000', bg: '#fff', text: '#000', bubble: '#fff',
  box: '#dbe9f7', reg: '#d9f0d9', op: '#fde9c9', gate: '#fde9c9', muted: '#888', groupFill: '#f6f8fb', groupStroke: '#7a8ca3',
  fontSize: 11, wire: 1.4, bus: 3,
};

// East Asian wide/fullwidth + emoji ranges render ~2 columns wide
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;

// Helvetica/Arial (= Liberation Sans) advance widths in em for printable ASCII 0x20..0x7E, padded 5% for other sans fonts
const ASCII = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
].map((w) => (w / 1000) * 1.05);

// glyphs outside the ASCII table, sized to not clip in Liberation Sans/Arial: Latin/Greek/Cyrillic small letters fit
// 0.75em (except the wide ones listed), combining marks add nothing, anything else (capitals, symbols like ™ ☀, other
// scripts) gets a full 1em
const MARK = /\p{M}/u, NARROW = /[[\p{Ll}&&[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}]]--[œæǣǽɶǆǉǌǳʣʤʥʦʧʨшщюфжыꙗ]]/v;
// A slash prefixes a standalone signal identifier. Leave I/O, paths and URLs alone.
export const NEGATED_SIGNAL = /(?<![^\s([{])\/([\p{L}_][\p{L}\p{M}\p{N}_]*)(?=$|[\s)\]},;:!?\[]|\.(?!\S))/gu;

/** approximate rendered width of `str` in px (per-glyph for ASCII, conservative widths for other glyphs, ~1em for wide ones); multi-line text: the widest line */
export function measure(str, fontSize) {
  let n = 0, m = 0;
  const label = String(str ?? '');
  for (const c of label.includes('/') ? label.replace(NEGATED_SIGNAL, '$1') : label) {
    if (c === '\n') { m = Math.max(m, n); n = 0; continue; }
    const k = c.charCodeAt(0) - 32;
    n += c.length === 1 && k >= 0 && k < ASCII.length ? ASCII[k] : WIDE.test(c) ? 1.16 : MARK.test(c) ? 0 : NARROW.test(c) ? 0.75 : 1;
  }
  return Math.max(m, n) * fontSize;
}
/** unpadded advance width in px for aligning overline strokes to rendered glyphs */
export const advanceWidth = (str, fontSize, bold = false) => (measure(str, fontSize) / 1.05) * (bold ? 1.02 : 1);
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
  if (!validScale(s)) throw new Error(`hwdiagram render: scale must be a finite number > 0 and <= 20 (got ${s})`);
  return s;
}
