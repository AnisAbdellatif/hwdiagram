// SVG primitives shared by the datapath (render.mjs) and FSM (fsm.mjs) renderers.
import { DEFAULT_THEME, measure, fonts, LINE, extraH, scaleOf } from './measure.mjs';
import { debugOverlay } from './debug.mjs';

const ENT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
// XML 1.0 forbids C0 controls other than tab/LF/CR, U+FFFE/U+FFFF and lone surrogates: drop them so the SVG always parses
const ILLEGAL = /[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/g;
export const esc = (s) => String(s).toWellFormed().replace(ILLEGAL, '').replace(/[&<>"']/g, (c) => ENT[c]);
export const num = (v) => {
  const r = Math.round(v * 10) / 10;
  if (!Number.isFinite(r)) throw new Error(`rtldraw render: non-finite coordinate (${v}); the layout produced invalid geometry`);
  return String(r);
};
// tagged template: every number is checked finite and rounded to 0.1 (diff-stable output); strings pass through
export const S = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? (typeof v[i] === 'number' ? num(v[i]) : v[i]) : ''), '');

// id-prefix placeholder: esc() strips \x01 from user text, so only generated ids carry it; replaced once the SVG is complete
const ID = '\x01';
/** element id of a named element; the name encoding is injective and id/CSS-safe (every '_' in it starts an escape) */
const enc = (s) => String(s).replace(/[^A-Za-z0-9.-]/gu, (c) => `_${c.codePointAt(0).toString(16)}_`);
export const idOf = (kind, name) => `${ID}${kind}-${enc(name)}`;
// 96-bit content digest: three 32-bit FNV-1a-style lanes with different offsets and primes (no node:crypto in the renderer)
const digest = (s) => {
  let a = 0x811c9dc5, b = 0x9e3779b9, c = 0x85ebca6b;
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    a = Math.imul(a ^ k, 0x01000193); b = Math.imul(b ^ k, 0x5bd1e995); c = Math.imul(c ^ k, 0x27d4eb2d);
  }
  return [a, b, c].map((h) => (h >>> 0).toString(36).padStart(7, '0')).join('');
};

