// Shared text metrics + theme defaults, so layout (sizing) and render (drawing) agree.
export const DEFAULT_THEME = {
  font: 'Liberation Sans, Helvetica, Arial, sans-serif', stroke: '#000', bg: '#fff', text: '#000', bubble: '#fff',
  box: '#dbe9f7', reg: '#d9f0d9', op: '#fde9c9', gate: '#fde9c9', muted: '#888', fontSize: 11, wire: 1.4, bus: 3,
};

// East Asian wide/fullwidth + emoji ranges render ~2 columns wide
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;

/** approximate rendered width of `str` in px (sans-serif average glyph ~0.58em) */
export function measure(str, fontSize) {
  let n = 0;
  for (const c of String(str ?? '')) n += WIDE.test(c) ? 2 : 1;
  return n * fontSize * 0.58;
}

/** font sizes of each text role, derived from theme.fontSize */
/** box/reg vertical bands: N-port label row, header (N row + title) and bottom (S labels + clock) */
export function bands(b, fs) {
  const f = fonts(fs), hN = b.ports.N.length ? f.port + 6 : 0, hI = b.type === 'reg' && b.init != null ? f.mux + 4 : 0;
  return { hN, titleY: hN + f.title + 4, top: hN + f.title + 13 + hI, bottom: (b.ports.S.length ? f.port + 8 : 0) + (b.type === 'reg' ? 14 : 6) };
}

export const fonts =(fs) => ({ port: fs, title: fs + 2, op: fs + 1, io: fs + 1, bus: fs - 1, mux: fs - 2, sym: fs * 2 });