/** drawing context of one render: theme, fonts, bounds tracking, text/marker helpers and the final SVG wrapper */
export function svgContext(model, info) {
  info.labels = []; info.dropped = 0;
  const t = Object.fromEntries(Object.entries({ ...DEFAULT_THEME, ...model.theme }).map(([k, v]) => [k, typeof v === 'string' ? esc(v) : v]));
  const fs = Number(t.fontSize), f = fonts(fs);
  const bb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const ext = (x, y) => { bb.x0 = Math.min(bb.x0, x); bb.y0 = Math.min(bb.y0, y); bb.x1 = Math.max(bb.x1, x); bb.y1 = Math.max(bb.y1, y); };
  // per-element stroke/dash/fill overrides (b) fall back to the theme
  const sw = (w = 1.6, b) => S`stroke="${b?.stroke != null ? esc(b.stroke) : t.stroke}" stroke-width="${Number(w)}" stroke-linejoin="round"`
    + (b?.dash != null ? ` stroke-dasharray="${esc(b.dash)}"` : '');
  const paint = (b, fill, w) => `fill="${b.fill != null ? esc(b.fill) : fill}" ${sw(w, b)}`;
  const text = (x, y, s, { a = 'middle', sz = f.port, bold = false, halo = false } = {}) => {
    const str = String(s), w = measure(str, sz) * (bold ? 1.1 : 1), l = a === 'middle' ? x - w / 2 : a === 'end' ? x - w : x;
    const attrs = S` font-size="${sz}" text-anchor="${a}" fill="${t.text}"${bold ? ' font-weight="bold"' : ''}`
      + (halo ? S` stroke="${t.bg}" stroke-width="4" stroke-linejoin="round" paint-order="stroke"` : '');
    if (!str.includes('\n')) {
      ext(l, y - sz); ext(l + w, y + sz * 0.3);
      return S`<text x="${x}" y="${y}"` + attrs + `>${esc(str)}</text>`;
    }
    const lines = str.split('\n'), lh = sz * LINE, ly0 = y - ((lines.length - 1) * lh) / 2;
    ext(l, ly0 - sz); ext(l + w, ly0 + (lines.length - 1) * lh + sz * 0.3);
    return S`<text x="${x}" y="${ly0}"` + attrs + '>' + lines.map((ln, i) => S`<tspan x="${x}" y="${ly0 + i * lh}">${esc(ln)}</tspan>`).join('') + '</text>';
  };
  /** a named element: id/class/data-name for CSS and scripts, <title> as hover tooltip */
  const el = (kind, name, inner, tip = name, attrs = '') => `<g id="${idOf(kind, name)}" class="rtldraw-${kind}" data-name="${esc(name)}"${attrs}><title>${esc(tip)}</title>${inner}</g>`;

  // arrowhead markers, emitted only when used: theme stroke 'arr', muted 'arrm', other colours 'arrcN'; '_s' = start marker
  const bases = new Map([[t.stroke, 'arr'], [t.muted, 'arrm']]), used = new Map();
  let nc = 1;
  const marker = (color, rev = false) => {
    let base = bases.get(color);
    if (!base) bases.set(color, base = `arrc${nc++}`);
    const id = rev ? `${base}_s` : base;
    if (!used.has(id)) used.set(id, { fill: color, rev });
    return ID + id;
  };

  const groups = (g) => (g.groups ?? []).map((gn) => {
    const fill = gn.group.fill != null ? esc(gn.group.fill) : t.groupFill;
    const stroke = gn.group.stroke != null ? esc(gn.group.stroke) : t.groupStroke;
    const dash = gn.group.dash != null ? esc(gn.group.dash) : '6 4';
    const shape = gn.group.shape ?? 'rect';
    const common = S`fill="${fill}" stroke="${stroke}" stroke-width="1.4" stroke-dasharray="${dash}"`;
    if (shape === 'circle' || shape === 'ellipse') {
      const cx = gn.x + gn.width / 2, cy = gn.y + gn.height / 2;
      const rx = shape === 'circle' ? Math.hypot(gn.width, gn.height) / 2 + 6 : gn.width / Math.SQRT2;
      const ry = shape === 'circle' ? rx : gn.height / Math.SQRT2;
      ext(cx - rx, cy - ry); ext(cx + rx, cy + ry);
      const outline = shape === 'circle'
        ? S`<circle cx="${cx}" cy="${cy}" r="${rx}" ${common}/>`
        : S`<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" ${common}/>`;
      const ly = cy - ry + f.title + 10 + extraH(gn.group.label, f.title) / 2;
      return el('group', gn.group.name, outline + text(cx, ly, gn.group.label, { a: 'middle', sz: f.title, bold: true }), gn.group.label);
    }
    ext(gn.x, gn.y); ext(gn.x + gn.width, gn.y + gn.height);
    return el('group', gn.group.name, S`<rect x="${gn.x}" y="${gn.y}" width="${gn.width}" height="${gn.height}" rx="10" ${common}/>`
      + text(gn.x + 10, gn.y + f.title + 5 + extraH(gn.group.label, f.title) / 2, gn.group.label, { a: 'start', sz: f.title, bold: true }), gn.group.label);
  }).join('');

  /** wrap the drawn body: title above the bounds, background, markers, debug overlay; ids get opts.idPrefix (default: content hash) */
  const finish = (body, g, opts, fallbackTitle) => {
    let title = '';
    if (model.title) {
      // text() centres multi-line text on y: lift it so the last line's baseline sits 10px above the diagram
      const tsz = f.title + 4;
      title = text((bb.x0 + bb.x1) / 2, bb.y0 - 10 - extraH(model.title, tsz) / 2, model.title, { sz: tsz, bold: true });
    }
    const minX = bb.x0 - 16, minY = bb.y0 - 16, W = bb.x1 - bb.x0 + 32, H = bb.y1 - bb.y0 + 32;
    const sc = scaleOf(opts);
    info.canvas = { width: W, height: H };
    const defs = [...used].map(([id, m]) => S`<marker id="${ID}${id}" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" refX="8" refY="4.5" orient="${m.rev ? 'auto-start-reverse' : 'auto'}"><path d="M0,1 L8,4.5 L0,8" fill="${m.fill}"/></marker>`).join('');
    // tiny scales must not round the root size to 0 (an invisible image)
    const svg = S`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(W * sc, 0.1)}" height="${Math.max(H * sc, 0.1)}" viewBox="${minX} ${minY} ${W} ${H}" font-family="${t.font}" role="img" aria-labelledby="${ID}rtldraw-title">`
      + `<title id="${ID}rtldraw-title">${esc(model.title || fallbackTitle)}</title>`
      + `<defs>${defs}</defs>`
      + S`<rect x="${minX}" y="${minY}" width="${W}" height="${H}" fill="${t.bg}"/>${title}${body}${debugOverlay(g, info, opts, S, esc)}</svg>`;
    const pre = opts?.idPrefix != null ? enc(opts.idPrefix) : `r${digest(svg)}-`;   // encoded like names: injective
    return svg.replaceAll(ID, pre);
  };

  return { S, esc, t, f, fs, bb, ext, sw, paint, text, el, marker, groups, finish };
}
